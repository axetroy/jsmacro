import { defineMacro } from "jsmacro";

/** `css` tagged template: compile-time check, emit a standard template literal. */
export const css = defineMacro({
  id: "@jsmacro/macros/css",
  kind: "tagged",
  expand(ctx, input) {
    const staticText = input.quasis.map((quasi) => quasi.raw).join("");
    const opens = (staticText.match(/\{/g) ?? []).length;
    const closes = (staticText.match(/\}/g) ?? []).length;
    if (opens !== closes) {
      return ctx.diagnostics.error("JSM/002", "CSS 模板中的花括号不平衡", {
        span: input.span,
        hint: "检查规则块 { ... } 是否配对",
      });
    }
    return ctx.ast.templateLiteral(
      input.quasis.map((quasi) => quasi.raw),
      input.expressions as never,
    );
  },
});

export default css;
