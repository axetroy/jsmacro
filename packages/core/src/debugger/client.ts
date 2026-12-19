import { request as httpRequest } from "node:http";
import type { JsonRpcResponse } from "./protocol.js";

/** Options for `createDebugClient`. */
export interface DebugClientOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
}

/** Minimal HTTP JSON-RPC client used by the `jsmacro debug` command. */
export class DebugClient {
  readonly host: string;
  readonly port: number;
  readonly timeoutMs: number;

  constructor(options: DebugClientOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 9229;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  get url(): string {
    return `http://${this.host}:${this.port}`;
  }

  /** Send one JSON-RPC request and return its `result`. */
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(params ? { params } : {}),
    });
    return new Promise<T>((resolve, reject) => {
      const req = httpRequest(
        {
          host: this.host,
          port: this.port,
          path: "/",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            if (!text) {
              reject(new Error(`调试服务器返回空响应 (HTTP ${response.statusCode ?? 0})`));
              return;
            }
            let parsed: JsonRpcResponse | JsonRpcResponse[];
            try {
              parsed = JSON.parse(text) as JsonRpcResponse | JsonRpcResponse[];
            } catch {
              reject(new Error(`调试服务器返回了非法 JSON: ${text.slice(0, 200)}`));
              return;
            }
            const payload = Array.isArray(parsed) ? parsed[0] : parsed;
            if (!payload) {
              reject(new Error("调试服务器没有返回响应"));
              return;
            }
            if (payload.error) {
              const error = new Error(payload.error.message) as Error & { code?: number };
              error.code = payload.error.code;
              reject(error);
              return;
            }
            resolve(payload.result as T);
          });
        },
      );
      req.setTimeout(this.timeoutMs, () => {
        req.destroy(new Error(`连接调试服务器超时: ${this.url}`));
      });
      req.on("error", (error) => {
        reject(new Error(`无法连接调试服务器 ${this.url}: ${error.message}`));
      });
      req.end(body);
    });
  }
}

/** Create an HTTP JSON-RPC debug client. */
export function createDebugClient(options: DebugClientOptions = {}): DebugClient {
  return new DebugClient(options);
}
