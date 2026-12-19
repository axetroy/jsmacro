import { defineMacro } from "jsmacro";

/** Fold a pure literal expression at compile time. */
export const optimize = defineMacro({
  id: "example-basic/optimize",
  kind: "call",
  async expand(ctx, input) {
    const result = ctx.evaluate(input.arguments[0]);
    if (result.kind !== "value") {
      ctx.diagnostics.warn("APP/001", "参数不是纯字面量，保持原样", {
        span: input.span,
        hint: "optimize() 只处理可静态求值的表达式",
      });
      return input.arguments[0];
    }
    return ctx.ast.literal(result.value);
  },
});
