import type { ASTNode, Expression, LiteralValue, MacroContext, Property } from "@jsmacro/core";

/** Create a synthetic Property node; non-identifier keys use string literals. */
export function property(ctx: MacroContext, key: string, value: Expression): Property {
  const keyNode = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? ctx.ast.identifier(key)
    : ctx.ast.literal(key);
  return ctx.node("Property", {
    key: keyNode,
    value,
    kind: "init",
    computed: false,
    method: false,
    shorthand: false,
    context: "expression",
  }) as Property;
}

/** Convert a serialisable literal value to a standard JS AST expression. */
export function valueToAst(ctx: MacroContext, value: LiteralValue): Expression {
  if (Array.isArray(value)) {
    return ctx.ast.array(value.map((item) => valueToAst(ctx, item)));
  }
  if (value !== null && typeof value === "object") {
    return ctx.ast.object(
      Object.entries(value).map(([key, item]) => property(ctx, key, valueToAst(ctx, item))),
    );
  }
  return ctx.ast.literal(value);
}

/** Compile a simple glob (`*`, `**`, `?`) into a RegExp. */
export function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        i += 1;
        if (pattern[i + 1] === "/") {
          i += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/** Read a string literal argument and report `JSM/001` when invalid. */
export function stringArgument(
  ctx: MacroContext,
  node: ASTNode | undefined,
  label: string,
): string {
  if (!node || node.type !== "Literal" || typeof node.value !== "string") {
    return ctx.diagnostics.error("JSM/001", `${label} 必须是字符串字面量`, {
      ...(node ? { span: node.span } : {}),
      hint: `例如: ${label}("src/pages/**/*.js")`,
    });
  }
  return node.value;
}

/** Convert a file path to a route path. */
export function fileToRoute(path: string): string {
  const withoutExt = path.replace(/\.[cm]?[jt]sx?$/, "");
  const segments = withoutExt.split("/").filter(Boolean);
  if (segments.at(-1) === "index") segments.pop();
  const route = `/${segments.join("/")}`;
  return route === "/" ? "/" : route.replace(/\/$/, "");
}

/** Extract a module name from a file path for `registry()`. */
export function fileToModuleName(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.[cm]?[jt]sx?$/, "");
}
