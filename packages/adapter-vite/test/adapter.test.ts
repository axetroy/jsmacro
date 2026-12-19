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

  it("returns null for excluded files", async () => {
    const root = join(tmpdir(), `jsmacro-vite-excluded-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath, include: ["**/*.ts"] });
    const result = await plugin.transform("const value = 1;", join(root, "src", "app.js"));
    expect(result).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws on compile errors", async () => {
    const root = join(tmpdir(), `jsmacro-vite-error-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = ;\n");
    const plugin = jsmacro({ configFile: configPath });
    await expect(plugin.transform("const value = ;", sourcePath)).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it("invalidates modules without invalidateAll", () => {
    const root = join(tmpdir(), `jsmacro-vite-invalidate-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath, hmr: true });
    const server = {
      moduleGraph: {
        idToModuleMap: new Map([["a", { id: "a" }]]),
        invalidateModule: () => undefined,
      },
      watcher: { add: () => undefined, on: () => undefined },
    } as any;
    plugin.configureServer?.(server);
    const modules = plugin.handleHotUpdate?.({ file: configPath, server });
    expect(Array.isArray(modules)).toBe(true);
    expect((modules as any[]).length).toBe(1);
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

  it("handles optional hooks, watcher events and module graph variants", async () => {
    const root = join(tmpdir(), `jsmacro-vite-branches-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };\n");
    const plugin = jsmacro({ configFile: configPath, hmr: true });
    plugin.configResolved?.({});
    plugin.configureServer?.({} as any);
    let listener: ((file: string) => void) | undefined;
    plugin.configureServer?.({
      watcher: {
        add: () => undefined,
        on: (_event, handler) => {
          listener = handler;
        },
      },
    } as any);
    listener?.(join(root, "other.js"));
    listener?.(configPath);
    expect(
      plugin.handleHotUpdate?.({ file: join(root, "other.js"), server: {} as any }),
    ).toBeUndefined();
    expect(
      plugin.handleHotUpdate?.({
        file: configPath,
        server: { moduleGraph: { invalidateAll: () => undefined } } as any,
      }),
    ).toEqual([]);
    expect(plugin.handleHotUpdate?.({ file: configPath, server: {} as any })).toEqual([]);
    expect(
      await plugin.transform("const x = 1;", join(root, "node_modules", "pkg", "a.js")),
    ).toBeNull();
    const queryResult = await plugin.transform("const x = 1;", `${configPath}?t=1`);
    expect(queryResult?.code).toContain("const x = 1");
    rmSync(root, { recursive: true, force: true });
  });
});
