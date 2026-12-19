import { defineMacro } from "jsmacro";
import { property } from "./utils.js";

export interface SqlOptions {
  dialect: "postgres" | "mysql";
}

const SQL_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "JOIN",
  "ON",
  "AND",
  "OR",
  "NOT",
  "ORDER",
  "BY",
  "GROUP",
  "LIMIT",
  "OFFSET",
  "AS",
  "DISTINCT",
  "HAVING",
  "WITH",
  "RETURNING",
]);

/** `sql` tagged template: parameterise interpolations and validate their positions. */
export const sql = defineMacro<"tagged", SqlOptions>({
  id: "@jsmacro/macros/sql",
  kind: "tagged",
  options: {
    default: { dialect: "postgres" },
    description: "SQL 方言：postgres 或 mysql",
    parse(value: unknown): SqlOptions {
      const dialect = (value as { dialect?: string } | undefined)?.dialect ?? "postgres";
      if (dialect !== "postgres" && dialect !== "mysql") {
        throw new Error(`未知 SQL 方言 "${dialect}"`);
      }
      return { dialect };
    },
  },
  expand(ctx, input) {
    const options = (ctx.config.macroOptions?.["@jsmacro/macros/sql"] ?? {
      dialect: "postgres",
    }) as SqlOptions;
    const placeholder = (index: number) => (options.dialect === "mysql" ? "?" : `$${index + 1}`);

    let text = "";
    for (let i = 0; i < input.expressions.length; i += 1) {
      const before = (input.quasis[i]?.raw ?? "").trimEnd();
      const after = (input.quasis[i + 1]?.raw ?? "").trimStart();
      const lastToken = before.split(/\s+/).pop()?.toUpperCase() ?? "";
      if (
        before.length === 0 ||
        /[A-Za-z0-9_"']$/.test(before) ||
        SQL_KEYWORDS.has(lastToken) ||
        /^[A-Za-z0-9_"']/.test(after)
      ) {
        return ctx.diagnostics.error(
          "JSM/004",
          "SQL 插值只能出现在值表达式位置，不能位于关键字/标识符/表名/列名处",
          { span: input.expressions[i]!.span },
        );
      }
      text += (input.quasis[i]?.raw ?? "") + placeholder(i);
    }
    text += input.quasis[input.quasis.length - 1]?.raw ?? "";

    if (text.trim().length === 0) {
      return ctx.diagnostics.error("JSM/002", "SQL 模板不能为空", { span: input.span });
    }

    return ctx.ast.object([
      property(ctx, "text", ctx.ast.literal(text)),
      property(ctx, "values", ctx.ast.array(input.expressions as never)),
    ]);
  },
});

export default sql;
