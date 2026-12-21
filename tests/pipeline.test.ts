import { describe, expect, it } from "vitest";
import { compile, defineMacro } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

async function build(text: string, config: Parameters<typeof compile>[0]["config"], tmp: string) {
  return compile({
    projectRoot: tmp,
    config,
    parser,
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
  });
}

describe("compiler pipeline", () => {
  it("expands a call macro, eliminates its import and emits standard JS", async () => {
    const optimize = defineMacro({
      id: "test/optimize",
      kind: "call" as const,
      expand(ctx, input) {
        const result = ctx.evaluate(input.arguments[0] as never);
        return ctx.ast.literal(result.kind === "value" ? (result.value as number) : 0);
      },
    });

    const result = await build(
      `import { optimize } from "jsmacro";\nconst total = optimize(10 * 20 + 30);\n`,
      { macros: { optimize }, cache: { enabled: false }, sourcemap: true },
      process.cwd(),
    );

    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("const total = 230");
    expect(result.files[0]!.code).not.toContain("jsmacro");
    expect(result.files[0]!.sourceMap).toBeTruthy();
  });

  it("does not treat a same-named runtime function as a macro", async () => {
    const optimize = defineMacro({
      id: "test/optimize-shadow",
      kind: "call" as const,
      expand() {
        return { ast: undefined };
      },
    });
    const result = await build(
      `import { something } from "other";\nfunction optimize(x) { return x; }\nconst y = optimize(1);\n`,
      { macros: { optimize }, cache: { enabled: false } },
      process.cwd(),
    );
    expect(result.files[0]!.code).toContain("function optimize(x)");
  });

  it("detects recursive macro expansion via JS0100", async () => {
    const recur = defineMacro({
      id: "test/recur",
      kind: "call" as const,
      expand(ctx) {
        return ctx.ast.call(ctx.ast.identifier("recur"), []);
      },
    });
    const result = await build(
      `import { recur } from "jsmacro";\nconst x = recur();\n`,
      { macros: { recur }, cache: { enabled: false } },
      process.cwd(),
    );
    expect(result.diagnostics.some((d) => d.code === "JS0100")).toBe(true);
  });

  it("reports JS0102 when a macro throws", async () => {
    const boom = defineMacro({
      id: "test/boom",
      kind: "call" as const,
      expand() {
        throw new Error("boom");
      },
    });
    const result = await build(
      `import { boom } from "jsmacro";\nconst x = boom();\n`,
      { macros: { boom }, cache: { enabled: false } },
      process.cwd(),
    );
    expect(result.diagnostics.some((d) => d.code === "JS0102")).toBe(true);
    expect(result.files[0]!.failed).toBe(true);
  });

  it("reports only the macro diagnostic when a macro calls ctx.diagnostics.error()", async () => {
    const invalid = defineMacro({
      id: "test/invalid",
      kind: "call" as const,
      expand(ctx, input) {
        return ctx.diagnostics.error("TEST/001", "invalid input", { span: input.span });
      },
    });
    const result = await build(
      `import { invalid } from "jsmacro";\nconst x = invalid();\n`,
      { macros: { invalid }, cache: { enabled: false } },
      process.cwd(),
    );
    expect(result.diagnostics.map((d) => d.code)).toEqual(["TEST/001"]);
    expect(result.files[0]!.failed).toBe(true);
    expect(result.files[0]!.code).toBeUndefined();
  });
});
