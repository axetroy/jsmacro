import { describe, expect, it } from "vitest";
import { isThenable, callMacroLifecycle } from "../src/index.js";

describe("runtime", () => {
  it("detects thenables", () => {
    expect(isThenable(Promise.resolve(1))).toBe(true);
    expect(isThenable({ then() {} })).toBe(true);
    expect(isThenable(1)).toBe(false);
    expect(isThenable(null)).toBe(false);
  });

  it("calls sync and async lifecycle methods", async () => {
    const sync = callMacroLifecycle((value: number) => value + 1, [1], "test/sync");
    expect(sync).toBe(2);
    const asyncValue = callMacroLifecycle(async (value: number) => value + 1, [1], "test/async");
    expect(await asyncValue).toBe(2);
  });
});
