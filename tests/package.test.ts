import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadMacroPackage } from "@jsmacro/core";

const built = existsSync(new URL("../packages/macros/dist/macros/json.macro.js", import.meta.url));

describe.skipIf(!built)("macro package manifest", () => {
  it("loads macros declared in package.json#jsmacro", async () => {
    const loaded = await loadMacroPackage("@jsmacro/macros", {
      coreVersion: "1.0.0",
    });
    expect(loaded.manifest.diagnosticPrefix).toBe("JSM");
    expect(Object.keys(loaded.macros)).toContain("json");
    expect(loaded.macros.json).toHaveProperty("expand");
  });
});
