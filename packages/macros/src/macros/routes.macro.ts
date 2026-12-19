import { defineMacro } from "jsmacro";
import { matchGlob } from "@jsmacro/core";
import type { ASTNode } from "@jsmacro/core";
import { fileToRoute, property } from "./utils.js";

function staticPrefix(pattern: string): string {
  const segments = pattern.replace(/\\/g, "/").split("/");
  const prefix: string[] = [];
  for (const segment of segments) {
    if (/[*?{}[\]]/.test(segment)) break;
    prefix.push(segment);
  }
  return prefix.join("/");
}

/** `routes(pattern?)`: inline a static route table derived from project files. */
export const routes = defineMacro({
  id: "@jsmacro/macros/routes",
  kind: "call",
  phase: "collect",
  cache: false,
  state: { files: [] },
  onProgramStart(ctx) {
    ctx.state.set("files", ctx.sourceFiles.map((file) => file.path).sort());
  },
  expand(ctx, input) {
    const argument = input.arguments[0] as ASTNode | undefined;
    let pattern = "src/pages/**/*.{js,mjs,cjs,jsx}";
    if (argument !== undefined) {
      if (argument.type === "Literal" && typeof argument.value === "string") {
        pattern = argument.value;
      } else {
        return ctx.diagnostics.error("JSM/001", "routes() 的模式参数必须是字符串字面量", {
          span: input.span,
        });
      }
    }
    const base = staticPrefix(pattern);
    const inputFiles = ctx.state.get<string[]>("files") ?? [];
    const files = [
      ...new Set([
        ...inputFiles.filter((file) => matchGlob(pattern, file)),
        ...ctx.source.listFiles(pattern),
      ]),
    ].sort();
    const entries = files.map((file) => {
      const relative = base && file.startsWith(`${base}/`) ? file.slice(base.length + 1) : file;
      return property(ctx, fileToRoute(relative), ctx.ast.literal(`./${file}`));
    });
    return ctx.ast.object(entries);
  },
});

export default routes;
