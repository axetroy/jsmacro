import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkMacroPackageLockfile,
  detectDiamondDependency,
  parseMacroDependency,
  readLockfileVersions,
  resolveMacroPackages,
} from "../packages/core/src/compiler/dependency.js";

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

const macroModule = `export const m = { kind: "call", expand(ctx) { return ctx.ast.literal(1); } };`;
const defaultMacroModule = `export default { kind: "call", expand(ctx) { return ctx.ast.literal(1); } };`;

function pkgManifest(
  name: string,
  version: string,
  extra: Record<string, unknown> = {},
  exportsSpec: Record<string, unknown> = { m: { kind: "call", file: "./macro.mjs" } },
) {
  return {
    name,
    version,
    jsmacro: { exports: exportsSpec, ...extra },
  };
}

describe("dependency helpers", () => {
  it("parses macro dependency specifiers", () => {
    expect(parseMacroDependency("pkg")).toEqual({ name: "pkg", range: "*" });
    expect(parseMacroDependency("pkg@1.2.3")).toEqual({ name: "pkg", range: "1.2.3" });
    expect(parseMacroDependency(" @scope/pkg@^1.0.0 ")).toEqual({
      name: "@scope/pkg",
      range: "^1.0.0",
    });
    expect(parseMacroDependency("pkg@")).toEqual({ name: "pkg", range: "*" });
  });

  it("detects diamond dependencies and deduplicates dependents", () => {
    expect(detectDiamondDependency([])).toEqual([]);
    expect(
      detectDiamondDependency([
        { packageName: "a", version: "1.0.0", dependencies: [{ name: "c", version: "1.0.0" }] },
        { packageName: "b", version: "1.0.0", dependencies: [{ name: "c", version: "1.0.0" }] },
      ]),
    ).toEqual([]);
    const conflicts = detectDiamondDependency([
      {
        packageName: "a",
        version: "1.0.0",
        dependencies: [
          { name: "c", version: "1.0.0" },
          { name: "c", version: "1.0.0" },
        ],
      },
      { packageName: "b", version: "2.0.0", dependencies: [{ name: "c", version: "2.0.0" }] },
      { packageName: "d", version: "1.0.0", dependencies: [{ name: "x", version: "zzz" }] },
      { packageName: "e", version: "1.0.0", dependencies: [{ name: "x", version: "1.0.0" }] },
    ]);
    expect(conflicts).toHaveLength(2);
    const c = conflicts.find((conflict) => conflict.name === "c")!;
    expect(c.versions).toEqual(["1.0.0", "2.0.0"]);
    expect(c.dependents).toHaveLength(2);
    const x = conflicts.find((conflict) => conflict.name === "x")!;
    expect(x.versions).toEqual(["1.0.0", "zzz"]);
  });

  it("reads package-lock, npm-shrinkwrap and pnpm lockfiles", () => {
    const root = tempDir("lock-pkg");
    writeFiles(root, {
      "package-lock.json": JSON.stringify({
        packages: {
          "node_modules/a": { version: "1.0.0" },
          "node_modules/@scope/b": { version: "2.0.0" },
          "node_modules/@scope/b/node_modules/nested": { version: "3.0.0" },
          "not-a-node-module": { version: "9.9.9" },
          "node_modules/bad": { version: "not-semver" },
        },
        dependencies: {
          c: { version: "4.0.0", dependencies: { d: { version: "5.0.0" } } },
          e: {},
        },
      }),
    });
    const lock = readLockfileVersions(root);
    expect(lock.lockfile).toContain("package-lock.json");
    expect([...(lock.versions.get("a") ?? [])]).toEqual(["1.0.0"]);
    expect([...(lock.versions.get("d") ?? [])]).toEqual(["5.0.0"]);
    expect(lock.versions.has("bad")).toBe(false);

    const badJson = tempDir("lock-bad");
    writeFiles(badJson, { "package-lock.json": "{broken" });
    expect(readLockfileVersions(badJson).versions.size).toBe(0);

    const shrink = tempDir("lock-shrink");
    writeFiles(shrink, {
      "npm-shrinkwrap.json": JSON.stringify({
        packages: { "node_modules/s": { version: "1.2.3" } },
      }),
    });
    expect([...(readLockfileVersions(shrink).versions.get("s") ?? [])]).toEqual(["1.2.3"]);

    const pnpmRoot = tempDir("lock-pnpm");
    writeFiles(pnpmRoot, {
      "pnpm-lock.yaml": [
        "lockfileVersion: '9.0'",
        "importers:",
        "  .:",
        "    dependencies:",
        "      importer-pkg:",
        "        specifier: ^1.0.0",
        "        version: 1.5.0",
        "      misplaced:",
        "        specifier: ^1.0.0",
        "packages:",
        "  /pkg-a@2.0.0:",
        "    resolution: {}",
        "  '@scope/pkg-b@3.0.0(peer@1.0.0)':",
        "    resolution: {}",
        "  /invalid:",
        "    resolution: {}",
        '  "/pkg-c@4.0.0":',
        "    resolution: {}",
        "  importer-pkg@5.0.0:",
      ].join("\n"),
    });
    const pnpm = readLockfileVersions(pnpmRoot).versions;
    expect([...(pnpm.get("importer-pkg") ?? [])].sort()).toEqual(["1.5.0", "5.0.0"]);
    expect([...(pnpm.get("pkg-a") ?? [])]).toEqual(["2.0.0"]);
    expect([...(pnpm.get("@scope/pkg-b") ?? [])]).toEqual(["3.0.0"]);
    expect([...(pnpm.get("pkg-c") ?? [])]).toEqual(["4.0.0"]);
    expect(pnpm.has("invalid")).toBe(false);
  });

  it("reads yarn lockfiles and reports lockfile mismatches", () => {
    const root = tempDir("lock-yarn");
    writeFiles(root, {
      "yarn.lock": [
        "# yarn lockfile v1",
        "",
        'pkg-a@^1.0.0, "pkg-a@^2.0.0":',
        '  version "1.2.3"',
        "  resolved x",
        "@scope/pkg-b@^1.0.0:",
        '  version "2.0.0"',
        "plain-entry:",
        '  version "1.0.0"',
        '  version "9.9.9"',
      ].join("\n"),
    });
    const lock = readLockfileVersions(root);
    expect([...(lock.versions.get("pkg-a") ?? [])]).toEqual(["1.2.3"]);
    expect([...(lock.versions.get("@scope/pkg-b") ?? [])]).toEqual(["2.0.0"]);

    const checkRoot = tempDir("lock-check");
    expect(checkMacroPackageLockfile([{ packageName: "x", version: "1.0.0" }], checkRoot)).toEqual({
      mismatches: [],
    });
    writeFiles(checkRoot, {
      "package-lock.json": JSON.stringify({
        packages: {
          "node_modules/pkg": { version: "1.0.0" },
          "node_modules/pkg/node_modules/old": { version: "0.5.0" },
          "node_modules/other": { version: "2.0.0" },
        },
      }),
    });
    const checked = checkMacroPackageLockfile(
      [
        { packageName: "pkg", version: "1.0.0" },
        { packageName: "pkg", version: "1.0.0" },
        { packageName: "missing", version: "1.0.0" },
        { packageName: "old", version: "9.9.9" },
      ],
      checkRoot,
    );
    expect(checked.mismatches).toEqual([{ name: "old", installed: "9.9.9", locked: ["0.5.0"] }]);
  });

  it("reports empty lockfile directories", () => {
    const root = tempDir("lock-empty");
    expect(readLockfileVersions(root)).toEqual({ versions: new Map() });
  });
});

describe("macro package resolution", () => {
  function writeProject(
    root: string,
    packages: Record<string, Record<string, string>>,
    files: Record<string, string> = {},
  ) {
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "project", version: "1.0.0" }),
      ...files,
    });
    for (const [dir, packageFiles] of Object.entries(packages)) {
      writeFiles(root, packageFiles);
      void dir;
    }
  }

  function pkgFiles(
    path: string,
    pkg: ReturnType<typeof pkgManifest>,
    extraFiles: Record<string, string> = {},
  ): Record<string, string> {
    const files: Record<string, string> = {
      [`${path}/package.json`]: JSON.stringify(pkg),
      [`${path}/macro.mjs`]: macroModule,
      [`${path}/default.mjs`]: defaultMacroModule,
    };
    for (const [name, content] of Object.entries(extraFiles)) {
      files[`${path}/${name}`] = content;
    }
    return files;
  }

  it("resolves nested dependencies, diamonds and strategies", async () => {
    const root = tempDir("resolve-diamond");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "project", version: "1.0.0" }),
      ...pkgFiles("node_modules/pkg-c", pkgManifest("pkg-c", "2.0.0")),
      "node_modules/pkg-a/node_modules/pkg-c/package.json": JSON.stringify(
        pkgManifest("pkg-c", "1.0.0"),
      ),
      "node_modules/pkg-a/node_modules/pkg-c/macro.mjs": macroModule,
      ...pkgFiles(
        "node_modules/pkg-a",
        pkgManifest("pkg-a", "1.0.0", { dependencies: { macros: ["pkg-c@^1.0.0"] } }),
      ),
      ...pkgFiles(
        "node_modules/pkg-b",
        pkgManifest("pkg-b", "1.0.0", { dependencies: { macros: ["pkg-c@^1.0.0"] } }),
      ),
      "package-lock.json": JSON.stringify({
        packages: { "node_modules/pkg-a": { version: "0.9.0" } },
      }),
    });

    const fail = await resolveMacroPackages(["pkg-a", "pkg-b"], {
      projectRoot: root,
      coreVersion: "1.0.0",
      strategy: "fail",
    });
    expect(fail.strategy).toBe("fail");
    expect(fail.conflicts).toHaveLength(1);
    expect(fail.diagnostics.some((d) => d.code === "JS0802")).toBe(true);
    expect(fail.diagnostics.some((d) => d.code === "JS0800")).toBe(true);

    const highest = await resolveMacroPackages(["pkg-a", "pkg-b"], {
      projectRoot: root,
      coreVersion: "1.0.0",
      strategy: "highest",
      checkLockfile: false,
    });
    expect(highest.lockfile).toEqual({ mismatches: [] });
    const cSelected = highest.packages.find((pkg) => pkg.packageName === "pkg-c");
    expect(cSelected?.version).toBe("2.0.0");
    const a = highest.packages.find((pkg) => pkg.packageName === "pkg-a")!;
    expect(a.dependencies[0]).toMatchObject({ name: "pkg-c", version: "2.0.0", satisfied: true });
    expect(highest.dependencyVersions.get(a.key)?.get("pkg-c")).toBe("2.0.0");

    const isolate = await resolveMacroPackages(["pkg-a", "pkg-b"], {
      projectRoot: root,
      coreVersion: "1.0.0",
      strategy: "isolate",
    });
    const cVersions = isolate.packages
      .filter((pkg) => pkg.packageName === "pkg-c")
      .map((pkg) => pkg.version)
      .sort();
    expect(cVersions).toEqual(["1.0.0", "2.0.0"]);
    void writeProject;
  });

  it("reports cycles, invalid ranges, missing packages and blocked packages", async () => {
    const root = tempDir("resolve-errors");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "project", version: "1.0.0" }),
      ...pkgFiles(
        "node_modules/cyc-a",
        pkgManifest("cyc-a", "1.0.0", { dependencies: { macros: ["cyc-b"] } }),
      ),
      ...pkgFiles(
        "node_modules/cyc-b",
        pkgManifest("cyc-b", "1.0.0", { dependencies: { macros: ["cyc-a"] } }),
      ),
      ...pkgFiles(
        "node_modules/range-pkg",
        pkgManifest("range-pkg", "1.0.0", {
          dependencies: { macros: ["cyc-a@not-a-range", "missing-dep", "cyc-b@workspace:*"] },
        }),
      ),
      ...pkgFiles("node_modules/incompat", pkgManifest("incompat", "1.0.0", { compat: "<0.0.1" })),
      "node_modules/broken/package.json": JSON.stringify({ name: "broken", version: "1.0.0" }),
      "node_modules/bad-export/package.json": JSON.stringify({
        name: "bad-export",
        version: "1.0.0",
        jsmacro: { exports: { bad: { kind: "call", file: "./macro.mjs" } } },
      }),
      "node_modules/bad-export/macro.mjs": "export default {};",
    });
    const reported: Array<{ code: string }> = [];
    const resolution = await resolveMacroPackages(
      [" ", "range-pkg", "missing-root", "incompat", "broken", "bad-export"],
      {
        projectRoot: root,
        coreVersion: "1.0.0",
        strategy: "highest",
        diagnostics: { report: (d: { code: string }) => reported.push(d) } as never,
      },
    );
    const codes = resolution.diagnostics.map((d) => d.code);
    expect(codes).toContain("JS0803");
    expect(codes).toContain("JS0800");
    expect(resolution.diagnostics.some((d) => d.message.includes("循环依赖"))).toBe(true);
    expect(resolution.diagnostics.some((d) => d.message.includes("版本范围非法"))).toBe(true);
    expect(resolution.diagnostics.some((d) => d.message.includes("被 range-pkg@1.0.0 依赖"))).toBe(
      true,
    );
    expect(
      resolution.diagnostics.some((d) => d.message.includes('无法解析宏包 "missing-root"')),
    ).toBe(true);
    expect(resolution.diagnostics.some((d) => d.message.includes("加载宏包"))).toBe(true);
    expect(resolution.diagnostics.some((d) => d.message.includes("不是合法宏定义"))).toBe(true);
    expect(reported.length).toBeGreaterThan(0);
    expect(resolution.packages.some((pkg) => pkg.packageName === "incompat")).toBe(false);
  });

  it("supports explicit from paths, default strategy and checkLockfile toggles", async () => {
    const root = tempDir("resolve-from");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "project", version: "1.0.0" }),
      ...pkgFiles(
        "node_modules/only",
        pkgManifest("only", "1.0.0", { dependencies: { macros: ["dep@^1.0.0"] } }),
      ),
      ...pkgFiles("node_modules/dep", pkgManifest("dep", "1.0.0")),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\npackages:\n  /only@1.0.0:\n    resolution: {}\n",
    });
    const fromFile = join(root, "package.json");
    const viaFile = await resolveMacroPackages(["only"], { from: fromFile, coreVersion: "1.0.0" });
    expect(viaFile.packages.map((pkg) => pkg.packageName)).toEqual(["dep", "only"]);
    expect(viaFile.packages[1]!.dependencies[0]).toMatchObject({ name: "dep", version: "1.0.0" });

    const viaDirectory = await resolveMacroPackages(["only"], { from: root, coreVersion: "1.0.0" });
    expect(viaDirectory.packages).toHaveLength(2);

    const viaMissing = await resolveMacroPackages(["only"], {
      from: join(root, "missing"),
      coreVersion: "1.0.0",
    });
    expect(viaMissing.packages).toHaveLength(2);

    const viaProjectRoot = await resolveMacroPackages(["only"], {
      projectRoot: root,
      coreVersion: "1.0.0",
    });
    expect(viaProjectRoot.packages).toHaveLength(2);

    const defaultCwd = await resolveMacroPackages([]);
    expect(defaultCwd.packages).toEqual([]);
  });
});
