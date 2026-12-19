import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadMacroPackage,
  loadMacroPackageFromManifest,
  resolvePackageManifestPath,
} from "../packages/core/src/compiler/package.js";

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `jsmacro-${prefix}-`));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
}

const macroSource = `export const useMe = { kind: "call", dependencies: { files: ["own.txt"], env: ["ENV_B", "ENV_C"] }, expand(ctx) { return ctx.ast.literal(1); } };`;
const defaultMacroSource = `export default { kind: "call", expand(ctx) { return ctx.ast.literal(2); } };`;

describe("macro package loading", () => {
  it("loads exports, dependencies, kinds and plugins", async () => {
    const root = tempDir("pkg-load");
    writeFiles(root, {
      "package.json": JSON.stringify({
        name: "fixture-pkg",
        version: "1.0.0",
        type: "module",
        jsmacro: {
          exports: {
            useMe: { kind: "call", file: "./named.mjs" },
            fallback: { kind: "call", file: "./default.mjs" },
            bad: { kind: "call", file: "./bad.mjs" },
          },
          dependencies: { files: ["./templates/**/*.txt"], env: ["ENV_A", "ENV_B"] },
          kinds: { custom: "./kind.mjs", named: "./kind-named.mjs", bad: "./bad-kind.mjs" },
          plugin: "./plugin.mjs",
        },
      }),
      "named.mjs": macroSource,
      "default.mjs": defaultMacroSource,
      "bad.mjs": "export const notMacro = { kind: 'call' };",
      "kind.mjs": "export default { kind: 'custom', discover() { return undefined; } };",
      "kind-named.mjs": "export const kind = 'named'; export const discover = () => undefined;",
      "bad-kind.mjs": "export default {};",
      "plugin.mjs": "export default { name: 'fixture-plugin', hooks: {} };",
    });
    const diagnostics: Array<{ code: string }> = [];
    const loaded = await loadMacroPackageFromManifest(join(root, "package.json"), {
      diagnostics: { report: (d: { code: string }) => diagnostics.push(d) } as never,
      coreVersion: "1.0.0",
    });
    expect(loaded.compatible).toBe(true);
    expect(Object.keys(loaded.macros).sort()).toEqual(["fallback", "useMe"]);
    expect(loaded.macros.useMe?.dependencies?.env?.sort()).toEqual(["ENV_A", "ENV_B", "ENV_C"]);
    expect(loaded.macros.useMe?.dependencies?.files?.length).toBe(2);
    expect(
      loaded.macros.useMe?.dependencies?.files?.some((file) => file.includes("templates")),
    ).toBe(true);
    expect(loaded.kinds.map((kind) => kind.kind).sort()).toEqual(["custom", "named"]);
    expect(loaded.plugins.map((plugin) => plugin.name)).toEqual(["fixture-plugin"]);
    expect(Object.keys(loaded.moduleFiles.macros).sort()).toEqual(["fallback", "useMe"]);
    expect(loaded.moduleFiles.kinds.length).toBe(2);
    expect(loaded.moduleFiles.plugins.length).toBe(1);
    expect(diagnostics.some((d) => d.code === "JS0800")).toBe(true);
  });

  it("handles invalid plugins, missing manifests and defaults", async () => {
    const root = tempDir("pkg-invalid");
    writeFiles(root, {
      "basic/package.json": JSON.stringify({ jsmacro: {} }),
      "no-manifest/package.json": JSON.stringify({ version: "1.0.0" }),
      "bad-plugin/package.json": JSON.stringify({
        name: "bad-plugin",
        version: "1.0.0",
        jsmacro: { plugin: "./plugin.mjs", kinds: { bad: "./kind.mjs" } },
      }),
      "bad-plugin/plugin.mjs": "export default {};",
      "bad-plugin/kind.mjs": "export default { kind: 1 };",
    });
    const basic = await loadMacroPackageFromManifest(join(root, "basic", "package.json"));
    expect(basic.compatible).toBe(true);
    expect(basic.macros).toEqual({});
    expect(basic.kinds).toEqual([]);
    expect(basic.plugins).toEqual([]);

    await expect(
      loadMacroPackageFromManifest(join(root, "no-manifest", "package.json")),
    ).rejects.toThrow(/缺少 jsmacro 清单字段/);

    const bad = await loadMacroPackageFromManifest(join(root, "bad-plugin", "package.json"));
    expect(bad.kinds).toEqual([]);
    expect(bad.plugins).toEqual([]);
  });

  it("reports incompatible packages and skips expansion", async () => {
    const root = tempDir("pkg-compat");
    writeFiles(root, {
      "compat/package.json": JSON.stringify({
        name: "compat",
        version: "1.0.0",
        jsmacro: {
          compat: "<1.0.0",
          exports: { x: { kind: "call", file: "./m.mjs" } },
        },
      }),
      "compat/m.mjs": defaultMacroSource,
      "ok/package.json": JSON.stringify({
        name: "ok",
        version: "1.0.0",
        jsmacro: { compat: ">=1.0.0", exports: { x: { kind: "call", file: "./m.mjs" } } },
      }),
      "ok/m.mjs": defaultMacroSource,
    });
    const diagnostics: Array<{ code: string }> = [];
    const incompatible = await loadMacroPackageFromManifest(join(root, "compat", "package.json"), {
      coreVersion: "2.0.0",
      diagnostics: { report: (d: { code: string }) => diagnostics.push(d) } as never,
    });
    expect(incompatible.compatible).toBe(false);
    expect(incompatible.macros).toEqual({});
    expect(diagnostics.some((d) => d.code === "JS0800")).toBe(true);

    const noDiagnostics = await loadMacroPackageFromManifest(join(root, "compat", "package.json"), {
      coreVersion: "2.0.0",
    });
    expect(noDiagnostics.compatible).toBe(false);

    const compatible = await loadMacroPackageFromManifest(join(root, "ok", "package.json"), {
      coreVersion: "1.5.0",
    });
    expect(compatible.compatible).toBe(true);
    expect(Object.keys(compatible.macros)).toEqual(["x"]);
    const noCoreVersion = await loadMacroPackageFromManifest(join(root, "ok", "package.json"));
    expect(noCoreVersion.compatible).toBe(true);
  });

  it("resolves installed manifests and loads packages by specifier", async () => {
    const root = tempDir("pkg-resolve");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "root", version: "1.0.0" }),
      "node_modules/dep-pkg/package.json": JSON.stringify({
        name: "dep-pkg",
        version: "1.0.0",
        jsmacro: { exports: { x: { kind: "call", file: "./m.mjs" } } },
      }),
      "node_modules/dep-pkg/m.mjs": defaultMacroSource,
      "node_modules/dep-esm/package.json": JSON.stringify({
        name: "dep-esm",
        version: "1.0.0",
        main: "./index.mjs",
        exports: { ".": "./index.mjs" },
        jsmacro: {},
      }),
      "node_modules/dep-esm/index.mjs": "export default 1;",
    });
    const fromFile = join(root, "package.json");
    expect(resolvePackageManifestPath("dep-pkg", fromFile)).toBe(
      join(root, "node_modules", "dep-pkg", "package.json"),
    );
    expect(resolvePackageManifestPath("dep-pkg", root)).toBe(
      join(root, "node_modules", "dep-pkg", "package.json"),
    );
    expect(resolvePackageManifestPath("dep-pkg", join(root, "missing"))).toBe(
      join(root, "node_modules", "dep-pkg", "package.json"),
    );
    expect(resolvePackageManifestPath("missing-pkg", fromFile)).toBeUndefined();
    expect(resolvePackageManifestPath("dep-esm", fromFile)).toBe(
      join(root, "node_modules", "dep-esm", "package.json"),
    );

    const loaded = await loadMacroPackage("dep-pkg", { from: fromFile });
    expect(Object.keys(loaded.macros)).toEqual(["x"]);
    await expect(loadMacroPackage("definitely-missing-pkg", { from: fromFile })).rejects.toThrow(
      /找不到宏包/,
    );
  });
});
