import { describe, expect, it } from "vitest";
import { isThenable, callMacroLifecycle, loadModule, MacroExecutionError } from "../src/index.js";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

  it("wraps thrown sync and async errors", async () => {
    expect(() =>
      callMacroLifecycle(
        () => {
          throw new Error("boom");
        },
        [],
        "test/boom",
      ),
    ).toThrow(MacroExecutionError);
    const asyncResult = callMacroLifecycle(
      async () => {
        throw new Error("boom");
      },
      [],
      "test/boom",
    );
    await expect(asyncResult).rejects.toBeInstanceOf(MacroExecutionError);
  });

  it("loads modules from file paths and unresolved specifiers", async () => {
    const dir = join(tmpdir(), `jsmacro-runtime-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "mod.mjs");
    writeFileSync(file, "export default { value: 7 };\nexport const named = 3;\n");
    const mod = await loadModule(file);
    expect((mod as any).value).toBe(7);
    expect((mod as any).named).toBe(3);
    rmSync(dir, { recursive: true, force: true });
  });
});
