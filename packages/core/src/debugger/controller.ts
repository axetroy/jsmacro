import { SourceMapConsumer } from "source-map";
import type {
  ASTNode,
  DebugBreakpoint,
  DebugBreakpointInput,
  DebugBreakpointType,
  DebugNotification,
  DebugScopeSnapshot,
  DebugSnapshot,
  DebugSourceMapMapping,
  DebugStackFrame,
  DebugTraceEntry,
  DebugVariable,
  MacroCall,
  ResolvedDebugConfig,
} from "../types/index.js";

/** Options accepted by `createDebugController`. */
export interface DebugControllerOptions extends Partial<ResolvedDebugConfig> {
  /** Pause right after `compileStart` until a control command arrives. */
  pauseOnStart?: boolean;
  /** Optional stable session id. */
  sessionId?: string;
}

interface InternalFrame {
  call: MacroCall;
  depth: number;
  callCount: number;
  scopeId: string;
  startedAt: number;
  outputAST?: unknown;
  duration?: number;
}

interface ScopeState extends DebugScopeSnapshot {
  frame: InternalFrame;
}

type StepMode = "resume" | "over" | "into" | "out";

let sessionCounter = 0;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isAstNode(value: unknown): value is ASTNode {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

function propertyKey(node: ASTNode): string {
  const key = node.key as ASTNode | undefined;
  if (!key) return "";
  if (key.type === "Identifier") return String(key.name);
  if (key.type === "Literal") return String(key.value);
  return String(key.type);
}

/** Produce a compact, JSON-safe description of an AST node for the debugger. */
export function describeDebugNode(node: ASTNode, depth = 0): unknown {
  if (!node || typeof node !== "object") return node;
  if (depth > 6) return node.type;
  switch (node.type) {
    case "Identifier":
      return node.name;
    case "PrivateIdentifier":
      return `#${String((node as { name?: unknown }).name ?? "")}`;
    case "Literal": {
      const value = node.value;
      return typeof value === "bigint" ? `${value}n` : value;
    }
    case "ThisExpression":
      return "this";
    case "ArrayExpression":
      return ((node.elements as ASTNode[] | undefined) ?? []).map((element) =>
        element ? describeDebugNode(element, depth + 1) : null,
      );
    case "ObjectExpression": {
      const out: Record<string, unknown> = {};
      for (const property of (node.properties as ASTNode[] | undefined) ?? []) {
        if (property.type !== "Property") continue;
        out[propertyKey(property)] = describeDebugNode(property.value as ASTNode, depth + 1);
      }
      return out;
    }
    case "CallExpression": {
      const callee = node.callee as ASTNode | undefined;
      return {
        callee: callee
          ? callee.type === "Identifier"
            ? callee.name
            : describeDebugNode(callee, depth + 1)
          : null,
        arguments: ((node.arguments as ASTNode[] | undefined) ?? []).map((argument) =>
          describeDebugNode(argument, depth + 1),
        ),
      };
    }
    case "TemplateLiteral": {
      const quasis = ((node.quasis as ASTNode[] | undefined) ?? []).map((quasi) =>
        String((quasi.value as { raw?: string } | undefined)?.raw ?? ""),
      );
      const expressions = ((node.expressions as ASTNode[] | undefined) ?? []).map((expression) =>
        describeDebugNode(expression, depth + 1),
      );
      return { quasis, expressions };
    }
    case "MemberExpression": {
      const object = node.object as ASTNode | undefined;
      const property = node.property as ASTNode | undefined;
      return `${object ? String(describeDebugNode(object, depth + 1)) : ""}.${property ? String(describeDebugNode(property, depth + 1)) : ""}`;
    }
    default:
      return node.type;
  }
}

function nodeVariableType(node: ASTNode): string {
  switch (node.type) {
    case "Identifier":
    case "Literal":
    case "ObjectExpression":
    case "ArrayExpression":
    case "CallExpression":
      return node.type;
    default:
      return "Unknown";
  }
}

function variableFromNode(name: string, node: ASTNode): DebugVariable {
  return { name, type: nodeVariableType(node), value: describeDebugNode(node) };
}

function buildScopeVariables(call: MacroCall, callCount: number): DebugVariable[] {
  const variables: DebugVariable[] = [
    { name: "macroId", type: "Literal", value: call.macroId },
    { name: "callCount", type: "Literal", value: callCount },
    { name: "chain", type: "ArrayExpression", value: [...call.chain] },
  ];
  const input = call.input as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(input)) {
    if (key === "node" || key === "span" || key === "macro" || key === "scope") continue;
    if (isAstNode(value)) {
      variables.push(variableFromNode(key, value));
      continue;
    }
    if (Array.isArray(value)) {
      if (value.every((item) => isAstNode(item))) {
        variables.push({
          name: key,
          type: "ArrayExpression",
          value: value.map((item) => describeDebugNode(item as ASTNode)),
        });
      } else {
        variables.push({ name: key, type: "ArrayExpression", value: toSerializable(value) });
      }
      continue;
    }
    if (
      value &&
      typeof value === "object" &&
      Array.isArray((value as { quasis?: unknown }).quasis)
    ) {
      variables.push({
        name: key,
        type: "ArrayExpression",
        value: toSerializable(value),
      });
      continue;
    }
    variables.push({ name: key, type: "Literal", value: toSerializable(value) });
  }
  return variables;
}

/** Convert arbitrary JS values into JSON-safe data. */
export function toSerializable(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return null;
  const type = typeof value;
  if (type === "string" || type === "boolean") return value;
  if (type === "number") return Number.isFinite(value as number) ? value : String(value);
  if (type === "bigint") return `${String(value)}n`;
  if (type === "function") return `[Function ${(value as { name?: string }).name ?? "anonymous"}]`;
  if (type === "symbol") return String(value);
  if (depth > 8) return "[MaxDepth]";
  if (isAstNode(value)) return describeDebugNode(value, depth);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof RegExp) return String(value);
  if (value instanceof Set) return [...value].map((item) => toSerializable(item, depth + 1, seen));
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value) out[String(key)] = toSerializable(item, depth + 1, seen);
    return out;
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => toSerializable(item, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === "loc") continue;
      out[key] = toSerializable(item, depth + 1, seen);
    }
    return out;
  }
  return String(value);
}

/** Plain JSON-safe snapshot of an AST node tree (preserves `type` fields). */
export function toAstSnapshot(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  const type = typeof value;
  if (type === "bigint") return `${String(value)}n`;
  if (type !== "object") return value;
  if (depth > 40) return "[MaxDepth]";
  if (Array.isArray(value)) return value.map((item) => toAstSnapshot(item, depth + 1));
  if (value instanceof Set) return [...value];
  if (value instanceof Map) return Object.fromEntries(value);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === "loc" || typeof item === "function") continue;
    out[key] = toAstSnapshot(item, depth + 1);
  }
  return out;
}

function matchesPattern(value: unknown, pattern: unknown): boolean {
  if (pattern === null || typeof pattern !== "object") return value === pattern;
  if (Array.isArray(pattern)) {
    if (!Array.isArray(value)) return false;
    return pattern.every((item, index) => matchesPattern(value[index], item));
  }
  if (value === null || typeof value !== "object") return false;
  return Object.entries(pattern as Record<string, unknown>).every(([key, item]) =>
    matchesPattern((value as Record<string, unknown>)[key], item),
  );
}

function macroIdMatches(target: string, macroId: string, macroName: string): boolean {
  if (macroId === target || macroName === target) return true;
  const segments = macroId.split("/");
  return segments[segments.length - 1] === target;
}

/** In-process debugger controller for one compilation session. */
export class DebugController {
  readonly options: ResolvedDebugConfig & { pauseOnStart: boolean };
  readonly sessionId: string;
  private readonly breakpoints = new Map<string, DebugBreakpoint>();
  private readonly stack: InternalFrame[] = [];
  private readonly callCounts = new Map<string, number>();
  private readonly scopes = new Map<string, ScopeState>();
  private readonly traceEntries: DebugTraceEntry[] = [];
  private readonly listeners = new Set<(notification: DebugNotification) => void>();
  private readonly sourceMaps = new Map<string, string>();
  private breakpointCounter = 0;
  private scopeCounter = 0;
  private eventCount = 0;
  private pausedState = false;
  private pausedDepth = 0;
  private pauseRequested = false;
  private stepMode: StepMode = "resume";
  private resumeWaiter: (() => void) | undefined;
  private running = false;
  private compileStartedAt = 0;

  constructor(options: DebugControllerOptions = {}) {
    this.options = {
      enabled: options.enabled ?? true,
      level: options.level ?? "normal",
      recordExpansionChain: options.recordExpansionChain ?? true,
      retainIntermediateAST: options.retainIntermediateAST ?? false,
      pauseOnStart: options.pauseOnStart ?? false,
    };
    this.sessionId =
      options.sessionId ?? `jsmacro-debug-${process.pid}-${(sessionCounter += 1).toString(36)}`;
  }

  /** Subscribe to protocol notifications. Returns an unsubscribe function. */
  subscribe(listener: (notification: DebugNotification) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Emit an arbitrary debug event notification. */
  emit(method: string, params: Record<string, unknown>): void {
    this.eventCount += 1;
    const notification: DebugNotification = {
      jsonrpc: "2.0",
      method: `jsmacro/${method.replace(/^jsmacro\//, "")}`,
      params,
    };
    for (const listener of this.listeners) {
      try {
        listener(notification);
      } catch {
        // A broken listener must never break compilation.
      }
    }
  }

  setBreakpoint(input: DebugBreakpointInput): DebugBreakpoint {
    const id = `bp-${++this.breakpointCounter}`;
    const breakpoint: DebugBreakpoint = {
      ...input,
      id,
      type: input.type ?? "macroCall",
      hitCount: 0,
    };
    this.breakpoints.set(id, breakpoint);
    return breakpoint;
  }

  clearBreakpoint(id: string): boolean {
    return this.breakpoints.delete(id);
  }

  clearAllBreakpoints(): void {
    this.breakpoints.clear();
  }

  getBreakpoints(): DebugBreakpoint[] {
    return [...this.breakpoints.values()];
  }

  getStatus(): Record<string, unknown> {
    return {
      sessionId: this.sessionId,
      enabled: this.options.enabled,
      level: this.options.level,
      running: this.running,
      paused: this.pausedState,
      stepping: this.stepMode,
      depth: this.stack.length,
      breakpoints: this.breakpoints.size,
      events: this.eventCount,
    };
  }

  /** Called by the compiler right after `compileStart`. */
  async waitForStart(params: { file?: string } = {}): Promise<void> {
    if (!this.options.pauseOnStart) return;
    this.pausedState = true;
    this.pausedDepth = 0;
    this.recordTrace({
      kind: "breakpointHit",
      timestamp: Date.now(),
      breakpointId: null,
      reason: "start",
      file: params.file,
    });
    const gate = new Promise<void>((resolve) => {
      this.resumeWaiter = resolve;
    });
    this.emit("breakpointHit", {
      breakpointId: null,
      file: params.file ?? "",
      line: 1,
      column: 0,
      macroId: null,
      callId: null,
      chain: [],
      reason: "start",
      inputAST: null,
    });
    await gate;
    this.pausedState = false;
  }

  /** Ask the debugger to pause before the next macro expansion. */
  pause(): { paused: boolean; pending: boolean } {
    if (this.pausedState) return { paused: true, pending: false };
    if (!this.running) return { paused: false, pending: false };
    this.pauseRequested = true;
    return { paused: false, pending: true };
  }

  resume(): { resumed: boolean } {
    const resumed = this.release("resume");
    return { resumed };
  }

  stepOver(): { stepping: StepMode; paused: boolean } {
    const depth = this.currentDepth();
    this.stepMode = "over";
    this.pausedDepth = depth;
    this.pauseRequested = false;
    const wasPaused = this.releaseWaiter();
    return { stepping: "over", paused: wasPaused };
  }

  stepInto(): { stepping: StepMode; paused: boolean } {
    const depth = this.currentDepth();
    this.stepMode = "into";
    this.pausedDepth = depth;
    this.pauseRequested = false;
    const wasPaused = this.releaseWaiter();
    return { stepping: "into", paused: wasPaused };
  }

  stepOut(): { stepping: StepMode; paused: boolean } {
    const depth = this.currentDepth();
    this.stepMode = "out";
    this.pausedDepth = depth;
    this.pauseRequested = false;
    const wasPaused = this.releaseWaiter();
    return { stepping: "out", paused: wasPaused };
  }

  getStack(): DebugStackFrame[] {
    return [...this.stack].reverse().map((frame) => this.serializeFrame(frame));
  }

  getVariables(scopeId?: string): DebugScopeSnapshot {
    let scope: ScopeState | undefined;
    if (scopeId) {
      scope = this.scopes.get(scopeId);
    } else {
      const top = this.stack[this.stack.length - 1];
      scope = top ? this.scopes.get(top.scopeId) : undefined;
    }
    if (!scope) {
      return { scopeId: scopeId ?? "", callId: "", variables: [] };
    }
    return {
      scopeId: scope.scopeId,
      callId: scope.callId,
      variables: scope.variables.map((variable) => ({
        name: variable.name,
        type: variable.type,
        value: toSerializable(variable.value),
      })),
    };
  }

  /** Evaluate a JS expression in the context of a paused macro scope. */
  evaluate(
    expression: string,
    scopeId?: string,
  ): { value: unknown; type?: string; error?: string } {
    let scope: ScopeState | undefined;
    if (scopeId) scope = this.scopes.get(scopeId);
    if (!scope) {
      const top = this.stack[this.stack.length - 1];
      if (top) scope = this.scopes.get(top.scopeId);
    }
    if (!scope) {
      return { value: null, type: "undefined", error: "当前没有可用的宏作用域" };
    }
    const frame = scope.frame;
    const call = frame.call;
    const input = call.input as unknown as Record<string, unknown>;
    const context: Record<string, unknown> = {
      macroId: call.macroId,
      macroName: call.identity?.name,
      identity: call.identity,
      input,
      call,
      callCount: frame.callCount,
      chain: [...call.chain],
      output: frame.outputAST,
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
    };
    for (const [key, item] of Object.entries(input)) {
      if (key === "arguments" || key === "eval") continue;
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) continue;
      if (!(key in context)) context[key] = item;
    }
    try {
      const keys = Object.keys(context);
      const values = Object.values(context);
      // Macro code is trusted during compilation; evaluate in the current process.
      const fn = new Function(...keys, `"use strict"; return (${expression});`) as (
        ...args: unknown[]
      ) => unknown;
      const result = fn(...values);
      return { value: toSerializable(result), type: typeof result };
    } catch (error) {
      return {
        value: null,
        type: "unknown",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Attach a generated source map string for later `getSourceMap` queries. */
  attachSourceMap(file: string, sourceMap: string): void {
    this.sourceMaps.set(normalizePath(file), sourceMap);
  }

  /** Resolve a generated position back to original source (and macro id). */
  async getSourceMap(params: {
    file: string;
    line?: number;
    column?: number;
  }): Promise<{ file: string; mappings: DebugSourceMapMapping[] }> {
    const key = this.findSourceMapKey(params.file);
    if (!key) return { file: params.file, mappings: [] };
    const raw = JSON.parse(this.sourceMaps.get(key)!) as Record<string, unknown>;
    let consumer: {
      originalPositionFor(position: { line: number; column: number }): {
        source?: string | null;
        line?: number | null;
        column?: number | null;
        name?: string | null;
      };
      eachMapping(callback: (mapping: Record<string, unknown>) => void): void;
      destroy?: () => void;
    };
    try {
      consumer = (await new SourceMapConsumer(
        raw as unknown as import("source-map").RawSourceMap,
      )) as unknown as typeof consumer;
    } catch {
      return { file: key, mappings: [] };
    }
    const mappings: DebugSourceMapMapping[] = [];
    try {
      if (typeof params.line === "number") {
        const column = params.column ?? 0;
        const position = consumer.originalPositionFor({ line: params.line, column });
        if (position && position.line != null) {
          mappings.push(
            this.toSourceMapMapping(
              key,
              params.line,
              column,
              position.source ?? key,
              position.line,
              position.column ?? 0,
              position.name ?? undefined,
            ),
          );
        }
      } else {
        consumer.eachMapping((mapping) => {
          mappings.push(
            this.toSourceMapMapping(
              key,
              Number(mapping.generatedLine ?? 0),
              Number(mapping.generatedColumn ?? 0),
              String(mapping.source ?? key),
              Number(mapping.originalLine ?? 0),
              Number(mapping.originalColumn ?? 0),
              mapping.name ? String(mapping.name) : undefined,
            ),
          );
        });
      }
    } finally {
      consumer.destroy?.();
    }
    return { file: key, mappings };
  }

  /** Attach source maps from compiled results after each file. */
  emitCompileStart(params: { configFile?: string; entryFiles?: string[] }): void {
    this.running = true;
    this.compileStartedAt = Date.now();
    this.emit("compileStart", {
      configFile: params.configFile ?? "jsmacro.config.js",
      entryFiles: params.entryFiles ?? [],
    });
  }

  emitCompileEnd(params: {
    success: boolean;
    errorCount: number;
    warningCount: number;
    duration?: number;
  }): void {
    this.running = false;
    this.emit("compileEnd", {
      success: params.success,
      errorCount: params.errorCount,
      warningCount: params.warningCount,
      duration: params.duration ?? Date.now() - this.compileStartedAt,
    });
  }

  emitExpansionComplete(params: { file: string; totalMacros: number; duration: number }): void {
    this.emit("expansionComplete", {
      file: params.file,
      totalMacros: params.totalMacros,
      duration: params.duration,
    });
  }

  /** Called before a macro expands; may pause on breakpoints or stepping. */
  async beforeExpand(call: MacroCall, depth: number): Promise<void> {
    const count = (this.callCounts.get(call.macroId) ?? 0) + 1;
    this.callCounts.set(call.macroId, count);
    const scopeId = `scope-${(++this.scopeCounter).toString(36)}`;
    const frame: InternalFrame = {
      call,
      depth,
      callCount: count,
      scopeId,
      startedAt: Date.now(),
    };
    this.stack.push(frame);
    this.scopes.set(scopeId, {
      scopeId,
      callId: call.callId,
      variables: buildScopeVariables(call, count),
      frame,
    });

    const breakpoint = this.matchBreakpoint("macroCall", call, count);
    let reason: string | undefined;
    if (breakpoint) {
      breakpoint.hitCount += 1;
      reason = "breakpoint";
    } else if (this.pauseRequested) {
      reason = "pause";
    } else if (this.stepMode !== "resume" && this.shouldPauseForStep(depth)) {
      reason = this.stepMode;
    }

    if (reason) {
      await this.pauseAt({
        reason,
        breakpoint,
        call,
        depth,
        count,
        inputAST: this.serializeInput(call),
        outputAST: undefined,
      });
    }

    const params: Record<string, unknown> = {
      macroId: call.macroId,
      macroName: call.identity?.name,
      callId: call.callId,
      chain: [...call.chain],
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
      inputAST: this.serializeInput(call),
    };
    if (this.options.level === "detailed") {
      params.memory = process.memoryUsage().heapUsed;
    }
    this.recordTrace({
      kind: "macroStart",
      timestamp: Date.now(),
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
      ...(this.options.retainIntermediateAST || this.options.level === "detailed"
        ? { inputAST: this.serializeInput(call) }
        : {}),
    });
    this.emit("macroStart", params);
  }

  /** Called after macro expansion, before AST validation. */
  async afterExpand(
    call: MacroCall,
    depth: number,
    outputAST: unknown,
    _artifacts?: unknown,
  ): Promise<void> {
    const frame = this.findFrame(call);
    if (frame) frame.outputAST = outputAST;
    const count = this.callCounts.get(call.macroId) ?? 1;
    const breakpoint = this.matchBreakpoint("macroExpanded", call, count, outputAST);
    if (breakpoint) {
      breakpoint.hitCount += 1;
      await this.pauseAt({
        reason: "breakpoint",
        breakpoint,
        call,
        depth,
        count,
        inputAST: this.serializeInput(call),
        outputAST: this.serializeOutput(outputAST),
      });
    }
  }

  /** Called after successful expansion + validation of a macro call. */
  emitMacroEnd(call: MacroCall, depth: number, outputAST: unknown, duration: number): void {
    const frame = this.findFrame(call);
    if (frame) {
      frame.duration = duration;
      frame.outputAST = outputAST;
    }
    const params: Record<string, unknown> = {
      macroId: call.macroId,
      callId: call.callId,
      duration,
      outputAST: this.serializeOutput(outputAST),
    };
    if (this.options.level === "detailed") params.memory = process.memoryUsage().heapUsed;
    this.recordTrace({
      kind: "macroEnd",
      timestamp: Date.now(),
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      duration,
      ...(this.options.retainIntermediateAST || this.options.level === "detailed"
        ? { outputAST: this.serializeOutput(outputAST) }
        : {}),
    });
    this.emit("macroEnd", params);
    void depth;
  }

  /** Called when a macro throws, rejects or produces invalid output. */
  emitMacroError(call: MacroCall, depth: number, error: unknown): void {
    void depth;
    const message =
      error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
    this.recordTrace({
      kind: "macroError",
      timestamp: Date.now(),
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      error: message,
    });
    this.emit("macroError", {
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      error: { message, name: error instanceof Error ? error.name : "Error" },
    });
  }

  /** Pop the frame for a finished macro call. */
  leaveCall(call: MacroCall): void {
    const index = this.stack.findIndex((frame) => frame.call.callId === call.callId);
    if (index !== -1) this.stack.splice(index, 1);
  }

  snapshot(): DebugSnapshot {
    return {
      enabled: this.options.enabled,
      level: this.options.level,
      recordExpansionChain: this.options.recordExpansionChain,
      retainIntermediateAST: this.options.retainIntermediateAST,
      events: this.eventCount,
      trace: [...this.traceEntries],
    };
  }

  private serializeFrame(frame: InternalFrame): DebugStackFrame {
    const call = frame.call;
    return {
      callId: call.callId,
      macroId: call.macroId,
      macroName: call.identity?.name,
      package: call.identity?.package,
      version: call.identity?.version,
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
      depth: frame.depth,
      chain: [...call.chain],
      callCount: frame.callCount,
      scopeId: frame.scopeId,
      paused: this.pausedState && this.stack[this.stack.length - 1] === frame,
      inputAST: this.serializeInput(call),
      ...(frame.outputAST !== undefined
        ? { outputAST: this.serializeOutput(frame.outputAST) }
        : {}),
      ...(frame.duration !== undefined ? { duration: frame.duration } : {}),
    };
  }

  private serializeInput(call: MacroCall): unknown {
    if (!call.input) return null;
    const input = call.input as unknown as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "node") {
        out.node = toAstSnapshot(value);
        continue;
      }
      if (key === "scope" || key === "macro") continue;
      if (isAstNode(value)) {
        out[key] = toAstSnapshot(value);
        continue;
      }
      if (Array.isArray(value) && value.some((item) => isAstNode(item))) {
        out[key] = toAstSnapshot(value);
        continue;
      }
      out[key] = toSerializable(value);
    }
    return out;
  }

  private serializeOutput(output: unknown): unknown {
    if (Array.isArray(output)) return output.map((item) => toAstSnapshot(item));
    return toAstSnapshot(output);
  }

  private findFrame(call: MacroCall): InternalFrame | undefined {
    for (let index = this.stack.length - 1; index >= 0; index -= 1) {
      if (this.stack[index]!.call.callId === call.callId) return this.stack[index];
    }
    return undefined;
  }

  private currentDepth(): number {
    const top = this.stack[this.stack.length - 1];
    return top ? top.depth : 0;
  }

  private shouldPauseForStep(depth: number): boolean {
    if (this.stepMode === "into") return true;
    if (this.stepMode === "over") return depth <= Math.max(1, this.pausedDepth);
    if (this.stepMode === "out") return depth < this.pausedDepth;
    return false;
  }

  private release(mode: StepMode): boolean {
    this.stepMode = mode;
    this.pauseRequested = false;
    return this.releaseWaiter();
  }

  private releaseWaiter(): boolean {
    const waiter = this.resumeWaiter;
    this.resumeWaiter = undefined;
    this.pausedState = false;
    if (!waiter) return false;
    waiter();
    return true;
  }

  private async pauseAt(params: {
    reason: string;
    breakpoint?: DebugBreakpoint;
    call: MacroCall;
    depth: number;
    count: number;
    inputAST: unknown;
    outputAST: unknown;
  }): Promise<void> {
    const { call, breakpoint, reason } = params;
    this.pausedState = true;
    this.pausedDepth = params.depth;
    this.stepMode = "resume";
    this.pauseRequested = false;
    this.recordTrace({
      kind: "breakpointHit",
      timestamp: Date.now(),
      breakpointId: breakpoint?.id ?? null,
      reason,
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
      ...(this.options.retainIntermediateAST || this.options.level === "detailed"
        ? { inputAST: params.inputAST }
        : {}),
    });
    const gate = new Promise<void>((resolve) => {
      this.resumeWaiter = resolve;
    });
    this.emit("breakpointHit", {
      breakpointId: breakpoint?.id ?? null,
      file: call.span.sourceId,
      line: call.span.line,
      column: call.span.column,
      macroId: call.macroId,
      callId: call.callId,
      chain: [...call.chain],
      inputAST: params.inputAST,
      ...(params.outputAST !== undefined ? { outputAST: params.outputAST } : {}),
      reason,
      depth: params.depth,
    });
    await gate;
    this.pausedState = false;
    this.resumeWaiter = undefined;
  }

  private matchBreakpoint(
    type: DebugBreakpointType,
    call: MacroCall,
    callCount: number,
    outputAST?: unknown,
  ): DebugBreakpoint | undefined {
    for (const breakpoint of this.breakpoints.values()) {
      if (breakpoint.type !== type) continue;
      if (!this.fileMatches(breakpoint.file, call.span.sourceId)) continue;
      if (call.span.line !== breakpoint.line) continue;
      if (breakpoint.column !== undefined) {
        const column = call.span.column;
        if (breakpoint.column !== column && breakpoint.column !== column + 1) continue;
      }
      if (
        breakpoint.macroId &&
        !macroIdMatches(breakpoint.macroId, call.macroId, call.identity?.name ?? "")
      ) {
        continue;
      }
      if (breakpoint.callCount !== undefined && breakpoint.callCount !== callCount) continue;
      if (breakpoint.chainContains?.length) {
        const satisfies = breakpoint.chainContains.every((target) =>
          call.chain.some((entry) => macroIdMatches(target, entry, entry.split("/").pop() ?? "")),
        );
        if (!satisfies) continue;
      }
      if (breakpoint.inputPattern) {
        const matched =
          matchesPattern(call.input.node, breakpoint.inputPattern) ||
          matchesPattern(call.input, breakpoint.inputPattern);
        if (!matched) continue;
      }
      if (
        breakpoint.condition &&
        !this.evaluateCondition(breakpoint.condition, call, callCount, outputAST)
      ) {
        continue;
      }
      return breakpoint;
    }
    return undefined;
  }

  private evaluateCondition(
    condition: string,
    call: MacroCall,
    callCount: number,
    outputAST: unknown,
  ): boolean {
    try {
      const input = call.input as unknown as Record<string, unknown>;
      const fn = new Function(
        "macroId",
        "macroName",
        "input",
        "callCount",
        "chain",
        "output",
        "call",
        "identity",
        `"use strict"; return (${condition});`,
      ) as (...args: unknown[]) => unknown;
      return Boolean(
        fn(
          call.macroId,
          call.identity?.name,
          input,
          callCount,
          [...call.chain],
          outputAST,
          call,
          call.identity,
        ),
      );
    } catch {
      return false;
    }
  }

  private fileMatches(breakpointFile: string, file: string): boolean {
    const target = normalizePath(breakpointFile);
    const candidate = normalizePath(file);
    if (target === candidate) return true;
    return candidate.endsWith(`/${target}`) || target.endsWith(`/${candidate}`);
  }

  private findSourceMapKey(file: string): string | undefined {
    const target = normalizePath(file);
    if (this.sourceMaps.has(target)) return target;
    for (const key of this.sourceMaps.keys()) {
      if (key.endsWith(`/${target}`) || target.endsWith(`/${key}`)) return key;
    }
    return undefined;
  }

  private toSourceMapMapping(
    file: string,
    generatedLine: number,
    generatedColumn: number,
    sourceFile: string,
    originalLine: number,
    originalColumn: number,
    name?: string,
  ): DebugSourceMapMapping {
    const macroId = this.findMacroIdAt(sourceFile, originalLine, originalColumn);
    return {
      generatedLine,
      generatedColumn,
      sourceFile,
      originalLine,
      originalColumn,
      ...(name ? { name } : {}),
      ...(macroId ? { macroId } : {}),
    };
  }

  private findMacroIdAt(file: string, line: number, column: number): string | undefined {
    for (let index = this.traceEntries.length - 1; index >= 0; index -= 1) {
      const entry = this.traceEntries[index]!;
      if (entry.kind !== "macroStart" || !entry.file) continue;
      if (!this.fileMatches(entry.file, file)) continue;
      if (entry.line === line && (entry.column === column || entry.column === column + 1)) {
        return entry.macroId;
      }
    }
    return undefined;
  }

  private recordTrace(entry: DebugTraceEntry): void {
    if (!this.options.recordExpansionChain && this.options.level !== "detailed") {
      if (entry.kind !== "breakpointHit") return;
    }
    this.traceEntries.push(entry);
  }
}

/** Create a debug controller with the given options. */
export function createDebugController(options: DebugControllerOptions = {}): DebugController {
  return new DebugController(options);
}
