import { posix } from "node:path";
import { defineMacro } from "jsmacro";
import { matchGlob } from "@jsmacro/core";
import type { ASTNode } from "@jsmacro/core";
import { fileToModuleName, property } from "./utils.js";

interface RegistryOptions {
  pattern?: string;
  exportName?: string;
  output?: "dynamic" | "static";
}

function relativeModulePath(fromFile: string, target: string): string {
  const fromDir = posix.dirname(fromFile.replace(/\\/g, "/"));
  const relative = posix.relative(fromDir === "." ? "" : fromDir, target.replace(/\\/g, "/"));
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** `registry(options?)`: inline a module registry backed by dynamic imports. */
export const registry = defineMacro({
  id: "@jsmacro/macros/registry",
  kind: "call",
  phase: "collect",
  cache: false,
  state: { files: [] },
  onProgramStart(ctx) {
    ctx.state.set("files", ctx.sourceFiles.map((file) => file.path).sort());
  },
  expand(ctx, input) {
    const argument = input.arguments[0] as ASTNode | undefined;
    let options: RegistryOptions = {};
    if (argument) {
      const evaluated = ctx.evaluate(argument);
      if (
        evaluated.kind !== "value" ||
        evaluated.value === null ||
        typeof evaluated.value !== "object" ||
        Array.isArray(evaluated.value)
      ) {
        return ctx.diagnostics.error("JSM/001", "registry() 的参数必须是纯字面量对象", {
          span: input.span,
        });
      }
      options = evaluated.value as RegistryOptions;
    }
    if (options.pattern !== undefined && typeof options.pattern !== "string") {
      return ctx.diagnostics.error("JSM/001", "registry() 的 pattern 必须是字符串", {
        span: input.span,
      });
    }
    if (options.exportName !== undefined && typeof options.exportName !== "string") {
      return ctx.diagnostics.error("JSM/001", "registry() 的 exportName 必须是字符串", {
        span: input.span,
      });
    }
    if (
      options.output !== undefined &&
      options.output !== "dynamic" &&
      options.output !== "static"
    ) {
      return ctx.diagnostics.error("JSM/001", 'registry() 的 output 只能是 "dynamic" 或 "static"', {
        span: input.span,
      });
    }
    const pattern = options.pattern ?? "src/modules/**/*.{js,mjs,cjs}";
    const exportName = options.exportName ?? "default";
    const currentFile = ctx.source.currentFile.path;
    const inputFiles = ctx.state.get<string[]>("files") ?? [];
    const files = [
      ...new Set([
        ...inputFiles.filter((file) => matchGlob(pattern, file)),
        ...ctx.source.listFiles(pattern),
      ]),
    ].sort();

    const entries = files.map((file) => {
      const moduleArg = ctx.ast.literal(relativeModulePath(currentFile, file));
      const imported = ctx.ast.import(moduleArg);
      const loader =
        options.output === "static"
          ? imported
          : ctx.ast.call(ctx.ast.member(imported, "then"), [
              ctx.ast.arrow(
                [ctx.ast.identifier("m")],
                ctx.ast.member(ctx.ast.identifier("m"), exportName),
              ),
            ]);
      return property(ctx, fileToModuleName(file), ctx.ast.arrow([], loader));
    });
    return ctx.ast.object(entries);
  },
});

export default registry;
