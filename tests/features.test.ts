import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, defineMacro } from "@jsmacro/core";
import type { JSMacroConfig } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();
const source = (text: string) => [{ path: "src/app.js", sourceId: "src/app.js", text }];

function build(text: string, config: JSMacroConfig, root = process.cwd()) {
  return compile({ projectRoot: root, config, parser, inputs: source(text) });
}

describe("diagnostics and validation", () => {
  it("reports JS0012 when a macro export is used as a runtime value", async () => {
    const twice = defineMacro({
      id: "test/twice",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    void twice;
    const macro = defineMacro({
      id: "test/runtime",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    const result = await build(`import { runtime } from "jsmacro";\nconst fn = runtime;\n`, {
      macros: { runtime: macro },
      cache: { enabled: false },
    });
    expect(result.diagnostics.some((d) => d.code === "JS0012")).toBe(true);
  });

  it("reports JS0013 for re-exporting jsmacro", async () => {
    const result = await build(`export { x } from "jsmacro";`, { cache: { enabled: false } });
    expect(result.diagnostics.some((d) => d.code === "JS0013")).toBe(true);
  });

  it("reports JS0300 when a call macro returns a statement", async () => {
    const macro = defineMacro({
      id: "test/bad-output",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.block([]),
    });
    const result = await build(`import { bad } from "jsmacro";\nconst x = bad();`, {
      macros: { bad: macro },
      cache: { enabled: false },
    });
    expect(result.diagnostics.some((d) => d.code === "JS0300")).toBe(true);
  });

  it("reports JS0500 when a side-effecting argument is duplicated", async () => {
    const macro = defineMacro({
      id: "test/duplicate",
      kind: "call" as const,
      expand: (ctx, input) =>
        ctx.ast.array([input.arguments[0] as never, input.arguments[0] as never]),
    });
    const result = await build(
      `import { duplicate } from "jsmacro";\nconst x = duplicate(side());`,
      { macros: { duplicate: macro }, cache: { enabled: false } },
    );
    expect(result.diagnostics.some((d) => d.code === "JS0500")).toBe(true);
  });
});

describe("macro composition and phases", () => {
  it("composes macros with ctx.invoke()", async () => {
    const inner = defineMacro({
      id: "test/inner",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(42),
    });
    const outer = defineMacro({
      id: "test/outer",
      kind: "call" as const,
      async expand(ctx, input) {
        const result = await ctx.invoke("test/inner", input);
        return result.ast as never;
      },
    });
    const result = await build(`import { outer } from "jsmacro";\nconst x = outer(1);`, {
      macros: { outer, inner },
      cache: { enabled: false },
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("42");
  });

  it("expands a declaration macro into statements", async () => {
    const generate = defineMacro({
      id: "test/generate",
      kind: "declaration" as const,
      expand: (ctx) => [ctx.ast.variable("const", "generated", ctx.ast.literal(7))],
    });
    const result = await build(`import { generate } from "jsmacro";\nconst schema = generate(1);`, {
      macros: { generate },
      cache: { enabled: false },
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("const generated = 7");
  });

  it("forbids writing shared state outside the collect phase with JS0103", async () => {
    const macro = defineMacro({
      id: "test/state-write",
      kind: "call" as const,
      expand(ctx) {
        ctx.state.set("x", 1);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(`import { stateWrite } from "jsmacro";\nconst x = stateWrite();`, {
      macros: { stateWrite: macro },
      cache: { enabled: false },
    });
    expect(result.diagnostics.some((d) => d.code === "JS0103")).toBe(true);
  });
});

describe("plugins and caching", () => {
  it("runs plugin onExpand hooks and keeps validation in place", async () => {
    const macro = defineMacro({
      id: "test/plugin-macro",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    let called = false;
    const replacement = {
      type: "Literal",
      value: 9,
      span: { sourceId: "src/app.js", start: 49, end: 49, line: 2, column: 10 },
      loc: { start: { line: 2, column: 10 }, end: { line: 2, column: 10 } },
      context: "expression",
      origin: { kind: "synthetic", macroId: "replace-output" },
    };
    const result = await build(`import { pluginMacro } from "jsmacro";\nconst x = pluginMacro();`, {
      macros: { pluginMacro: macro },
      cache: { enabled: false },
      plugins: [
        {
          name: "replace-output",
          hooks: {
            onExpand: () => {
              called = true;
              return { ast: replacement as never };
            },
          },
        },
      ],
    });
    expect(called).toBe(true);
    expect(result.files[0]!.code).toContain("9");
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  });

  it("reuses cached output and honours cache: false", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-cache-"));
    const macro = defineMacro({
      id: "test/cached",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(3),
    });
    const config: JSMacroConfig = { macros: { cached: macro }, cache: { dir: ".cache" } };
    const first = await build(
      `import { cached } from "jsmacro";\nconst x = cached();`,
      config,
      root,
    );
    const second = await build(
      `import { cached } from "jsmacro";\nconst x = cached();`,
      config,
      root,
    );
    expect(first.files[0]!.cacheHit).toBe(false);
    expect(second.files[0]!.cacheHit).toBe(true);
    const files = readdirSync(join(root, ".cache", "files"));
    expect(files.length).toBe(1);
    expect(readFileSync(join(root, ".cache", "files", files[0]!), "utf8")).toContain("const x = 3");

    const neverCache = defineMacro({
      id: "test/no-cache",
      kind: "call" as const,
      cache: false,
      expand: (ctx) => ctx.ast.literal(4),
    });
    const third = await build(
      `import { neverCache } from "jsmacro";\nconst x = neverCache();`,
      { macros: { neverCache }, cache: { dir: ".cache" } },
      root,
    );
    const fourth = await build(
      `import { neverCache } from "jsmacro";\nconst x = neverCache();`,
      { macros: { neverCache }, cache: { dir: ".cache" } },
      root,
    );
    expect(third.files[0]!.cacheHit).toBe(false);
    expect(fourth.files[0]!.cacheHit).toBe(false);
  });

  it("ignores malformed cache entries and recompiles with JS0701", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-corrupt-"));
    const folder = join(root, ".cache", "files");
    const macro = defineMacro({
      id: "test/corrupt",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    const config: JSMacroConfig = { macros: { corrupt: macro }, cache: { dir: ".cache" } };
    const sourceText = `import { corrupt } from "jsmacro";\nconst x = corrupt();`;
    await build(sourceText, config, root);
    for (const name of readdirSync(folder)) writeFileSync(join(folder, name), "{broken");
    const result = await build(sourceText, config, root);
    expect(result.diagnostics.some((d) => d.code === "JS0701")).toBe(true);
    expect(result.files[0]!.cacheHit).toBe(false);
  });
});

describe("cross-file metadata scoping", () => {
  it("lets an earlier input file see a transform-time meta write from the same or earlier file", async () => {
    const writer = defineMacro({
      id: "test/meta-writer",
      kind: "call" as const,
      expand(ctx) {
        ctx.meta.set("test/value", 42);
        return ctx.ast.literal(42);
      },
    });
    const reader = defineMacro({
      id: "test/meta-reader",
      kind: "call" as const,
      expand(ctx) {
        return ctx.ast.literal(ctx.meta.get<number>("test/value") ?? 0);
      },
    });
    const result = await compile({
      projectRoot: process.cwd(),
      parser,
      config: { macros: { writer, reader }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/a.js",
          sourceId: "src/a.js",
          text: `import { writer } from "jsmacro";\nconst a = writer();`,
        },
        {
          path: "src/b.js",
          sourceId: "src/b.js",
          text: `import { reader } from "jsmacro";\nconst b = reader();`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const a = result.files.find((file) => file.path === "src/a.js");
    const b = result.files.find((file) => file.path === "src/b.js");
    expect(a?.code).toContain("42");
    expect(b?.code).toContain("42");
  });

  it("does not let an earlier input file see a later file's transform-time meta write", async () => {
    const writer = defineMacro({
      id: "test/meta-writer",
      kind: "call" as const,
      expand(ctx) {
        ctx.meta.set("test/value", 7);
        return ctx.ast.literal(7);
      },
    });
    const reader = defineMacro({
      id: "test/meta-reader",
      kind: "call" as const,
      expand(ctx) {
        return ctx.ast.literal(ctx.meta.get<number>("test/value") ?? 0);
      },
    });
    const result = await compile({
      projectRoot: process.cwd(),
      parser,
      config: { macros: { writer, reader }, cache: { enabled: false } },
      inputs: [
        {
          path: "src/a.js",
          sourceId: "src/a.js",
          text: `import { reader } from "jsmacro";\nconst a = reader();`,
        },
        {
          path: "src/b.js",
          sourceId: "src/b.js",
          text: `import { writer } from "jsmacro";\nconst b = writer();`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const a = result.files.find((file) => file.path === "src/a.js");
    const b = result.files.find((file) => file.path === "src/b.js");
    expect(a?.code).toContain("0");
    expect(b?.code).toContain("7");
  });
});
