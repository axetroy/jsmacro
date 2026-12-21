import { defineMacro } from "jsmacro";

/** `json(value)`: serialize a compile-time literal to a JSON string literal. */
export const json = defineMacro({
  id: "@jsmacro/macros/json",
  kind: "call",
  expand(ctx, input) {
    const argument = input.arguments[0];
    if (!argument) {
      return ctx.diagnostics.error("JSM/001", "json() 需要一个参数", { span: input.span });
    }
    const result = ctx.evaluate(argument);
    if (result.kind !== "value") {
      return ctx.diagnostics.error(
        "JSM/001",
        "json() 的参数必须是 JSON 兼容的字面量（对象/数组/字符串/数字/布尔/null）",
        { span: input.span, hint: result.reason },
      );
    }
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(result.value);
    } catch {
      serialized = undefined;
    }
    if (serialized === undefined) {
      return ctx.diagnostics.error(
        "JSM/001",
        "json() 的参数必须是 JSON 兼容的字面量（对象/数组/字符串/数字/布尔/null）",
        { span: input.span },
      );
    }
    return ctx.ast.literal(serialized);
  },
});

export default json;
