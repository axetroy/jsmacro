import type { CompilerPlugin, MacrosConfig } from "./macro.js";
import type { DebugConfig, ResolvedDebugConfig } from "./debug.js";

/** Root project configuration (`jsmacro.config.js`). */
export interface JSMacroConfig {
  macros?: MacrosConfig;
  plugins?: CompilerPlugin[];
  mode?: "development" | "production" | (string & {});
  aliases?: string[];
  parser?: {
    adapter?: string;
    plugins?: string[];
  };
  cache?: {
    enabled?: boolean;
    dir?: string;
  };
  sourcemap?: boolean;
  output?: {
    target?: string;
  };
  diagnostics?: {
    max?: number;
    format?: "codeframe" | "json" | "unix";
  };
  entryOverrides?: Record<string, { macros?: MacrosConfig }>;
  packageDependencyStrategy?: "fail" | "highest" | "isolate";
  debug?: DebugConfig;
  /** Internal: macro packages resolved before registration. Not part of the frozen schema. */
  macroPackages?: string[];
  /** Internal: input file patterns used by the CLI. Not part of the frozen schema. */
  input?: string[];
  /** Internal: parsed per-macro options keyed by macro id. Not part of the frozen schema. */
  macroOptions?: Record<string, unknown>;
}

/** Deprecated alias, kept for backwards compatibility. @deprecated Use `JSMacroConfig`. */
export type MacroConfig = JSMacroConfig;

/** Fully resolved defaults used internally by the compiler. */
export interface ResolvedConfig extends JSMacroConfig {
  macros: MacrosConfig;
  plugins: CompilerPlugin[];
  mode: string;
  aliases: string[];
  cache: { enabled: boolean; dir: string };
  sourcemap: boolean;
  diagnostics: { max: number; format: "codeframe" | "json" | "unix" };
  packageDependencyStrategy: "fail" | "highest" | "isolate";
  debug: ResolvedDebugConfig;
}
