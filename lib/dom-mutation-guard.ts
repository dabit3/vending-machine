type NodeLike = {
  parentNode: NodeLike | null;
};

export type NodeProtoLike = {
  removeChild: <T extends NodeLike>(this: NodeLike, child: T) => T;
  insertBefore: <T extends NodeLike>(
    this: NodeLike,
    newNode: T,
    referenceNode: NodeLike | null
  ) => T;
};

const patchedPrototypes = new WeakSet<object>();

const DOM_TAMPERING_PATTERNS = [
  /Failed to execute '(?:insertBefore|removeChild|replaceChild)' on 'Node'/i,
  /Node\.(?:insertBefore|removeChild|replaceChild):.*not a child of this node/i,
  /^The object can not be found here\.?$/i,
];

const RECOVERY_STORAGE_KEY = "trydevin_dom_recovery";
const RECOVERY_COOLDOWN_MS = 15_000;

function isNodeLike(value: unknown): value is NodeLike {
  return typeof value === "object" && value !== null && "parentNode" in value;
}

function isDescendantOf(node: NodeLike, ancestor: NodeLike): boolean {
  let current: NodeLike | null = node;
  while (current) {
    if (current === ancestor) return true;
    current = current.parentNode;
  }
  return false;
}

function findDirectChildContaining(
  parent: NodeLike,
  node: NodeLike
): NodeLike | null {
  let current: NodeLike | null = node;
  while (current && current.parentNode !== parent) {
    current = current.parentNode;
  }
  return current;
}

// Guards React's DOM commits against NotFoundError crashes when browser
// translators (Google/Safari/Edge Translate) or extensions wrap or detach
// text nodes that React still tracks.
export function installDomMutationGuard(
  targetProto?: NodeProtoLike | null
): () => void {
  const nodeProto =
    targetProto !== undefined
      ? targetProto
      : typeof Node === "function" && Node.prototype
        ? (Node.prototype as unknown as NodeProtoLike)
        : null;

  if (!nodeProto || patchedPrototypes.has(nodeProto)) {
    return () => {};
  }

  const originalRemoveChild = nodeProto.removeChild;
  const originalInsertBefore = nodeProto.insertBefore;

  if (
    typeof originalRemoveChild !== "function" ||
    typeof originalInsertBefore !== "function"
  ) {
    return () => {};
  }

  patchedPrototypes.add(nodeProto);

  nodeProto.removeChild = function removeChildGuarded<T extends NodeLike>(
    this: NodeLike,
    child: T
  ): T {
    if (isNodeLike(child) && child.parentNode !== this) {
      if (child.parentNode && isDescendantOf(child.parentNode, this)) {
        return originalRemoveChild.call(child.parentNode, child) as T;
      }
      return child;
    }
    return originalRemoveChild.call(this, child) as T;
  };

  nodeProto.insertBefore = function insertBeforeGuarded<T extends NodeLike>(
    this: NodeLike,
    newNode: T,
    referenceNode: NodeLike | null
  ): T {
    if (isNodeLike(referenceNode) && referenceNode.parentNode !== this) {
      const anchor = findDirectChildContaining(this, referenceNode);
      return originalInsertBefore.call(this, newNode, anchor) as T;
    }
    return originalInsertBefore.call(this, newNode, referenceNode) as T;
  };

  return () => {
    nodeProto.removeChild = originalRemoveChild;
    nodeProto.insertBefore = originalInsertBefore;
    patchedPrototypes.delete(nodeProto);
  };
}

export function isDomTamperingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message.trim()
      : "";
  if (!message) return false;
  return DOM_TAMPERING_PATTERNS.some((pattern) => pattern.test(message));
}

export function attemptDomErrorRecovery(options?: {
  pathname?: string;
  now?: number;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
}): boolean {
  if (typeof window === "undefined" && !options?.storage && !options?.reload) {
    return false;
  }

  const pathname =
    options?.pathname ??
    (typeof window !== "undefined" ? window.location.pathname : "/");
  const now = options?.now ?? Date.now();
  const reload =
    options?.reload ??
    (typeof window !== "undefined"
      ? () => window.location.reload()
      : undefined);

  if (!reload) return false;

  let storage: Pick<Storage, "getItem" | "setItem"> | null = null;
  if (options && "storage" in options) {
    storage = options.storage ?? null;
  } else if (typeof window !== "undefined") {
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
  }

  // Without sessionStorage we cannot guard against an infinite reload loop.
  if (!storage) return false;

  try {
    const raw = storage.getItem(RECOVERY_STORAGE_KEY);
    if (raw) {
      const prev = JSON.parse(raw) as { path?: unknown; at?: unknown };
      if (
        prev.path === pathname &&
        typeof prev.at === "number" &&
        now - prev.at >= 0 &&
        now - prev.at < RECOVERY_COOLDOWN_MS
      ) {
        return false;
      }
    }
    storage.setItem(
      RECOVERY_STORAGE_KEY,
      JSON.stringify({ path: pathname, at: now })
    );
  } catch {
    return false;
  }

  reload();
  return true;
}
