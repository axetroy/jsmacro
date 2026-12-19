import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import type { DebugNotification } from "../types/index.js";
import type { DebugProtocol, JsonRpcResponse } from "./protocol.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

interface WsFrame {
  opcode: number;
  payload: Buffer;
}

class FrameParser {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): WsFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: WsFrame[] = [];
    for (;;) {
      const parsed = this.readFrame();
      if (!parsed) break;
      frames.push(parsed.frame);
      this.buffer = this.buffer.subarray(parsed.offset);
    }
    return frames;
  }

  private readFrame(): { frame: WsFrame; offset: number } | undefined {
    if (this.buffer.length < 2) return undefined;
    const first = this.buffer[0]!;
    const second = this.buffer[1]!;
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (this.buffer.length < offset + 2) return undefined;
      length = this.buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      if (this.buffer.length < offset + 8) return undefined;
      const big = this.buffer.readBigUInt64BE(offset);
      length = Number(big);
      offset += 8;
    }
    let mask: Buffer | undefined;
    if (masked) {
      if (this.buffer.length < offset + 4) return undefined;
      mask = this.buffer.subarray(offset, offset + 4);
      offset += 4;
    }
    if (this.buffer.length < offset + length) return undefined;
    const payload = Buffer.from(this.buffer.subarray(offset, offset + length));
    if (mask) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] = payload[index]! ^ mask[index % 4]!;
      }
    }
    return { frame: { opcode, payload }, offset: offset + length };
  }
}

function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function acceptKey(key: string): string {
  return createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
}

function stringifyWithReplacer(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return `${String(item)}n`;
    if (item instanceof Set) return [...item];
    if (item instanceof Map) return Object.fromEntries(item);
    return item;
  });
}

/** Options for the combined HTTP + WebSocket debug server. */
export interface DebugServerOptions {
  host?: string;
  port?: number;
}

/** Handle returned by `startDebugServer`. */
export interface RunningDebugServer {
  host: string;
  port: number;
  url: string;
  wsUrl: string;
  close(): Promise<void>;
}

/**
 * Start a debug server exposing the JSON-RPC protocol over:
 * - HTTP POST `/` (single or batched JSON-RPC requests)
 * - HTTP GET `/events` (Server-Sent Events for debug notifications)
 * - WebSocket upgrade (JSON-RPC requests/responses + pushed notifications)
 */
export async function startDebugServer(
  protocol: DebugProtocol,
  options: DebugServerOptions = {},
): Promise<RunningDebugServer> {
  const host = options.host ?? "127.0.0.1";
  const wsClients = new Set<Duplex>();
  const sseClients = new Set<ServerResponse>();
  const sockets = new Set<Duplex>();

  const broadcast = (notification: DebugNotification): void => {
    const text = stringifyWithReplacer(notification);
    const frame = encodeServerFrame(0x1, Buffer.from(text, "utf8"));
    for (const client of wsClients) {
      if (client.destroyed) {
        wsClients.delete(client);
        continue;
      }
      try {
        client.write(frame);
      } catch {
        wsClients.delete(client);
      }
    }
    for (const response of sseClients) {
      try {
        response.write(`data: ${text}\n\n`);
      } catch {
        sseClients.delete(response);
      }
    }
  };

  const unsubscribe = protocol.onNotification(broadcast);

  const server = createServer((request, response) => {
    void handleHttp(request, response);
  });

  const handleHttp = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    if (request.method === "OPTIONS") {
      response.writeHead(204, corsHeaders());
      response.end();
      return;
    }
    if (request.method === "GET" && url.pathname === "/events") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...corsHeaders(),
      });
      response.write(": connected\n\n");
      sseClients.add(response);
      request.on("close", () => sseClients.delete(response));
      return;
    }
    if (request.method === "GET") {
      response.writeHead(200, { "Content-Type": "application/json", ...corsHeaders() });
      response.end(
        stringifyWithReplacer({
          name: "jsmacro-debug",
          status: protocol.controller.getStatus(),
        }),
      );
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { "Content-Type": "application/json", ...corsHeaders() });
      response.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) {
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      void (async () => {
        let payload: unknown;
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          response.writeHead(200, { "Content-Type": "application/json", ...corsHeaders() });
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error" },
            }),
          );
          return;
        }
        const result = await protocol.handle(payload);
        if (result === undefined) {
          response.writeHead(204, corsHeaders());
          response.end();
          return;
        }
        response.writeHead(200, { "Content-Type": "application/json", ...corsHeaders() });
        response.end(stringifyWithReplacer(result));
      })();
    });
    request.on("error", () => {
      if (!response.headersSent) response.writeHead(400, corsHeaders());
      response.end();
    });
  };

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string" || !key) {
      socket.destroy();
      return;
    }
    const accept = acceptKey(key);
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    wsClients.add(socket);
    sockets.add(socket);
    const parser = new FrameParser();
    socket.on("data", (chunk: Buffer) => {
      for (const frame of parser.push(chunk)) {
        if (frame.opcode === 0x8) {
          try {
            socket.write(encodeServerFrame(0x8, Buffer.alloc(0)));
          } catch {
            // ignore
          }
          socket.end();
          wsClients.delete(socket);
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeServerFrame(0xa, frame.payload));
          continue;
        }
        if (frame.opcode === 0xa) continue;
        if (frame.opcode !== 0x1) continue;
        void handleWsText(socket, frame.payload.toString("utf8"));
      }
    });
    socket.on("close", () => wsClients.delete(socket));
    socket.on("error", () => wsClients.delete(socket));
  });

  const handleWsText = async (socket: Duplex, text: string): Promise<void> => {
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      sendWs(socket, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    const result = await protocol.handle(payload);
    if (result === undefined) return;
    sendWs(socket, result);
  };

  const sendWs = (socket: Duplex, payload: unknown): void => {
    if (socket.destroyed) return;
    const frame = encodeServerFrame(0x1, Buffer.from(stringifyWithReplacer(payload), "utf8"));
    try {
      socket.write(frame);
    } catch {
      wsClients.delete(socket);
    }
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 9229, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  const port = address?.port ?? options.port ?? 9229;

  return {
    host,
    port,
    url: `http://${host}:${port}`,
    wsUrl: `ws://${host}:${port}`,
    close: async () => {
      unsubscribe();
      for (const socket of sockets) socket.destroy();
      for (const response of sseClients) response.end();
      sseClients.clear();
      wsClients.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

/** Handle returned by `attachStdioProtocol`. */
export interface StdioDebugHandle {
  close(): void;
}

/** Serve the JSON-RPC debug protocol over newline-delimited stdio. */
export function attachStdioProtocol(
  protocol: DebugProtocol,
  options: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): StdioDebugHandle {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const write = (payload: unknown): void => {
    try {
      output.write(`${stringifyWithReplacer(payload)}\n`);
    } catch {
      // ignore broken pipe
    }
  };
  const unsubscribe = protocol.onNotification((notification) => write(notification));
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    void (async () => {
      let payload: unknown;
      try {
        payload = JSON.parse(trimmed);
      } catch {
        write({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
        return;
      }
      const result = await protocol.handle(payload);
      if (result !== undefined) write(result);
    })();
  });
  return {
    close: () => {
      unsubscribe();
      rl.close();
    },
  };
}

/** Convenience alias for JSON-RPC response typing in transports. */
export type DebugRpcResponse = JsonRpcResponse;
