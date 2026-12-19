import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkMacroPackageLockfile,
  compile,
  detectDiamondDependency,
  parseMacroDependency,
  readLockfileVersions,
  resolveMacroPackages,
} from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function writeText(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function writeJson(path: string, data: unknown): void {
  writeText(path, JSON.stringify(data, null, 2));
}

interface FixtureMacro {
  exportName: string;
  id?: string;
  kind?: string;
  value?: string;
  expand?: string;
}

interface FixturePackage {
  name: string;
  version: string;
  macros?: FixtureMacro[];
  compat?: string;
  dependencies?: string[];
  /** Base directory whose `node_modules` receives this package (defaults to project root). */
  baseDir?: string;
}

function createProject(options: { withPackageJson?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "jsmacro-pkg-"));
  if (options.withPackageJson !== false) {
    writeJson(join(root, "package.json"), {
      name: "fixture-project",
      version: "1.0.0",
      private: true,
    });
  }
  return root;
}

function addPackage(root: string, pkg: FixturePackage): string {
  const packageDir = join(pkg.baseDir ?? root, "node_modules", ...pkg.name.split("/"));
  writeText(join(packageDir, "index.cjs"), "module.exports = {};\n");
  const exportsMap: Record<string, { kind: string; file: string }> = {};
  for (const macro of pkg.macros ?? []) {
    const file = `./macros/${macro.exportName}.macro.cjs`;
    const expand =
      macro.expand ??
      `(ctx) => ctx.ast.literal(${JSON.stringify(macro.value ?? macro.exportName)})`;
    writeText(
      join(packageDir, file),
      `exports[${JSON.stringify(macro.exportName)}] = {\n  id: ${JSON.stringify(
        macro.id ?? `${pkg.name}/${macro.exportName}`,
      )},\n  kind: ${JSON.stringify(macro.kind ?? "call")},\n  expand: ${expand}\n};\n`,
    );
    exportsMap[macro.exportName] = { kind: macro.kind ?? "call", file };
  }
  writeJson(join(packageDir, "package.json"), {
    name: pkg.name,
    version: pkg.version,
    main: "./index.cjs",
    jsmacro: {
      entry: "./index.cjs",
      compat: pkg.compat ?? ">=1.0.0 <2.0.0",
      exports: exportsMap,
      ...(pkg.dependencies ? { dependencies: { macros: pkg.dependencies } } : {}),
    },
  });
  return packageDir;
}

function addDiamondFixture(
  root: string,
  cOptions: {
    c1?: FixtureMacro[];
    c2?: FixtureMacro[];
    aExpand: string;
    bExpand: string;
  },
): void {
  addPackage(root, {
    name: "@scope/c",
    version: "1.0.0",
    baseDir: join(root, "node_modules", "@scope", "a"),
    macros: cOptions.c1 ?? [{ exportName: "cver", id: "c/cver", value: "c1" }],
  });
  addPackage(root, {
    name: "@scope/c",
    version: "2.0.0",
    baseDir: join(root, "node_modules", "@scope", "b"),
    macros: cOptions.c2 ?? [{ exportName: "cver", id: "c/cver", value: "c2" }],
  });
  addPackage(root, {
    name: "@scope/a",
    version: "1.0.0",
    dependencies: ["@scope/c@^1.0.0"],
    macros: [{ exportName: "aMacro", id: "a/aMacro", expand: cOptions.aExpand }],
  });
  addPackage(root, {
    name: "@scope/b",
    version: "1.0.0",
    dependencies: ["@scope/c@^2.0.0"],
    macros: [{ exportName: "bMacro", id: "b/bMacro", expand: cOptions.bExpand }],
  });
}

function buildWithPackages(
  root: string,
  text: string,
  options: {
    macroPackages: string[];
    packageDependencyStrategy?: "fail" | "highest" | "isolate";
    coreVersion?: string;
  },
) {
  return compile({
    projectRoot: root,
    parser,
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
    config: {
      cache: { enabled: false },
      sourcemap: false,
      packageDependencyStrategy: options.packageDependencyStrategy ?? "fail",
    },
    macroPackages: options.macroPackages,
    ...(options.coreVersion ? { coreVersion: options.coreVersion } : {}),
  });
}

describe("macro package dependency resolution", () => {
  it("parses scoped and unscoped dependency specifiers", () => {
    expect(parseMacroDependency("@scope/base@^1.0.0")).toEqual({
      name: "@scope/base",
      range: "^1.0.0",
    });
    expect(parseMacroDependency("@scope/base")).toEqual({ name: "@scope/base", range: "*" });
    expect(parseMacroDependency("tools@~2.1.0")).toEqual({ name: "tools", range: "~2.1.0" });
    expect(parseMacroDependency("tools")).toEqual({ name: "tools", range: "*" });
  });

  it("loads packages topologically and registers their macros for compilation", async () => {
    const root = createProject();
    addPackage(root, {
      name: "@scope/base",
      version: "1.0.0",
      macros: [{ exportName: "base", value: "base" }],
    });
    addPackage(root, {
      name: "@scope/ui",
      version: "1.0.0",
      dependencies: ["@scope/base@^1.0.0"],
      macros: [{ exportName: "badge", value: "ui" }],
    });

    const resolution = await resolveMacroPackages(["@scope/ui"], { projectRoot: root });
    expect(resolution.diagnostics).toEqual([]);
    expect(resolution.packages.map((pkg) => pkg.packageName)).toEqual(["@scope/base", "@scope/ui"]);
    expect(resolution.dependencyVersions.get("@scope/ui@1.0.0")?.get("@scope/base")).toBe("1.0.0");

    const result = await buildWithPackages(
      root,
      `import { badge, base } from "jsmacro";\nconst a = badge();\nconst b = base();`,
      { macroPackages: ["@scope/ui"] },
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain('"ui"');
    expect(result.files[0]!.code).toContain('"base"');
  });

  it("reports JS0800 for incompatible compat ranges and prerelease rules", async () => {
    const root = createProject();
    addPackage(root, {
      name: "@scope/old",
      version: "1.0.0",
      compat: ">=2.0.0 <3.0.0",
      macros: [{ exportName: "old", value: "old" }],
    });
    const incompatible = await resolveMacroPackages(["@scope/old"], {
      projectRoot: root,
      coreVersion: "1.0.0",
    });
    expect(incompatible.diagnostics.some((d) => d.code === "JS0800")).toBe(true);
    expect(incompatible.packages).toEqual([]);

    const compileResult = await buildWithPackages(root, `const x = 1;`, {
      macroPackages: ["@scope/old"],
    });
    expect(compileResult.diagnostics.some((d) => d.code === "JS0800")).toBe(true);
    expect(compileResult.files[0]!.failed).toBe(true);

    addPackage(root, {
      name: "@scope/pre",
      version: "1.0.0-beta.1",
      compat: ">=1.0.0 <2.0.0",
      macros: [{ exportName: "pre", value: "pre" }],
    });
    const prerelease = await resolveMacroPackages(["@scope/pre"], {
      projectRoot: root,
      coreVersion: "1.0.0-beta.1",
    });
    expect(prerelease.diagnostics.some((d) => d.code === "JS0800")).toBe(true);

    addPackage(root, {
      name: "@scope/pre2",
      version: "1.0.0-beta.1",
      compat: ">=1.0.0-beta.1 <2.0.0",
      macros: [{ exportName: "pre2", value: "pre2" }],
    });
    const prereleaseAllowed = await resolveMacroPackages(["@scope/pre2"], {
      projectRoot: root,
      coreVersion: "1.0.0-beta.1",
    });
    expect(prereleaseAllowed.diagnostics).toEqual([]);
    expect(prereleaseAllowed.packages.map((pkg) => pkg.packageName)).toEqual(["@scope/pre2"]);
  });

  it("detects diamonds from installed versions and fails by default with JS0802", async () => {
    const root = createProject();
    addDiamondFixture(root, {
      aExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
      bExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
    });

    const resolution = await resolveMacroPackages(["@scope/a", "@scope/b"], {
      projectRoot: root,
      strategy: "fail",
    });
    expect(resolution.diagnostics.some((d) => d.code === "JS0802")).toBe(true);
    const diagnostic = resolution.diagnostics.find((d) => d.code === "JS0802")!;
    expect(diagnostic.message).toContain("钻石依赖冲突：宏包 @scope/c");
    expect(diagnostic.message).toContain("版本 1.0.0 被 @scope/a@1.0.0 依赖");
    expect(diagnostic.message).toContain("版本 2.0.0 被 @scope/b@1.0.0 依赖");
    expect(diagnostic.hint).toContain("packageDependencyStrategy");
    expect(resolution.conflicts).toHaveLength(1);
    expect(resolution.conflicts[0]!.name).toBe("@scope/c");
    expect(resolution.conflicts[0]!.versions).toEqual(["1.0.0", "2.0.0"]);
    expect(resolution.packages.some((pkg) => pkg.packageName === "@scope/c")).toBe(false);

    const result = await buildWithPackages(
      root,
      `import { aMacro } from "jsmacro";\nconst x = aMacro();`,
      { macroPackages: ["@scope/a", "@scope/b"], packageDependencyStrategy: "fail" },
    );
    expect(result.diagnostics.some((d) => d.code === "JS0802")).toBe(true);
    expect(result.files[0]!.failed).toBe(true);
    expect(result.files[0]!.code).toBeUndefined();
  });

  it("selects the highest version and uses it for cross-package invoke", async () => {
    const root = createProject();
    addDiamondFixture(root, {
      aExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
      bExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
    });

    const resolution = await resolveMacroPackages(["@scope/a", "@scope/b"], {
      projectRoot: root,
      strategy: "highest",
    });
    expect(resolution.diagnostics.filter((d) => d.code === "JS0802")).toEqual([]);
    expect(resolution.conflicts).toHaveLength(1);
    const cPackages = resolution.packages.filter((pkg) => pkg.packageName === "@scope/c");
    expect(cPackages.map((pkg) => pkg.version)).toEqual(["2.0.0"]);
    expect(resolution.dependencyVersions.get("@scope/a@1.0.0")?.get("@scope/c")).toBe("2.0.0");
    expect(resolution.dependencyVersions.get("@scope/b@1.0.0")?.get("@scope/c")).toBe("2.0.0");

    const result = await buildWithPackages(
      root,
      `import { aMacro } from "jsmacro";\nconst x = aMacro();`,
      { macroPackages: ["@scope/a", "@scope/b"], packageDependencyStrategy: "highest" },
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain('"c2"');
  });

  it("isolates versions per package and resolves ctx.invoke through declared dependencies", async () => {
    const root = createProject();
    addDiamondFixture(root, {
      c1: [{ exportName: "one", id: "c/one", value: "c1" }],
      c2: [{ exportName: "two", id: "c/two", value: "c2" }],
      aExpand: 'async (ctx, input) => await ctx.invoke("c/one", input)',
      bExpand: 'async (ctx, input) => await ctx.invoke("c/two", input)',
    });

    const resolution = await resolveMacroPackages(["@scope/a", "@scope/b"], {
      projectRoot: root,
      strategy: "isolate",
    });
    expect(
      resolution.diagnostics.filter((d) => d.code === "JS0802" || d.code === "JS0800"),
    ).toEqual([]);
    const cPackages = resolution.packages.filter((pkg) => pkg.packageName === "@scope/c");
    expect(cPackages.map((pkg) => pkg.key).sort()).toEqual(["@scope/c@1.0.0", "@scope/c@2.0.0"]);
    expect(resolution.dependencyVersions.get("@scope/a@1.0.0")?.get("@scope/c")).toBe("1.0.0");
    expect(resolution.dependencyVersions.get("@scope/b@1.0.0")?.get("@scope/c")).toBe("2.0.0");

    const result = await buildWithPackages(
      root,
      `import { aMacro, bMacro } from "jsmacro";\nconst a = aMacro();\nconst b = bMacro();`,
      { macroPackages: ["@scope/a", "@scope/b"], packageDependencyStrategy: "isolate" },
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain('"c1"');
    expect(result.files[0]!.code).toContain('"c2"');
  });

  it("reports JS0010 when isolated versions export the same macro name", async () => {
    const root = createProject();
    addDiamondFixture(root, {
      aExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
      bExpand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
    });
    const result = await buildWithPackages(
      root,
      `import { aMacro } from "jsmacro";\nconst a = aMacro();`,
      { macroPackages: ["@scope/a", "@scope/b"], packageDependencyStrategy: "isolate" },
    );
    expect(result.diagnostics.some((d) => d.code === "JS0010")).toBe(true);
  });

  it("rejects cross-package invoke without a declared dependency (JS0900)", async () => {
    const root = createProject();
    addPackage(root, {
      name: "@scope/c",
      version: "1.0.0",
      macros: [{ exportName: "cver", id: "c/cver", value: "c" }],
    });
    addPackage(root, {
      name: "@scope/rogue",
      version: "1.0.0",
      macros: [
        {
          exportName: "rogue",
          id: "rogue/rogue",
          expand: 'async (ctx, input) => await ctx.invoke("c/cver", input)',
        },
      ],
    });
    const result = await buildWithPackages(
      root,
      `import { rogue } from "jsmacro";\nconst x = rogue();`,
      { macroPackages: ["@scope/rogue", "@scope/c"] },
    );
    expect(result.diagnostics.some((d) => d.code === "JS0900")).toBe(true);
    expect(result.diagnostics.find((d) => d.code === "JS0900")!.message).toContain(
      "未声明依赖的宏包",
    );
  });

  it("reports JS0803 for macro package dependency cycles", async () => {
    const root = createProject();
    addPackage(root, {
      name: "@scope/x",
      version: "1.0.0",
      dependencies: ["@scope/y@^1.0.0"],
      macros: [{ exportName: "x", value: "x" }],
    });
    addPackage(root, {
      name: "@scope/y",
      version: "1.0.0",
      dependencies: ["@scope/x@^1.0.0"],
      macros: [{ exportName: "y", value: "y" }],
    });
    const resolution = await resolveMacroPackages(["@scope/x"], { projectRoot: root });
    const cycle = resolution.diagnostics.find((d) => d.code === "JS0803");
    expect(cycle).toBeDefined();
    expect(cycle!.message).toContain("@scope/x → @scope/y → @scope/x");
  });

  it("reports JS0800 when installed versions differ from the lockfile", async () => {
    const root = createProject();
    addPackage(root, {
      name: "@scope/p",
      version: "1.0.0",
      macros: [{ exportName: "p", value: "p" }],
    });
    writeJson(join(root, "package-lock.json"), {
      lockfileVersion: 3,
      packages: {
        "node_modules/@scope/p": { version: "2.0.0" },
      },
    });
    const resolution = await resolveMacroPackages(["@scope/p"], { projectRoot: root });
    expect(resolution.diagnostics.some((d) => d.code === "JS0800")).toBe(true);
    expect(resolution.diagnostics.find((d) => d.code === "JS0800")!.message).toContain(
      "锁文件不一致",
    );
    expect(resolution.lockfile.mismatches).toHaveLength(1);
    expect(resolution.lockfile.mismatches[0]).toEqual({
      name: "@scope/p",
      installed: "1.0.0",
      locked: ["2.0.0"],
    });
    expect(
      checkMacroPackageLockfile([{ packageName: "@scope/p", version: "2.0.0" }], root).mismatches,
    ).toEqual([]);
  });

  it("reads package-lock, pnpm-lock and yarn.lock formats", () => {
    const pnpmRoot = createProject();
    writeText(
      join(pnpmRoot, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '@scope/a':\n        specifier: ^1.0.0\n        version: 1.0.0\npackages:\n  '/@scope/c@1.0.0':\n    resolution: {integrity: sha512-xxx}\n",
    );
    const pnpm = readLockfileVersions(pnpmRoot);
    expect(pnpm.versions.get("@scope/a")?.has("1.0.0")).toBe(true);
    expect(pnpm.versions.get("@scope/c")?.has("1.0.0")).toBe(true);

    const yarnRoot = createProject();
    writeText(
      join(yarnRoot, "yarn.lock"),
      '"@scope/b@^2.0.0":\n  version "2.1.0"\n  resolved "https://example.com/b.tgz"\n',
    );
    const yarn = readLockfileVersions(yarnRoot);
    expect(yarn.versions.get("@scope/b")?.has("2.1.0")).toBe(true);
  });

  it("exposes a standalone diamond detector over resolved edges", () => {
    const conflicts = detectDiamondDependency([
      {
        packageName: "@scope/a",
        version: "1.0.0",
        dependencies: [{ name: "@scope/c", version: "1.0.0" }],
      },
      {
        packageName: "@scope/b",
        version: "1.0.0",
        dependencies: [{ name: "@scope/c", version: "2.0.0" }],
      },
    ]);
    expect(conflicts).toEqual([
      {
        name: "@scope/c",
        versions: ["1.0.0", "2.0.0"],
        dependents: [
          { package: "@scope/a", version: "1.0.0", dependencyVersion: "1.0.0" },
          { package: "@scope/b", version: "1.0.0", dependencyVersion: "2.0.0" },
        ],
      },
    ]);
  });
});
