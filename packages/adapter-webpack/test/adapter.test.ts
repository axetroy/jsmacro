import { describe, expect, it } from "vitest";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jsmacroLoader from "../src/loader.js";

describe("webpack adapter", () => {
  it("compiles a module through the async callback", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(
      configPath,
      "export default { macros: {}, cache: { enabled: false }, sourcemap: false };",
    );
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = 1;");
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
      async: () => (error: Error | null, content?: string, map?: unknown) => {
        expect(error).toBeNull();
        expect(content).toContain("const value = 1");
        expect(map).toBeNull();
      },
    };
    await jsmacroLoader.call(ctx, "const value = 1;", null);
    rmSync(root, { recursive: true, force: true });
  });

  it("compiles a module through the sync callback", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-sync-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = 1;");
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
      callback: (error: Error | null, content?: string) => {
        expect(error).toBeNull();
        expect(content).toContain("const value = 1");
      },
    };
    await jsmacroLoader.call(ctx, "const value = 1;", null);
    rmSync(root, { recursive: true, force: true });
  });

  it("returns code when no callback is provided", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-return-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = 1;");
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
    };
    const result = await jsmacroLoader.call(ctx, "const value = 1;", null);
    expect(result).toContain("const value = 1");
    rmSync(root, { recursive: true, force: true });
  });

  it("fails on compile errors through async", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-error-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
      async: () => (error: Error | null) => {
        expect(error).toBeInstanceOf(Error);
      },
    };
    await jsmacroLoader.call(ctx, "const value = ;", null);
    rmSync(root, { recursive: true, force: true });
  });

  it("fails on compile errors through callback", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-error-cb-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
      callback: (error: Error | null) => {
        expect(error).toBeInstanceOf(Error);
      },
    };
    await jsmacroLoader.call(ctx, "const value = ;", null);
    rmSync(root, { recursive: true, force: true });
  });

  it("throws synchronously when no callback is available", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-throw-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    const ctx: any = {
      resourcePath: sourcePath,
      getOptions: () => ({ configFile: configPath }),
    };
    await expect(jsmacroLoader.call(ctx, "const value = ;", null)).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it("throws when config loading fails without callback", async () => {
    const ctx: any = {
      resourcePath: "/tmp/app.js",
      getOptions: () => ({ configFile: "/tmp/does-not-exist-config.js" }),
    };
    await expect(jsmacroLoader.call(ctx, "const value = 1;", null)).rejects.toThrow();
  });

  it("reports config loading failure through async", async () => {
    const ctx: any = {
      resourcePath: "/tmp/app.js",
      getOptions: () => ({ configFile: "/tmp/does-not-exist-config.js" }),
      async: () => (error: Error | null) => {
        expect(error).toBeInstanceOf(Error);
      },
    };
    await jsmacroLoader.call(ctx, "const value = 1;", null);
  });

  it("reports config loading failure through callback", async () => {
    const ctx: any = {
      resourcePath: "/tmp/app.js",
      getOptions: () => ({ configFile: "/tmp/does-not-exist-config.js" }),
      callback: (error: Error | null) => {
        expect(error).toBeInstanceOf(Error);
      },
    };
    await jsmacroLoader.call(ctx, "const value = 1;", null);
  });

  it("compiles with default options and no getOptions", async () => {
    const root = join(tmpdir(), `jsmacro-webpack-default-${Date.now()}`);
    mkdirSync(root, { recursive: true });
    const configPath = join(root, "jsmacro.config.js");
    writeFileSync(configPath, "export default { macros: {}, cache: { enabled: false } };");
    const sourcePath = join(root, "src", "app.js");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(sourcePath, "const value = 1;");
    const originalCwd = process.cwd();
    process.chdir(root);
    const ctx: any = {
      resourcePath: sourcePath,
    };
    const result = await jsmacroLoader.call(ctx, "const value = 1;", null);
    expect(result).toContain("const value = 1");
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
  });
});
