import { describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadAdapterConfig,
  isAdapterIncluded,
  compileAdapterFile,
} from "../src/adapters/shared.js";
import { createParserAdapter } from "@jsmacro/parser-estree";

describe("adapter shared helpers", () => {
  it("loads a config without a default export as empty config", async () => {
    const root = join(tmpdir(), `jsmacro-shared-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export const value = 1;\n");
    const loaded = await loadAdapterConfig(configPath);
    expect(loaded.config).toEqual({});
    expect(loaded.root).toBe(root);
    rmSync(root, { recursive: true, force: true });
  });

  it("detects node_modules and include matches", () => {
    expect(isAdapterIncluded("/x/node_modules/a.js", ["**/*.js"])).toBe(false);
    expect(isAdapterIncluded("/x/src/a.ts", ["**/*.ts"])).toBe(true);
    expect(isAdapterIncluded("/x/src/a.ts", ["**/*.js"])).toBe(false);
  });

  it("compiles with an empty relative path", async () => {
    const root = join(tmpdir(), `jsmacro-shared-compile-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const loaded = await loadAdapterConfig(configPath);
    const compiled = await compileAdapterFile({
      root: loaded.root,
      config: loaded.config,
      parser: createParserAdapter(),
      absolute: loaded.root,
      code: "const value = 1;\n",
    });
    expect(compiled.code).toContain("const value = 1");
    rmSync(root, { recursive: true, force: true });
  });

  it("throws when compilation fails", async () => {
    const root = join(tmpdir(), `jsmacro-shared-fail-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const loaded = await loadAdapterConfig(configPath);
    await expect(
      compileAdapterFile({
        root: loaded.root,
        config: loaded.config,
        parser: createParserAdapter(),
        absolute: join(loaded.root, "src", "app.js"),
        code: "const value = ;\n",
      }),
    ).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws with fallback message when report is empty", async () => {
    const root = join(tmpdir(), `jsmacro-shared-empty-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const loaded = await loadAdapterConfig(configPath);
    await expect(
      compileAdapterFile({
        root: loaded.root,
        config: loaded.config,
        parser: createParserAdapter(),
        absolute: join(loaded.root, "src", "empty.js"),
        code: "",
      }),
    ).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });
});
