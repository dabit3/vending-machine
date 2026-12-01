import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

type Effect = () => void | (() => void);
const hookState = vi.hoisted(() => ({
  effects: [] as Effect[],
}));

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: Effect) => {
    hookState.effects.push(effect);
  },
}));

import AppError from "../app/error";
import GlobalError from "../app/global-error";
import {
  attemptDomErrorRecovery,
  installDomMutationGuard,
  isDomTamperingError,
  type NodeProtoLike,
} from "../lib/dom-mutation-guard";

// Minimal DOM Node implementation that enforces the standard NotFoundError
// invariants of Chromium and WebKit.
class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  constructor(public readonly label: string) {}

  appendChild<T extends FakeNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends FakeNode>(newNode: T, referenceNode: FakeNode | null): T {
    if (referenceNode !== null && referenceNode.parentNode !== this) {
      throw new DOMException(
        "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.",
        "NotFoundError"
      );
    }
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    if (referenceNode === null) {
      this.childNodes.push(newNode);
    } else {
      const idx = this.childNodes.indexOf(referenceNode);
      this.childNodes.splice(idx, 0, newNode);
    }
    newNode.parentNode = this;
    return newNode;
  }

  removeChild<T extends FakeNode>(child: T): T {
    if (child.parentNode !== this) {
      throw new DOMException(
        "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.",
        "NotFoundError"
      );
    }
    const idx = this.childNodes.indexOf(child);
    this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  hookState.effects = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DOM mutation guard", () => {
  test("reproduces Google Translate insertBefore/removeChild NotFoundError and prevents it when installed", () => {
    const button = new FakeNode("button");
    const copyIcon = new FakeNode("svg:copy");
    const textNode = new FakeNode("#text:Copy");
    button.appendChild(copyIcon);
    button.appendChild(textNode);

    // Simulate Google Translate wrapping React's bare text node in <font><font>...</font></font>.
    const outerFont = new FakeNode("font");
    const innerFont = new FakeNode("font");
    button.removeChild(textNode);
    innerFont.appendChild(textNode);
    outerFont.appendChild(innerFont);
    button.appendChild(outerFont);

    const checkIcon = new FakeNode("svg:check");

    // Without the guard, React's commit throws the exact production Chrome error.
    expect(() => button.insertBefore(checkIcon, textNode)).toThrow(
      /Failed to execute 'insertBefore' on 'Node'/
    );
    expect(() => button.removeChild(textNode)).toThrow(
      /Failed to execute 'removeChild' on 'Node'/
    );

    const uninstall = installDomMutationGuard(
      FakeNode.prototype as unknown as NodeProtoLike
    );
    try {
      // Idempotent second install is a no-op.
      const secondUninstall = installDomMutationGuard(
        FakeNode.prototype as unknown as NodeProtoLike
      );
      secondUninstall();

      // insertBefore resolves the <font> ancestor and inserts checkIcon right before it.
      const inserted = button.insertBefore(checkIcon, textNode);
      expect(inserted).toBe(checkIcon);
      expect(button.childNodes.map((n) => n.label)).toEqual([
        "svg:copy",
        "svg:check",
        "font",
      ]);

      // removeChild removes the wrapped text node from its <font> parent cleanly.
      const removed = button.removeChild(textNode);
      expect(removed).toBe(textNode);
      expect(textNode.parentNode).toBeNull();
      expect(innerFont.childNodes).toEqual([]);
    } finally {
      uninstall();
    }

    // After uninstall, native NotFoundError behavior is restored.
    const orphan = new FakeNode("#text:orphan");
    expect(() => button.removeChild(orphan)).toThrow(
      /Failed to execute 'removeChild' on 'Node'/
    );
  });

  test("appends newNode when referenceNode was completely detached and safely ignores detached removeChild", () => {
    const uninstall = installDomMutationGuard(
      FakeNode.prototype as unknown as NodeProtoLike
    );
    try {
      const container = new FakeNode("div");
      const existing = new FakeNode("span");
      container.appendChild(existing);

      const detachedRef = new FakeNode("#text:deleted-by-extension");
      const newCard = new FakeNode("article");

      container.insertBefore(newCard, detachedRef);
      expect(container.childNodes.map((n) => n.label)).toEqual([
        "span",
        "article",
      ]);

      const detachedChild = new FakeNode("#text:already-gone");
      expect(container.removeChild(detachedChild)).toBe(detachedChild);
    } finally {
      uninstall();
    }
  });
});

describe("DOM tampering error classification and recovery", () => {
  test("recognizes Chrome, Safari, and Firefox DOM tampering errors without false positives", () => {
    expect(
      isDomTamperingError(
        new Error(
          "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node."
        )
      )
    ).toBe(true);
    expect(
      isDomTamperingError(
        new Error(
          "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node."
        )
      )
    ).toBe(true);
    expect(
      isDomTamperingError(new Error("The object can not be found here."))
    ).toBe(true);
    expect(
      isDomTamperingError(
        new Error(
          "Node.insertBefore: Child to insert before is not a child of this node"
        )
      )
    ).toBe(true);

    expect(isDomTamperingError(new Error("Boom"))).toBe(false);
    expect(isDomTamperingError(new Error("Minified React error #301"))).toBe(
      false
    );
    expect(isDomTamperingError(null)).toBe(false);
  });

  test("attemptDomErrorRecovery reloads once per path within cooldown and never loops", () => {
    const storage = makeMemoryStorage();
    const reload = vi.fn();

    // First hit reloads.
    expect(
      attemptDomErrorRecovery({
        pathname: "/my-codes",
        now: 1_000,
        storage,
        reload,
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    // Repeat on same path within 15s is suppressed.
    expect(
      attemptDomErrorRecovery({
        pathname: "/my-codes",
        now: 10_000,
        storage,
        reload,
      })
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Different path reloads.
    expect(
      attemptDomErrorRecovery({
        pathname: "/swe-2-hands-on-workshop",
        now: 12_000,
        storage,
        reload,
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);

    // Same path after cooldown reloads again.
    expect(
      attemptDomErrorRecovery({
        pathname: "/swe-2-hands-on-workshop",
        now: 30_000,
        storage,
        reload,
      })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(3);

    // Blocked storage refuses to reload so it can never loop.
    expect(
      attemptDomErrorRecovery({
        pathname: "/my-codes",
        now: 50_000,
        storage: null,
        reload,
      })
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(3);
  });

  test("AppError and GlobalError auto-recover on first DOM tampering crash and show reload UI if it recurs", () => {
    const safariError = new Error("The object can not be found here.");
    const chromeError = new Error(
      "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node."
    );

    const routeHtml = renderToStaticMarkup(
      <AppError error={chromeError} retry={() => {}} />
    );
    expect(routeHtml).toContain("Page display interrupted");
    expect(routeHtml).toContain("Reload page");
    expect(routeHtml).not.toContain("Try again");

    const globalHtml = renderToStaticMarkup(
      <GlobalError error={safariError} retry={() => {}} />
    );
    expect(globalHtml).toContain("Page display interrupted");
    expect(globalHtml).toContain("Reload page");
    expect(globalHtml).not.toContain("Try again");

    // Verify effect behavior: first hit reloads without firing error report;
    // second hit within cooldown skips reload and reports the error.
    const storage = makeMemoryStorage();
    const reload = vi.fn();
    const sendBeacon = vi.fn().mockReturnValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", {
      location: {
        href: "https://trydevin.ai/my-codes",
        origin: "https://trydevin.ai",
        pathname: "/my-codes",
        reload,
      },
      sessionStorage: storage,
    });
    vi.stubGlobal("navigator", { sendBeacon });

    hookState.effects = [];
    renderToStaticMarkup(<AppError error={chromeError} retry={() => {}} />);
    hookState.effects.forEach((fn) => fn());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sendBeacon).not.toHaveBeenCalled();

    // Second crash on the same path within cooldown: no second reload, reports error.
    const secondCrash = new Error("The object can not be found here.");
    hookState.effects = [];
    renderToStaticMarkup(<AppError error={secondCrash} retry={() => {}} />);
    hookState.effects.forEach((fn) => fn());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});
