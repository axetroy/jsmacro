import type { SourceSpan } from "./ast.js";

/** A single compilation diagnostic. Core codes are `JS####`; third-party codes use `PREFIX/CODE`. */
export interface Diagnostic {
  code: string;
  level: "error" | "warning" | "info";
  message: string;
  file: string;
  span: SourceSpan;
  macroSpan?: SourceSpan;
  expansionChain?: string[];
  hint?: string;
}

/** Options accepted when creating a diagnostic. */
export interface DiagnosticOptions {
  span?: SourceSpan;
  macroSpan?: SourceSpan;
  hint?: string;
  expansionChain?: string[];
}

/** Diagnostic channel shared by macros and the compiler. */
export interface DiagnosticAPI {
  /** Report a fatal error and abort the current expansion. Returns `never`. */
  error(code: string, message: string, options?: DiagnosticOptions): never;
  /** Report a warning without aborting. */
  warn(code: string, message: string, options?: DiagnosticOptions): void;
  /** Report an informational diagnostic. */
  info(code: string, message: string, options?: DiagnosticOptions): void;
  /** Compiler-internal recoverable diagnostic. Macro authors should not use this. */
  report(diagnostic: Diagnostic): void;
  /** Read-only snapshot of collected diagnostics. */
  list(): readonly Diagnostic[];
  /** Freeze and return the full diagnostic list. */
  finish(): readonly Diagnostic[];
}
