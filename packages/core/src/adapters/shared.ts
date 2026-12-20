import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { JSMacroConfig } from "../types/index.js";
import type { ParserAdapter } from "../compiler/parser.js";
import { compile } from "../compiler/compiler.js";
import { matchGlob } from "../utils/glob.js";

export interface AdapterConfig {
  config: JSMacroConfig;
  root: string;
}

export interface AdapterCompileResult {
  code: string;
  sourceMap?: string;
}

/** Load a JSMacro config module from disk, bypassing Node's module cache. */
export async function loadAdapterConfig(configFile: string): Promise<AdapterConfig> {
  const absolute = resolve(configFile);
  const mod = (await import(`${pathToFileURL(absolute).href}?t=${Date.now()}`)) as {
    default?: JSMacroConfig;
  };
  return { config: mod.default ?? {}, root: dirname(absolute) };
}

/** Decide whether a module id should be transformed by an adapter. */
export function isAdapterIncluded(id: string, include: readonly string[]): boolean {
  const path = id.split("?")[0]!;
  if (path.includes("node_modules")) return false;
  const relativePath = relative(process.cwd(), path).replace(/\\/g, "/");
  return include.some(
    (pattern) => matchGlob(pattern, path.replace(/\\/g, "/")) || matchGlob(pattern, relativePath),
  );
}

/** Compile one source file through Core and return its emitted code/map. */
export async function compileAdapterFile(options: {
  root: string;
  config: JSMacroConfig;
  parser: ParserAdapter;
  absolute: string;
  code: string;
}): Promise<AdapterCompileResult> {
  const relativePath = relative(options.root, options.absolute).replace(/\\/g, "/");
  const path = relativePath || options.absolute;
  const result = await compile({
    projectRoot: options.root,
    config: options.config,
    parser: options.parser,
    inputs: [{ path, sourceId: options.absolute, text: options.code }],
  });
  const output = result.files[0];
  if (!output?.code || result.diagnostics.some((diagnostic) => diagnostic.level === "error")) {
    throw new Error(result.report || `JSMacro 编译失败: ${path}`);
  }
  return {
    code: output.code,
    ...(output.sourceMap ? { sourceMap: output.sourceMap } : {}),
  };
}
