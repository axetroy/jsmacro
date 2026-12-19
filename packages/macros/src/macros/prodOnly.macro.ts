import { defineMacro } from "jsmacro";
import type { ASTNode } from "@jsmacro/core";

/** `prodOnly(fn)`: keep `fn()` only in production builds. */
export const prodOnly = defineMacro({
  id: "@jsmacro/macros/prodOnly",
  kind: "call",
  expand(ctx, input) {
    const fn = input.arguments[0] as ASTNode | undefined;
    if (!fn || fn.type !== "ArrowFunctionExpression" || (fn.params as ASTNode[]).length !== 0) {
      return ctx.diagnostics.error("JSM/001", "prodOnly() 的参数必须是无参箭头函数", {
        span: input.span,
      });
    }
    return ctx.config.mode === "production"
      ? ctx.ast.call(fn as never, [])
      : ctx.ast.identifier("undefined");
  },
});

export default prodOnly;
