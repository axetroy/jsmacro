import { describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jsmacro } from "../src/index.js";

describe("vite adapter", () => {
  it("creates a plugin", () => {
    const plugin = jsmacro();
    expect(plugin.name).toBe("@jsmacro/adapter-vite");
    expect(typeof plugin.transform).toBe("function");
  });

  it("respects include and hmr options", () => {
    const plugin = jsmacro({ include: ["**/*.ts"], hmr: false });
    expect(plugin.handleHotUpdate?.({ file: "x", server: {} as any })).toBeUndefined();
  });

  it("invalidates config on configResolved and handleHotUpdate", () => {
    const root = join(tmpdir(), `jsmacro-vite-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath, hmr: true });
    plugin.configResolved?.({ root: "/tmp" });
    const server = {
      moduleGraph: { invalidateAll: () => undefined, idToModuleMap: new Map() },
      watcher: { add: () => undefined, on: () => undefined },
    } as any;
    plugin.configureServer?.(server);
    const modules = plugin.handleHotUpdate?.({ file: configPath, server });
    expect(Array.isArray(modules)).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it("transforms included files", async () => {
    const root = join(tmpdir(), `jsmacro-vite-transform-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = 1;\n");
    const plugin = jsmacro({ configFile: configPath });
    const result = await plugin.transform("const value = 1;", sourcePath);
    expect(result?.code).toContain("const value = 1");
    rmSync(root, { recursive: true, force: true });
  });
});
