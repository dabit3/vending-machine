import { afterEach, describe, expect, test, vi } from "vitest";
import { formatShareCodeText, shareCode } from "../lib/share-code";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("formatShareCodeText", () => {
  test("formats a single code with value, expiry, and event link", () => {
    const expiresAt = Date.UTC(2030, 5, 15, 12, 0, 0);
    const { title, text } = formatShareCodeText({
      eventName: "Launch Night",
      eventSlug: "launch-night",
      origin: "https://trydevin.ai",
      codes: [
        {
          code: "DEVIN-42",
          codeType: "Pro",
          creditAmount: "20",
          expiresAt,
        },
      ],
    });

    expect(title).toBe("Launch Night credit code");
    expect(text).toContain("Pro — $20 in credits");
    expect(text).toContain("Code: DEVIN-42");
    expect(text).toContain("Redeem by");
    expect(text).toContain("https://trydevin.ai/launch-night");
  });

  test("formats multiple codes and falls back to /my-codes when slug is absent", () => {
    const { title, text } = formatShareCodeText({
      eventName: "Hackathon",
      codes: [
        { code: "PRO-1", codeType: "Pro", creditAmount: "20" },
        { code: "MAX-2", codeType: "Max", creditAmount: "200" },
      ],
    });

    expect(title).toBe("Hackathon credit codes");
    expect(text).toContain("Code: PRO-1");
    expect(text).toContain("Code: MAX-2");
    expect(text).toContain("https://trydevin.ai/my-codes");
  });
});

describe("shareCode", () => {
  test("uses navigator.share when available", async () => {
    const shareMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share: shareMock });

    const outcome = await shareCode({ title: "Title", text: "Code: ABC" });
    expect(outcome).toBe("shared");
    expect(shareMock).toHaveBeenCalledWith({ title: "Title", text: "Code: ABC" });
  });

  test("returns cancelled without falling back when user dismisses share sheet", async () => {
    const abortErr = Object.assign(new Error("Share canceled"), {
      name: "AbortError",
    });
    const shareMock = vi.fn().mockRejectedValue(abortErr);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", {
      share: shareMock,
      clipboard: { writeText },
    });

    const outcome = await shareCode({ title: "Title", text: "Code: ABC" });
    expect(outcome).toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });

  test("falls back to clipboard copy when navigator.share is unavailable", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const outcome = await shareCode({ title: "Title", text: "Code: ABC" });
    expect(outcome).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("Code: ABC");
  });

  test("falls back to clipboard copy when navigator.share throws a non-abort error", async () => {
    const shareMock = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      share: shareMock,
      clipboard: { writeText },
    });

    const outcome = await shareCode({ title: "Title", text: "Code: ABC" });
    expect(outcome).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("Code: ABC");
  });
});
