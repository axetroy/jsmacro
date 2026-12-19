import { defineMacro } from "jsmacro";

/** `html` tagged template: compile-time check, emit a standard template literal. */
export const html = defineMacro({
  id: "@jsmacro/macros/html",
  kind: "tagged",
  expand(ctx, input) {
    const staticText = input.quasis.map((quasi) => quasi.raw).join("\u0000");
    const opens = (staticText.match(/</g) ?? []).length;
    const closes = (staticText.match(/>/g) ?? []).length;
    if (opens !== closes) {
      return ctx.diagnostics.error("JSM/002", "HTML 模板中的尖括号不平衡", {
        span: input.span,
        hint: "检查 <tag> 与 </tag> 是否配对",
      });
    }
    return ctx.ast.templateLiteral(
      input.quasis.map((quasi) => quasi.raw),
      input.expressions as never,
    );
  },
});

export default html;
