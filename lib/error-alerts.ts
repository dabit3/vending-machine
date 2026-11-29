import { getAppName } from "./app-name";

export interface ErrorAlertPayload {
  source: "server" | "client";
  message: string;
  digest?: string;
  path?: string;
  method?: string;
  routePath?: string;
  routeType?: string;
  boundary?: "route" | "global";
}

const DEDUPE_WINDOW_MS = 60_000;
const MAX_DEDUPE_ENTRIES = 200;
const WEBHOOK_TIMEOUT_MS = 5_000;
const CLIENT_WEBHOOK_WINDOW_MS = 5 * 60_000;
const CLIENT_WEBHOOK_USER_LIMIT = 3;
const CLIENT_WEBHOOK_GLOBAL_LIMIT = 10;
const MAX_TRACKED_USERS = 500;

const recentAlerts = new Map<string, number>();
const userWebhookTimestamps = new Map<string, number[]>();
const globalWebhookTimestamps: number[] = [];

export function resetErrorAlertDedupeForTests() {
  recentAlerts.clear();
  userWebhookTimestamps.clear();
  globalWebhookTimestamps.length = 0;
}

export function consumeClientWebhookBudget(
  userId: string,
  now = Date.now()
): boolean {
  const cutoff = now - CLIENT_WEBHOOK_WINDOW_MS;

  while (
    globalWebhookTimestamps.length > 0 &&
    globalWebhookTimestamps[0] <= cutoff
  ) {
    globalWebhookTimestamps.shift();
  }
  if (globalWebhookTimestamps.length >= CLIENT_WEBHOOK_GLOBAL_LIMIT) {
    return false;
  }

  if (userWebhookTimestamps.size >= MAX_TRACKED_USERS) {
    for (const [key, times] of userWebhookTimestamps) {
      const fresh = times.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        userWebhookTimestamps.delete(key);
      } else {
        userWebhookTimestamps.set(key, fresh);
      }
    }
    if (userWebhookTimestamps.size >= MAX_TRACKED_USERS) {
      const oldest = userWebhookTimestamps.keys().next().value;
      if (oldest !== undefined) userWebhookTimestamps.delete(oldest);
    }
  }

  const userTimes = (userWebhookTimestamps.get(userId) ?? []).filter(
    (ts) => ts > cutoff
  );
  if (userTimes.length >= CLIENT_WEBHOOK_USER_LIMIT) {
    userWebhookTimestamps.set(userId, userTimes);
    return false;
  }

  userTimes.push(now);
  userWebhookTimestamps.set(userId, userTimes);
  globalWebhookTimestamps.push(now);
  return true;
}

export function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function parseWebhookUrl(raw?: string): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

function parseWebhookSecret(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function isDuplicateAlert(signature: string, now: number): boolean {
  for (const [key, expiresAt] of recentAlerts) {
    if (expiresAt <= now) recentAlerts.delete(key);
  }
  const existing = recentAlerts.get(signature);
  return existing !== undefined && existing > now;
}

function recordAlertSent(signature: string, now: number): void {
  if (recentAlerts.size >= MAX_DEDUPE_ENTRIES) {
    const oldest = recentAlerts.keys().next().value;
    if (oldest !== undefined) recentAlerts.delete(oldest);
  }
  recentAlerts.set(signature, now + DEDUPE_WINDOW_MS);
}

function formatAlertText(entry: ErrorAlertPayload): string {
  const location = entry.path || entry.routePath || "(unknown path)";
  const scope =
    entry.source === "client"
      ? `client ${entry.boundary ?? "route"} boundary`
      : entry.routeType
        ? `server ${entry.routeType}`
        : "server";
  const parts = [
    `[${getAppName()}] Runtime error (${scope}) on ${location}: ${entry.message}`,
  ];
  if (entry.digest) {
    parts.push(`digest=${entry.digest}`);
  }
  return parts.join(" | ");
}

export async function sendErrorAlert(
  payload: ErrorAlertPayload,
  options: {
    webhookUrl?: string;
    webhookSecret?: string;
    now?: number;
    notifyWebhook?: boolean;
    beforeWebhook?: () => boolean;
  } = {}
): Promise<{ alerted: boolean }> {
  const message = sanitizeText(payload.message, 500) || "Unknown error";
  const digest = sanitizeText(payload.digest, 128) || undefined;
  const rawPath = sanitizeText(payload.path, 256);
  const path = rawPath ? rawPath.split(/[?#]/, 1)[0] || undefined : undefined;
  const routePath = sanitizeText(payload.routePath, 256) || undefined;
  const routeType = sanitizeText(payload.routeType, 64) || undefined;
  const method = sanitizeText(payload.method, 16) || undefined;

  const entry: ErrorAlertPayload = {
    source: payload.source,
    message,
    ...(digest ? { digest } : {}),
    ...(path ? { path } : {}),
    ...(method ? { method } : {}),
    ...(routePath ? { routePath } : {}),
    ...(routeType ? { routeType } : {}),
    ...(payload.boundary ? { boundary: payload.boundary } : {}),
  };

  console.error(
    JSON.stringify({
      event:
        payload.source === "client" ? "client_error_report" : "runtime_error",
      app: getAppName(),
      timestamp: new Date(options.now ?? Date.now()).toISOString(),
      ...entry,
    })
  );

  if (options.notifyWebhook === false) {
    return { alerted: false };
  }

  const webhookUrl = parseWebhookUrl(
    options.webhookUrl ?? process.env.ERROR_ALERT_WEBHOOK_URL
  );
  if (!webhookUrl) {
    return { alerted: false };
  }

  const webhookSecret = parseWebhookSecret(
    options.webhookSecret ?? process.env.ERROR_ALERT_WEBHOOK_SECRET
  );
  if (webhookSecret && webhookUrl.protocol !== "https:") {
    console.error(
      "Refusing to send error alert webhook secret over non-HTTPS URL"
    );
    return { alerted: false };
  }

  const now = options.now ?? Date.now();
  const signature = `${entry.source}:${entry.path ?? entry.routePath ?? ""}:${entry.digest ?? entry.message}`;
  if (isDuplicateAlert(signature, now)) {
    return { alerted: false };
  }
  if (options.beforeWebhook && !options.beforeWebhook()) {
    return { alerted: false };
  }
  recordAlertSent(signature, now);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (webhookSecret) {
    headers["X-Webhook-Secret"] = webhookSecret;
  }

  try {
    const res = await fetch(webhookUrl.href, {
      method: "POST",
      headers,
      redirect: webhookSecret ? "manual" : "follow",
      body: JSON.stringify({
        text: formatAlertText(entry),
        app: getAppName(),
        timestamp: new Date(now).toISOString(),
        ...entry,
      }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(
        `Error alert webhook returned ${res.status} for ${entry.source} error`
      );
      return { alerted: false };
    }
    return { alerted: true };
  } catch (err) {
    console.error("Failed to send error alert webhook:", err);
    return { alerted: false };
  }
}
