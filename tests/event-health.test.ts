import { expect, test } from "vitest";
import { getStockStatus } from "../lib/event-health";

test("getStockStatus distinguishes none, empty, low, and healthy pools", () => {
  expect(getStockStatus({ totalCodes: 0, remainingCodes: 0 })).toBe("none");
  expect(getStockStatus({ totalCodes: 20, remainingCodes: 0 })).toBe("empty");
  expect(getStockStatus({ totalCodes: 100, remainingCodes: 10 })).toBe("low");
  expect(getStockStatus({ totalCodes: 100, remainingCodes: 11 })).toBe("ok");
  expect(getStockStatus({ totalCodes: 20, remainingCodes: 5 })).toBe("low");
  expect(getStockStatus({ totalCodes: 20, remainingCodes: 6 })).toBe("ok");
  // Small fresh pools (e.g. 5/5 or 1/1) are not falsely flagged as low stock.
  expect(getStockStatus({ totalCodes: 5, remainingCodes: 5 })).toBe("ok");
  expect(getStockStatus({ totalCodes: 5, remainingCodes: 2 })).toBe("low");
  expect(getStockStatus({ totalCodes: 1, remainingCodes: 1 })).toBe("ok");
});
