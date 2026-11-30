import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "../app/api/version/route";
import { UpdateAvailableBanner } from "../components/VersionGuard";
import {
  IDLE_AUTO_RELOAD_MS,
  canAutoReloadForVersion,
  hasUnsavedOrActivePageState,
  isAdminOrWalkUpPath,
  isNewerVersionAvailable,
} from "../lib/app-version";

const originalVersion = process.env.NEXT_PUBLIC_APP_VERSION;

afterEach(() => {
  if (originalVersion === undefined) {
    delete process.env.NEXT_PUBLIC_APP_VERSION;
  } else {
    process.env.NEXT_PUBLIC_APP_VERSION = originalVersion;
  }
});

describe("/api/version", () => {
  test("returns the build version with no-store cache headers", async () => {
    process.env.NEXT_PUBLIC_APP_VERSION = "dpl_test_123";
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(
      "no-store, no-cache, must-revalidate",
    );
    expect(await res.json()).toEqual({ version: "dpl_test_123" });
  });

  test("falls back to dev when NEXT_PUBLIC_APP_VERSION is unset", async () => {
    delete process.env.NEXT_PUBLIC_APP_VERSION;
    const res = GET();
    expect(await res.json()).toEqual({ version: "dev" });
  });
});

describe("isNewerVersionAvailable", () => {
  test("detects mismatched production deployment versions", () => {
    expect(isNewerVersionAvailable("dpl_old", "dpl_new")).toBe(true);
    expect(isNewerVersionAvailable("dpl_same", "dpl_same")).toBe(false);
  });

  test("ignores dev and missing versions", () => {
    expect(isNewerVersionAvailable("dev", "dpl_new")).toBe(false);
    expect(isNewerVersionAvailable("dpl_old", "dev")).toBe(false);
    expect(isNewerVersionAvailable("dpl_old", null)).toBe(false);
    expect(isNewerVersionAvailable("dpl_old", "")).toBe(false);
  });
});

describe("isAdminOrWalkUpPath", () => {
  test("matches admin and walk-up routes only", () => {
    expect(isAdminOrWalkUpPath("/admin")).toBe(true);
    expect(isAdminOrWalkUpPath("/admin/events/abc")).toBe(true);
    expect(isAdminOrWalkUpPath("/wu")).toBe(true);
    expect(isAdminOrWalkUpPath("/wu/hackathon-2026")).toBe(true);

    expect(isAdminOrWalkUpPath("/")).toBe(false);
    expect(isAdminOrWalkUpPath("/hackathon-2026")).toBe(false);
    expect(isAdminOrWalkUpPath("/pickup/token")).toBe(false);
    expect(isAdminOrWalkUpPath("/admin-fake")).toBe(false);
    expect(isAdminOrWalkUpPath("/wu-fake")).toBe(false);
    expect(isAdminOrWalkUpPath(null)).toBe(false);
  });
});

describe("hasUnsavedOrActivePageState", () => {
  function fakeDocument(opts: {
    preventAutoReload?: boolean;
    dialog?: boolean;
    inputs?: Array<{ type?: string; value: string; initialValue?: string }>;
    textareas?: Array<{ value: string; initialValue?: string }>;
  }): { doc: Document; initialValues: WeakMap<Element, string> } {
    const initialValues = new WeakMap<Element, string>();
    const textareaEls = (opts.textareas ?? []).map((textarea) => {
      const el = { value: textarea.value } as unknown as Element;
      if (textarea.initialValue !== undefined) {
        initialValues.set(el, textarea.initialValue);
      }
      return el;
    });
    const inputEls = (opts.inputs ?? []).map((input) => {
      const el = {
        value: input.value,
        getAttribute: (attr: string) =>
          attr === "type" ? (input.type ?? null) : null,
      } as unknown as Element;
      if (input.initialValue !== undefined) {
        initialValues.set(el, input.initialValue);
      }
      return el;
    });

    const doc = {
      querySelector: (selector: string) => {
        if (selector === '[data-prevent-auto-reload="true"]') {
          return opts.preventAutoReload ? ({} as Element) : null;
        }
        if (selector === '[role="dialog"]') {
          return opts.dialog ? ({} as Element) : null;
        }
        return null;
      },
      querySelectorAll: (selector: string) => {
        if (selector === "textarea") {
          return textareaEls as unknown as NodeListOf<Element>;
        }
        if (selector === "input") {
          return inputEls as unknown as NodeListOf<Element>;
        }
        return [] as unknown as NodeListOf<Element>;
      },
    } as unknown as Document;

    return { doc, initialValues };
  }

  test("returns false for a clean page with untouched or non-text inputs", () => {
    const { doc, initialValues } = fakeDocument({
      inputs: [
        { type: "email", value: "", initialValue: "" },
        { type: "text", value: "Saved Event" },
        { type: "text", value: "Saved Event", initialValue: "Saved Event" },
        { type: "hidden", value: "token", initialValue: "" },
        { type: "checkbox", value: "on", initialValue: "" },
      ],
      textareas: [
        { value: "Saved notes" },
        { value: "Saved notes", initialValue: "Saved notes" },
      ],
    });
    expect(hasUnsavedOrActivePageState(doc, initialValues)).toBe(false);
  });

  test("returns true when an input, textarea, dialog, or opt-out marker is active", () => {
    const marker = fakeDocument({ preventAutoReload: true });
    expect(hasUnsavedOrActivePageState(marker.doc, marker.initialValues)).toBe(
      true,
    );

    const dialog = fakeDocument({ dialog: true });
    expect(hasUnsavedOrActivePageState(dialog.doc, dialog.initialValues)).toBe(
      true,
    );

    const editedInput = fakeDocument({
      inputs: [
        { type: "email", value: "nader@example.com", initialValue: "" },
      ],
    });
    expect(
      hasUnsavedOrActivePageState(editedInput.doc, editedInput.initialValues),
    ).toBe(true);

    const editedPrepopulated = fakeDocument({
      inputs: [
        {
          type: "text",
          value: "Renamed Event",
          initialValue: "Saved Event",
        },
      ],
    });
    expect(
      hasUnsavedOrActivePageState(
        editedPrepopulated.doc,
        editedPrepopulated.initialValues,
      ),
    ).toBe(true);

    const editedTextarea = fakeDocument({
      textareas: [{ value: "draft notes", initialValue: "" }],
    });
    expect(
      hasUnsavedOrActivePageState(
        editedTextarea.doc,
        editedTextarea.initialValues,
      ),
    ).toBe(true);
  });
});

describe("canAutoReloadForVersion", () => {
  const base = {
    pathname: "/wu/sf-meetup",
    serverVersion: "dpl_new",
    lastActivityAt: 1_000,
    now: 1_000 + IDLE_AUTO_RELOAD_MS,
    hasActiveState: false,
    lastReloadedVersion: null,
  };

  test("allows auto-reload on idle admin and walk-up pages", () => {
    expect(canAutoReloadForVersion(base)).toBe(true);
    expect(
      canAutoReloadForVersion({ ...base, pathname: "/admin/events/123" }),
    ).toBe(true);
  });

  test("blocks auto-reload on public routes, active state, recent activity, or repeated reloads", () => {
    expect(canAutoReloadForVersion({ ...base, pathname: "/sf-meetup" })).toBe(
      false,
    );
    expect(canAutoReloadForVersion({ ...base, hasActiveState: true })).toBe(
      false,
    );
    expect(
      canAutoReloadForVersion({
        ...base,
        now: base.lastActivityAt + IDLE_AUTO_RELOAD_MS - 1,
      }),
    ).toBe(false);
    expect(
      canAutoReloadForVersion({ ...base, lastReloadedVersion: "dpl_new" }),
    ).toBe(false);
  });
});

describe("UpdateAvailableBanner", () => {
  test("renders a status alert with a Refresh button", () => {
    const html = renderToStaticMarkup(
      <UpdateAvailableBanner onRefresh={vi.fn()} />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Update available");
    expect(html).toContain("Refresh");
    expect(html).toContain('data-version-update-banner="true"');
  });
});
