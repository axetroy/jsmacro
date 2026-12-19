/**
 * Compile-time API surface of the virtual `jsmacro` module.
 *
 * These helpers exist only at build time. They are not available at runtime:
 * the compiler removes every `jsmacro` import from emitted JavaScript.
 */

import type { JSMacroConfig, MacroDefinition, MacroKind } from "./types/index.js";

/** Identity helper that gives macro authors type inference for `expand`. */
export function defineMacro<K extends MacroKind, O = unknown>(
  definition: MacroDefinition<K, O>,
): MacroDefinition<K, O> {
  return definition;
}

/** Identity helper that validates nothing at runtime but documents the config shape. */
export function defineConfig(config: JSMacroConfig): JSMacroConfig {
  return config;
}

export type {
  ASTNode,
  ASTFactory,
  CallMacroInput,
  TaggedMacroInput,
  DeclarationMacroInput,
  DiagnosticAPI,
  EvalResult,
  Identifier,
  JSMacroConfig,
  MacroContext,
  MacroDefinition,
  MacroDependencies,
  MacroInput,
  MacroInputMap,
  MacroInputOf,
  MacroKind,
  MacroMetadataAPI,
  MacroOutput,
  MacroOutputObject,
  MacroPhase,
  QuoteAPI,
  ScopeRef,
  SharedStateAPI,
  SourceFile,
  SourceSpan,
  Expression,
  Statement,
} from "./types/index.js";

export { defineMacro as default };
