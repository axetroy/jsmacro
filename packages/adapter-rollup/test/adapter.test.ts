import { describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jsmacro from "../src/index.js";

describe("rollup adapter", () => {
  it("creates a plugin", () => {
    const plugin = jsmacro();
    expect(plugin.name).toBe("@jsmacro/adapter-rollup");
    expect(typeof plugin.transform).toBe("function");
  });

  it("resolves jsmacro imports to a virtual module", async () => {
    const root = join(tmpdir(), `jsmacro-rollup-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath });
    const resolved = await plugin.resolveId?.("jsmacro");
    const virtualId = `${String.fromCharCode(0)}jsmacro:virtual`;
    expect(resolved).toBe(virtualId);
    const loaded = plugin.load?.(virtualId);
    expect(loaded).toBe("export {};");
    rmSync(root, { recursive: true, force: true });
  });

  it("returns null for excluded files", async () => {
    const root = join(tmpdir(), `jsmacro-rollup-excluded-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath, include: ["**/*.ts"] });
    const result = await plugin.transform("const value = 1;", join(root, "src", "app.js"));
    expect(result).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws on compile errors", async () => {
    const root = join(tmpdir(), `jsmacro-rollup-error-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      sourcePath,
      "const value = ;\
",
    );
    const plugin = jsmacro({ configFile: configPath });
    await expect(plugin.transform("const value = ;", sourcePath)).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it("transforms included files", async () => {
    const root = join(tmpdir(), `jsmacro-rollup-transform-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      sourcePath,
      "const value = 1;\
",
    );
    const plugin = jsmacro({ configFile: configPath });
    const result = await plugin.transform("const value = 1;", sourcePath);
    expect(result?.code).toContain("const value = 1");
    rmSync(root, { recursive: true, force: true });
  });
});
