import { defineMacro } from "jsmacro";
import type { ASTNode, Property } from "@jsmacro/core";

/** `match(subject, patterns)`: compile restricted pattern matching to branches. */
export const match = defineMacro({
  id: "@jsmacro/macros/match",
  kind: "call",
  expand(ctx, input) {
    const [subject, patterns] = input.arguments as ASTNode[];
    if (!subject || !patterns || patterns.type !== "ObjectExpression") {
      return ctx.diagnostics.error("JSM/001", "match() 需要 subject 与对象字面量形式的 patterns", {
        span: input.span,
        hint: "写成 match(x, { A: () => ..., default: () => ... })",
      });
    }

    const properties = (patterns.properties ?? []) as Property[];
    const cases = new Map<string, Property>();
    let fallback: Property | undefined;

    for (const prop of properties) {
      const keyNode = prop.key as ASTNode | undefined;
      if (
        prop.type !== "Property" ||
        !keyNode ||
        (keyNode.type !== "Identifier" && keyNode.type !== "Literal") ||
        (keyNode.type === "Literal" && typeof keyNode.value !== "string")
      ) {
        return ctx.diagnostics.error("JSM/001", "match 分支的模式键必须是字符串字面量或标识符名", {
          span: prop.span ?? input.span,
        });
      }
      const key = keyNode.type === "Identifier" ? String(keyNode.name) : String(keyNode.value);
      const valueNode = prop.value as ASTNode | undefined;
      if (
        !valueNode ||
        valueNode.type !== "ArrowFunctionExpression" ||
        ((valueNode.params ?? []) as ASTNode[]).length !== 0
      ) {
        return ctx.diagnostics.error("JSM/001", `match 分支 "${key}" 的值必须是无参箭头函数`, {
          span: prop.span ?? input.span,
        });
      }
      if (key === "default") {
        if (fallback) {
          ctx.diagnostics.warn("JSM/003", 'match 存在重复 "default" 分支，采用最后一个定义', {
            span: prop.span,
          });
        }
        fallback = prop;
        continue;
      }
      if (cases.has(key)) {
        ctx.diagnostics.warn("JSM/003", `match 存在重复模式键 "${key}"，采用最后一个定义`, {
          span: prop.span,
        });
      }
      cases.set(key, prop);
    }

    const tmp = ctx.uniqueIdentifier("subject");
    const branches = [...cases.entries()].map(([key, prop]) =>
      ctx.ast.if(
        ctx.ast.binary("===", tmp, ctx.ast.literal(key)),
        ctx.ast.block([ctx.ast.return(ctx.ast.call(prop.value as never, []))]),
      ),
    );
    const terminal = fallback
      ? ctx.ast.return(ctx.ast.call(fallback.value as never, []))
      : ctx.ast.throw(ctx.ast.call(ctx.ast.identifier("Error"), [ctx.ast.literal("no match")]));

    const body = ctx.ast.block([
      ctx.ast.variable("const", tmp.name, subject as never),
      ...branches,
      terminal,
    ]);
    return ctx.ast.call(ctx.ast.arrow([], body), []);
  },
});

export default match;
