import { defineMacro } from "jsmacro";
import { matchGlob } from "@jsmacro/core";
import type { ASTNode } from "@jsmacro/core";
import { stringArgument } from "./utils.js";

/** `glob(pattern)`: inline the sorted list of matching project files. */
export const glob = defineMacro({
  id: "@jsmacro/macros/glob",
  kind: "call",
  phase: "collect",
  cache: false,
  state: { files: [] },
  onProgramStart(ctx) {
    ctx.state.set("files", ctx.sourceFiles.map((file) => file.path).sort());
  },
  expand(ctx, input) {
    const pattern = stringArgument(
      ctx,
      input.arguments[0] as ASTNode | undefined,
      "glob 的模式参数",
    );
    const inputFiles = ctx.state.get<string[]>("files") ?? [];
    const files = [
      ...new Set([
        ...inputFiles.filter((file) => matchGlob(pattern, file)),
        ...ctx.source.listFiles(pattern),
      ]),
    ].sort();
    return ctx.ast.array(files.map((file) => ctx.ast.literal(file)));
  },
});

export default glob;
