import { defineMacro } from "jsmacro";
import { valueToAst } from "./utils.js";

/** `json(value)`: inline a compile-time literal value. */
export const json = defineMacro({
  id: "@jsmacro/macros/json",
  kind: "call",
  expand(ctx, input) {
    const argument = input.arguments[0];
    if (!argument) {
      return ctx.diagnostics.error("JSM/001", "json() 需要一个参数", { span: input.span });
    }
    const result = ctx.evaluate(argument as never);
    if (result.kind !== "value") {
      return ctx.diagnostics.error(
        "JSM/001",
        "json() 的参数必须是纯字面量（对象/数组/字符串/数字/布尔/null）",
        { span: input.span, hint: result.reason },
      );
    }
    return valueToAst(ctx, result.value!);
  },
});

export default json;
