/**
 * Debugger protocol public types (debugger-protocol.md).
 *
 * The debugger is a compile-time facility: it records expansion events,
 * pauses at breakpoints and exposes an in-process controller plus a JSON-RPC
 * 2.0 protocol for IDE/CLI clients.
 */

/** Raw debug configuration accepted in `jsmacro.config.js`. */
export interface DebugConfig {
  enabled?: boolean;
  level?: "normal" | "detailed";
  recordExpansionChain?: boolean;
  retainIntermediateAST?: boolean;
}

/** Fully resolved debug configuration with defaults applied. */
export interface ResolvedDebugConfig {
  enabled: boolean;
  level: "normal" | "detailed";
  recordExpansionChain: boolean;
  retainIntermediateAST: boolean;
}

/** Kind of macro breakpoint. */
export type DebugBreakpointType = "macroCall" | "macroExpanded";

/** Input accepted by `setBreakpoint`. */
export interface DebugBreakpointInput {
  type?: DebugBreakpointType;
  file: string;
  line: number;
  column?: number;
  condition?: string;
  macroId?: string;
  inputPattern?: Record<string, unknown>;
  callCount?: number;
  chainContains?: string[];
}

/** A registered breakpoint with its runtime hit counter. */
export interface DebugBreakpoint extends DebugBreakpointInput {
  id: string;
  type: DebugBreakpointType;
  hitCount: number;
}

/** One frame on the macro call stack. */
export interface DebugStackFrame {
  callId: string;
  macroId: string;
  macroName?: string;
  package?: string;
  version?: string;
  file: string;
  line: number;
  column: number;
  depth: number;
  chain: string[];
  callCount: number;
  scopeId: string;
  paused?: boolean;
  inputAST?: unknown;
  outputAST?: unknown;
  duration?: number;
}

/** A variable exposed to the debugger. */
export interface DebugVariable {
  name: string;
  type: string;
  value: unknown;
}

/** Snapshot of a macro call's scope variables. */
export interface DebugScopeSnapshot {
  scopeId: string;
  callId: string;
  variables: DebugVariable[];
}

/** A generated→source mapping returned by `jsmacro/getSourceMap`. */
export interface DebugSourceMapMapping {
  generatedLine: number;
  generatedColumn: number;
  sourceFile: string;
  originalLine: number;
  originalColumn: number;
  name?: string;
  macroId?: string;
}

/** Recorded trace entry kept by the controller when debug mode is enabled. */
export interface DebugTraceEntry {
  kind: "macroStart" | "macroEnd" | "macroError" | "breakpointHit";
  timestamp: number;
  macroId?: string;
  callId?: string;
  chain?: string[];
  file?: string;
  line?: number;
  column?: number;
  duration?: number;
  breakpointId?: string | null;
  reason?: string;
  error?: string;
  inputAST?: unknown;
  outputAST?: unknown;
}

/** Snapshot of the debugger state included in `CompileResult.debug`. */
export interface DebugSnapshot {
  enabled: boolean;
  level: "normal" | "detailed";
  recordExpansionChain: boolean;
  retainIntermediateAST: boolean;
  events: number;
  trace: DebugTraceEntry[];
}

/** A JSON-RPC notification pushed by the debug server. */
export interface DebugNotification {
  jsonrpc: "2.0";
  method: string;
  params: unknown;
}
