import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, defineMacro, type CompilerPlugin, type JSMacroConfig } from "@jsmacro/core";
import { glob, match, registry, routes } from "@jsmacro/macros";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function makeRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `jsmacro-${prefix}-`));
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
}

describe("partial compilation and file isolation", () => {
  it("isolates parse errors, failed files and drops artifacts from failed files", async () => {
    const root = makeRoot("partial");
    const one = defineMacro({
      id: "test/one",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    const artifactize = defineMacro({
      id: "test/artifactize",
      kind: "call" as const,
      expand: (ctx) => ({
        ast: ctx.ast.literal(1),
        artifacts: [
          {
            path: "artifact.txt",
            content: "from failing file",
            origin: { kind: "synthetic" as const, macroId: "test/artifactize" },
          },
        ],
      }),
    });
    const boom = defineMacro({
      id: "test/boom",
      kind: "call" as const,
      expand() {
        throw new Error("boom");
      },
    });
    const completed: Array<{ path: string; failed: boolean }> = [];
    const result = await compile({
      projectRoot: root,
      parser,
      config: {
        macros: { one, artifactize, boom },
        cache: { enabled: false },
      },
      inputs: [
        {
          path: "src/good.js",
          sourceId: "src/good.js",
          text: `import { one } from "jsmacro";\nconst value = one();`,
        },
        { path: "src/syntax.js", sourceId: "src/syntax.js", text: `const = ;` },
        {
          path: "src/fail.js",
          sourceId: "src/fail.js",
          text: `import { artifactize, boom } from "jsmacro";\nconst a = artifactize();\nconst b = boom();`,
        },
      ],
      onFileComplete: (summary) => completed.push({ path: summary.path, failed: summary.failed }),
    });
    const byPath = new Map(result.files.map((file) => [file.path, file]));
    expect(byPath.get("src/good.js")?.failed).toBe(false);
    expect(byPath.get("src/good.js")?.code).toContain("const value = 1");
    expect(byPath.get("src/syntax.js")?.failed).toBe(true);
    expect(byPath.get("src/syntax.js")?.code).toBeUndefined();
    expect(byPath.get("src/fail.js")?.failed).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "JS0017")).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "JS0102")).toBe(true);
    expect(result.artifacts).toEqual([]);
    expect(completed.map((item) => item.path).sort()).toEqual([
      "src/fail.js",
      "src/good.js",
      "src/syntax.js",
    ]);
  });

  it("supports fallback when expand throws", async () => {
    const root = makeRoot("fallback");
    const macro = defineMacro({
      id: "test/fallback",
      kind: "call" as const,
      expand() {
        throw new Error("boom");
      },
      fallback: (ctx) => ctx.ast.literal(7),
    });
    const result = await compile({
      projectRoot: root,
      parser,
      config: { macros: { fallback: macro }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { fallback } from "jsmacro";\nconst value = fallback();`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]?.code).toContain("const value = 7");
  });
});

describe("generated macro imports", () => {
  it("resolves and eliminates jsmacro imports emitted by a declaration macro", async () => {
    const root = makeRoot("generated");
    const add = defineMacro({
      id: "test/add",
      kind: "call" as const,
      expand: (ctx, input) =>
        ctx.ast.binary("+", input.arguments[0] as never, input.arguments[1] as never),
    });
    const generate = defineMacro({
      id: "test/generate",
      kind: "declaration" as const,
      expand(ctx) {
        const local = ctx.ast.identifier("plus");
        const imported = ctx.ast.identifier("add");
        const specifier = ctx.node("ImportSpecifier", {
          imported,
          local,
          context: "statement",
        });
        const declaration = ctx.node("ImportDeclaration", {
          specifiers: [specifier],
          source: ctx.ast.literal("jsmacro"),
          context: "statement",
        });
        const total = ctx.ast.variable(
          "const",
          "total",
          ctx.ast.call(local, [ctx.ast.literal(1), ctx.ast.literal(2)]),
        );
        return [declaration, total];
      },
    });
    const result = await compile({
      projectRoot: root,
      parser,
      config: { macros: { add, generate }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { generate } from "jsmacro";\nconst schema = generate();`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]?.code).toContain("const total = 3");
    expect(result.files[0]?.code).not.toContain("jsmacro");
  });
});

describe("manifest dependencies, lockfile and plugin hashing", () => {
  it("merges manifest dependencies.files and dependencies.env into cache keys", async () => {
    const root = makeRoot("manifest-deps");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "fixture", version: "1.0.0", type: "module" }),
      "node_modules/pkg-macros/package.json": JSON.stringify({
        name: "pkg-macros",
        version: "1.0.0",
        type: "module",
        jsmacro: {
          exports: { read: { kind: "call", file: "./read.macro.js" } },
          compat: ">=1.0.0 <2.0.0",
          dependencies: { files: ["./templates/**/*.txt"], env: ["JSM_MANIFEST_ENV"] },
        },
      }),
      "node_modules/pkg-macros/read.macro.js": `export const read = {
        kind: "call",
        expand(ctx) {
          const text = ctx.source.readFile("node_modules/pkg-macros/templates/a.txt") ?? "missing";
          return ctx.ast.literal(text + ":" + (process.env.JSM_MANIFEST_ENV ?? ""));
        },
      };`,
      "node_modules/pkg-macros/templates/a.txt": "first",
      "src/app.js": `import { read } from "jsmacro";\nconst value = read();`,
    });
    const previous = process.env.JSM_MANIFEST_ENV;
    process.env.JSM_MANIFEST_ENV = "one";
    try {
      const source = [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { read } from "jsmacro";\nconst value = read();`,
        },
      ];
      const config: JSMacroConfig = { macros: {}, cache: { enabled: true } };
      const first = await compile({
        projectRoot: root,
        parser,
        config,
        inputs: source,
        macroPackages: ["pkg-macros"],
      });
      expect(first.diagnostics.filter((d) => d.level === "error")).toEqual([]);
      expect(first.files[0]?.code).toContain("first:one");

      writeFiles(root, { "node_modules/pkg-macros/templates/a.txt": "second" });
      process.env.JSM_MANIFEST_ENV = "two";
      const second = await compile({
        projectRoot: root,
        parser,
        config,
        inputs: source,
        macroPackages: ["pkg-macros"],
      });
      expect(second.files[0]?.cacheHit).toBe(false);
      expect(second.files[0]?.code).toContain("second:two");
    } finally {
      if (previous === undefined) delete process.env.JSM_MANIFEST_ENV;
      else process.env.JSM_MANIFEST_ENV = previous;
    }
  });

  it("invalidates the file cache when the lockfile or plugin implementation changes", async () => {
    const root = makeRoot("hash");
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "fixture", version: "1.0.0" }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    });
    const source = [{ path: "src/app.js", sourceId: "src/app.js", text: `const value = 1;` }];
    const config: JSMacroConfig = { macros: {}, cache: { enabled: true } };
    const first = await compile({ projectRoot: root, parser, config, inputs: source });
    expect(first.files[0]?.cacheHit).toBe(false);
    const second = await compile({ projectRoot: root, parser, config, inputs: source });
    expect(second.files[0]?.cacheHit).toBe(true);

    writeFiles(root, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n# changed\n" });
    const third = await compile({ projectRoot: root, parser, config, inputs: source });
    expect(third.files[0]?.cacheHit).toBe(false);

    const pluginA: CompilerPlugin = {
      name: "test-plugin",
      version: "1.0.0",
      hooks: { onEmit: () => [] },
    };
    const pluginB: CompilerPlugin = {
      name: "test-plugin",
      version: "1.0.0",
      hooks: {
        onEmit: () => {
          return [];
        },
      },
    };
    const withA = await compile({
      projectRoot: root,
      parser,
      config: { ...config, plugins: [pluginA] },
      inputs: source,
    });
    expect(withA.files[0]?.cacheHit).toBe(false);
    const withB = await compile({
      projectRoot: root,
      parser,
      config: { ...config, plugins: [pluginB] },
      inputs: source,
    });
    expect(withB.files[0]?.cacheHit).toBe(false);
  });
});

describe("built-in metadata macros", () => {
  it("scans real project files for routes/glob/registry and validates match branches", async () => {
    const root = makeRoot("builtins");
    writeFiles(root, {
      "src/pages/index.jsx": "export default function Home() { return null; }",
      "src/pages/about.jsx": "export default function About() { return null; }",
      "src/modules/auth.js": "export default {};",
      "src/app.js": `import { routes, glob, registry } from "jsmacro";
const table = routes("src/pages/**/*.jsx");
const files = glob("src/modules/**/*.js");
const modules = registry({ pattern: "src/modules/**/*.js" });`,
    });
    const result = await compile({
      projectRoot: root,
      parser,
      config: { macros: { routes, glob, registry }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { routes, glob, registry } from "jsmacro";
const table = routes("src/pages/**/*.jsx");
const files = glob("src/modules/**/*.js");
const modules = registry({ pattern: "src/modules/**/*.js" });`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const code = result.files[0]?.code ?? "";
    expect(code).toContain('"/about": "./src/pages/about.jsx"');
    expect(code).toContain('"src/modules/auth.js"');
    expect(code).toContain('import("./modules/auth.js")');

    const invalidMatch = await compile({
      projectRoot: root,
      parser,
      config: { macros: { match }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/match.js",
          sourceId: "src/match.js",
          text: `import { match } from "jsmacro";\nconst x = match(v, { A: (value) => value });`,
        },
      ],
    });
    expect(invalidMatch.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
  });
});
