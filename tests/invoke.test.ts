import { describe, expect, it } from "vitest";
import { compile, defineMacro } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function build(macros: Record<string, any>, text: string) {
  return compile({
    projectRoot: process.cwd(),
    parser,
    config: { macros, cache: { enabled: false } },
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
  });
}

describe("ctx.invoke boundary branches", () => {
  it("reports JS0900 when the target macro is missing", async () => {
    const outer = defineMacro({
      id: "test/outer",
      kind: "call" as const,
      expand: async (ctx: any, input: any) => {
        await ctx.invoke("test/missing", input);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      { outer },
      `import { outer } from "jsmacro";
const x = outer();`,
    );
    expect(result.diagnostics.some((d: any) => d.code === "JS0900")).toBe(true);
  });

  it("reports JS0900 on kind mismatch", async () => {
    const inner = defineMacro({
      id: "test/inner",
      kind: "tagged" as const,
      expand: (ctx: any) => ctx.ast.literal(2),
    });
    const outer = defineMacro({
      id: "test/outer",
      kind: "call" as const,
      expand: async (ctx: any, input: any) => {
        await ctx.invoke("test/inner", input);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      { outer, inner },
      `import { outer } from "jsmacro";
const x = outer();`,
    );
    expect(result.diagnostics.some((d: any) => d.code === "JS0900")).toBe(true);
  });

  it("reports JS0100 on recursive ctx.invoke", async () => {
    const self = defineMacro({
      id: "test/self",
      kind: "call" as const,
      expand: async (ctx: any, input: any) => {
        await ctx.invoke("test/self", input);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      { self },
      `import { self } from "jsmacro";
const x = self();`,
    );
    expect(result.diagnostics.some((d: any) => d.code === "JS0100")).toBe(true);
  });

  it("forbids artifacts by default", async () => {
    const inner = defineMacro({
      id: "test/inner",
      kind: "call" as const,
      expand: (ctx: any) => ({
        ast: ctx.ast.literal(2),
        artifacts: [
          { path: "a.txt", content: "x", origin: { kind: "synthetic", macroId: "test/inner" } },
        ],
      }),
    });
    const outer = defineMacro({
      id: "test/outer",
      kind: "call" as const,
      expand: async (ctx: any, input: any) => {
        await ctx.invoke("test/inner", input);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      { outer, inner },
      `import { outer } from "jsmacro";
const x = outer();`,
    );
    expect(result.diagnostics.some((d: any) => d.code === "JS0900")).toBe(true);
  });

  it("exercises context resolveMacro and optimize", async () => {
    const macro = defineMacro({
      id: "test/ctx",
      kind: "call" as const,
      expand(ctx: any) {
        void ctx.resolveMacro("missing");
        void ctx.evaluate(ctx.ast.literal(1));
        void ctx.node("Foo", { context: "statement" });
        void ctx.node("Bar", {});
        return ctx.optimize(ctx.ast.literal(1));
      },
    });
    const result = await build(
      { macro },
      `import { macro } from "jsmacro";
const x = macro();`,
    );
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("allows artifacts with allowArtifacts", async () => {
    const inner = defineMacro({
      id: "test/inner",
      kind: "call" as const,
      expand: (ctx: any) => ({
        ast: ctx.ast.literal(2),
        artifacts: [
          { path: "a.txt", content: "x", origin: { kind: "synthetic", macroId: "test/inner" } },
        ],
      }),
    });
    const outer = defineMacro({
      id: "test/outer",
      kind: "call" as const,
      expand: async (ctx: any, input: any) => {
        await ctx.invoke("test/inner", input, { allowArtifacts: true });
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      { outer, inner },
      `import { outer } from "jsmacro";
const x = outer();`,
    );
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });
});
