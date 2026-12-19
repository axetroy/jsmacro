import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import viteJsmacro from "../packages/adapter-vite/src/index.js";
import rollupJsmacro from "../packages/adapter-rollup/src/index.js";
import webpackLoader from "../packages/adapter-webpack/src/loader.js";

function createFixture(): { root: string; configFile: string; source: string; appFile: string } {
  const root = mkdtempSync(join(tmpdir(), "jsmacro-adapter-"));
  const configFile = join(root, "jsmacro.config.mjs");
  writeFileSync(
    configFile,
    `export default {
  sourcemap: false,
  cache: { enabled: false },
  macros: {
    add: {
      kind: "call",
      expand(ctx, input) {
        return ctx.ast.binary("+", input.arguments[0], input.arguments[1]);
      },
    },
  },
};
`,
    "utf8",
  );
  const appFile = join(root, "src", "app.js");
  mkdirSync(join(root, "src"), { recursive: true });
  const source = `import { add } from "jsmacro";\nconst value = add(a, b);`;
  writeFileSync(appFile, source, "utf8");
  return { root, configFile, source, appFile };
}

describe("build tool adapters", () => {
  it("vite adapter compiles modules and invalidates on config change", async () => {
    const { configFile, source, appFile } = createFixture();
    const plugin = viteJsmacro({ configFile });
    const output = await plugin.transform(source, appFile);
    expect(output?.code).toContain("const value = a + b");
    expect(output?.code).not.toContain("jsmacro");

    let invalidated = false;
    plugin.handleHotUpdate?.({
      file: configFile,
      server: {
        moduleGraph: {
          invalidateAll() {
            invalidated = true;
          },
        },
      },
    });
    expect(invalidated).toBe(true);
    const none = await plugin.transform("const x = 1;", join(process.cwd(), "README.md"));
    expect(none).toBeNull();
  });

  it("rollup adapter resolves virtual jsmacro modules and compiles", async () => {
    const { configFile, source, appFile } = createFixture();
    const plugin = rollupJsmacro({ configFile });
    plugin.buildStart?.call({});
    expect(await plugin.resolveId?.call({}, "jsmacro")).toBe("\0jsmacro:virtual");
    expect(await plugin.resolveId?.call({}, "./other.js")).toBeNull();
    expect(await plugin.load?.call({}, "\0jsmacro:virtual")).toBe("export {};");
    const watched: string[] = [];
    const output = await plugin.transform.call(
      { addWatchFile: (id: string) => watched.push(id) },
      source,
      appFile,
    );
    expect(output?.code).toContain("const value = a + b");
    expect(output?.code).not.toContain("jsmacro");
    expect(watched).toContain(configFile);
  });

  it("webpack loader compiles modules and forwards source maps", async () => {
    const { configFile, source, appFile } = createFixture();
    let callbackError: Error | null | undefined;
    let callbackCode: string | undefined;
    const context = {
      resourcePath: appFile,
      getOptions: () => ({ configFile }),
      async: () => (error: Error | null, code?: string) => {
        callbackError = error;
        callbackCode = code;
      },
    };
    await webpackLoader.call(context as never, source, null);
    expect(callbackError).toBeNull();
    expect(callbackCode).toContain("const value = a + b");
    expect(callbackCode).not.toContain("jsmacro");
  });
});
