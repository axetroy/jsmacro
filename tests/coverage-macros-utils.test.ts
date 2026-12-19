import { describe, expect, it } from "vitest";
import { createASTFactory } from "../packages/core/src/ast/factory.js";
import {
  fileToModuleName,
  fileToRoute,
  globToRegExp,
  property,
  stringArgument,
  valueToAst,
} from "../packages/macros/src/macros/utils.js";

const span = { sourceId: "a.js", start: 0, end: 0, line: 1, column: 0 };

function fakeCtx() {
  const ast = createASTFactory({ macroId: "m", span });
  return {
    ast,
    node: (type: string, props: Record<string, unknown>) => ({ type, ...props }),
    diagnostics: {
      error: (code: string) => {
        throw new Error(code);
      },
    },
  } as never;
}

describe("macro utils", () => {
  it("converts globs to regular expressions", () => {
    expect(globToRegExp("src/**/*.js").test("src/a/b.js")).toBe(true);
    expect(globToRegExp("src/**/*.js").test("src/b.js")).toBe(true);
    expect(globToRegExp("src/**").test("src/a/b")).toBe(true);
    expect(globToRegExp("*.js").test("a.js")).toBe(true);
    expect(globToRegExp("*.js").test("a/b.js")).toBe(false);
    expect(globToRegExp("a?.js").test("ab.js")).toBe(true);
    expect(globToRegExp("a+b(c).js").test("a+b(c).js")).toBe(true);
  });

  it("builds property and value AST expressions", () => {
    const ctx = fakeCtx();
    expect((property(ctx, "valid", ctx.ast.literal(1)) as any).key.type).toBe("Identifier");
    expect((property(ctx, "not-valid", ctx.ast.literal(1)) as any).key.type).toBe("Literal");
    const ast = valueToAst(ctx, { "a-b": [1, { c: true }], plain: null });
    expect(ast).toMatchObject({ type: "ObjectExpression" });
    expect(valueToAst(ctx, "text")).toMatchObject({ type: "Literal", value: "text" });
  });

  it("validates string arguments and converts paths", () => {
    const ctx = fakeCtx();
    expect(stringArgument(ctx, { type: "Literal", value: "ok" } as never, "arg")).toBe("ok");
    expect(() => stringArgument(ctx, undefined, "arg")).toThrow("JSM/001");
    expect(() => stringArgument(ctx, { type: "Literal", value: 1 } as never, "arg")).toThrow(
      "JSM/001",
    );
    expect(() => stringArgument(ctx, { type: "Identifier", name: "x" } as never, "arg")).toThrow(
      "JSM/001",
    );
    expect(fileToRoute("src/pages/index.tsx")).toBe("/src/pages");
    expect(fileToRoute("src/pages/about.jsx")).toBe("/src/pages/about");
    expect(fileToRoute("index.js")).toBe("/");
    expect(fileToModuleName("src/modules/auth.ts")).toBe("auth");
    expect(fileToModuleName("single")).toBe("single");
  });
});
