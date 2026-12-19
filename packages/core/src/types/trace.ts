/**
 * Per-macro execution trace consumed by `--trace-macros`
 * (runtime-security.md §6, caching.md §5).
 */
export interface MacroTraceEntry {
  file: string;
  /** Macro id, or null for a file-level cache hit entry. */
  macroId: string | null;
  callId?: string;
  line?: number;
  column?: number;
  /** Time spent in the macro implementation, in milliseconds. */
  durationMs?: number;
  /** Hash of the macro output AST. */
  outputHash?: string;
  /** True when the call was generated during expansion or via `ctx.invoke()`. */
  nonStatic?: boolean;
  /** Expansion chain from the root call to this macro. */
  chain?: string[];
  cacheHit: boolean;
}
