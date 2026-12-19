import type {
  DebugBreakpointInput,
  DebugNotification,
  DebugSourceMapMapping,
} from "../types/index.js";
import type { DebugController } from "./controller.js";

/** JSON-RPC 2.0 request accepted by the debug protocol. */
export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

/** JSON-RPC 2.0 error object. */
export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

/** JSON-RPC 2.0 response returned by the debug protocol. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

/** Optional handlers wired by the host (CLI/IDE). */
export interface DebugProtocolHandlers {
  /** Trigger a debug build from an idle debug server. */
  onStartDebug?: (params: {
    configFile?: string;
    entryFile?: string;
  }) => Promise<unknown> | unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

/**
 * JSON-RPC 2.0 dispatcher implementing the JSMacro debug protocol
 * (`debugger-protocol.md` §2).
 */
export class DebugProtocol {
  private readonly listeners = new Set<(notification: DebugNotification) => void>();
  private readonly unsubscribe: () => void;

  constructor(
    readonly controller: DebugController,
    private readonly handlers: DebugProtocolHandlers = {},
  ) {
    this.unsubscribe = controller.subscribe((notification) => {
      for (const listener of this.listeners) {
        try {
          listener(notification);
        } catch {
          // Ignore transport errors.
        }
      }
    });
  }

  /** Register a notification listener (used by transports). */
  onNotification(listener: (notification: DebugNotification) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Detach from the controller. */
  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
  }

  /** Handle a single or batched JSON-RPC request. */
  async handle(input: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
    if (Array.isArray(input)) {
      const responses = await Promise.all(input.map((item) => this.handleOne(item)));
      const filtered = responses.filter(
        (response): response is JsonRpcResponse => response !== undefined,
      );
      return filtered.length > 0 ? filtered : undefined;
    }
    return this.handleOne(input);
  }

  private async handleOne(input: unknown): Promise<JsonRpcResponse | undefined> {
    if (!isRecord(input)) {
      return errorResponse(null, -32600, "Invalid Request");
    }
    const id =
      typeof input.id === "string" || typeof input.id === "number" || input.id === null
        ? (input.id as string | number | null)
        : null;
    const isNotification = !("id" in input) || input.id === undefined;
    if (typeof input.method !== "string") {
      return isNotification ? undefined : errorResponse(id, -32600, "Invalid Request: method 缺失");
    }
    const params = isRecord(input.params) ? input.params : {};
    try {
      const result = await this.dispatch(input.method, params);
      if (isNotification) return undefined;
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (isNotification) return undefined;
      if (error instanceof ProtocolError) {
        return errorResponse(id, error.code, error.message, error.data);
      }
      return errorResponse(id, -32603, error instanceof Error ? error.message : String(error));
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    const controller = this.controller;
    switch (method) {
      case "jsmacro/setBreakpoint": {
        if (typeof params.file !== "string" || typeof params.line !== "number") {
          throw new ProtocolError(-32602, "setBreakpoint 需要 file(string) 与 line(number)");
        }
        const input: DebugBreakpointInput = {
          file: params.file,
          line: params.line,
        };
        if (typeof params.column === "number") input.column = params.column;
        if (typeof params.condition === "string") input.condition = params.condition;
        if (typeof params.macroId === "string") input.macroId = params.macroId;
        if (params.type === "macroCall" || params.type === "macroExpanded") {
          input.type = params.type;
        }
        if (typeof params.callCount === "number") input.callCount = params.callCount;
        if (Array.isArray(params.chainContains)) {
          input.chainContains = params.chainContains.filter(
            (item): item is string => typeof item === "string",
          );
        }
        if (isRecord(params.inputPattern)) {
          input.inputPattern = params.inputPattern;
        }
        return controller.setBreakpoint(input);
      }
      case "jsmacro/clearBreakpoint": {
        const breakpointId =
          typeof params.breakpointId === "string"
            ? params.breakpointId
            : typeof params.id === "string"
              ? params.id
              : undefined;
        if (!breakpointId) throw new ProtocolError(-32602, "clearBreakpoint 需要 breakpointId");
        return { cleared: controller.clearBreakpoint(breakpointId), breakpointId };
      }
      case "jsmacro/getBreakpoints":
        return { breakpoints: controller.getBreakpoints() };
      case "jsmacro/getStatus":
        return controller.getStatus();
      case "jsmacro/startDebug": {
        const status = controller.getStatus() as { running?: boolean };
        if (status.running) {
          return { started: true, sessionId: controller.sessionId, status: controller.getStatus() };
        }
        if (!this.handlers.onStartDebug) {
          return {
            started: false,
            sessionId: controller.sessionId,
            status: controller.getStatus(),
            error: "当前没有正在运行的编译，且未注册 startDebug 处理器",
          };
        }
        const extra = await this.handlers.onStartDebug({
          configFile: typeof params.configFile === "string" ? params.configFile : undefined,
          entryFile: typeof params.entryFile === "string" ? params.entryFile : undefined,
        });
        return {
          started: true,
          sessionId: controller.sessionId,
          ...(isRecord(extra) ? extra : {}),
        };
      }
      case "jsmacro/pause":
        return { ...controller.pause(), ...controller.getStatus() };
      case "jsmacro/resume":
        return controller.resume();
      case "jsmacro/stepOver":
        return controller.stepOver();
      case "jsmacro/stepInto":
        return controller.stepInto();
      case "jsmacro/stepOut":
        return controller.stepOut();
      case "jsmacro/getStack":
        return {
          stack: controller.getStack(),
          paused: Boolean((controller.getStatus() as { paused?: boolean }).paused),
        };
      case "jsmacro/getVariables": {
        const scopeId = typeof params.scopeId === "string" ? params.scopeId : undefined;
        return controller.getVariables(scopeId);
      }
      case "jsmacro/getSourceMap": {
        if (typeof params.file !== "string") {
          throw new ProtocolError(-32602, "getSourceMap 需要 file(string)");
        }
        const line = typeof params.line === "number" ? params.line : undefined;
        const column = typeof params.column === "number" ? params.column : undefined;
        return controller.getSourceMap({
          file: params.file,
          ...(line !== undefined ? { line } : {}),
          ...(column !== undefined ? { column } : {}),
        });
      }
      case "jsmacro/evaluate": {
        if (typeof params.expression !== "string") {
          throw new ProtocolError(-32602, "evaluate 需要 expression(string)");
        }
        const scopeId = typeof params.scopeId === "string" ? params.scopeId : undefined;
        return controller.evaluate(params.expression, scopeId);
      }
      default:
        throw new ProtocolError(-32601, `未知的调试方法: ${method}`);
    }
  }
}

class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

/** Convenience type re-export for source map results. */
export type DebugSourceMapResult = { file: string; mappings: DebugSourceMapMapping[] };
