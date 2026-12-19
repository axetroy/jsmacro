import { PassThrough } from "node:stream";
import { createServer } from "node:http";
import { connect } from "node:net";
import WebSocket from "ws";
import { describe, expect, it } from "vitest";
import {
  attachStdioProtocol,
  compile,
  createDebugClient,
  createDebugController,
  defineMacro,
  DebugProtocol,
  startDebugServer,
} from "@jsmacro/core";
import type {
  DebugNotification,
  DebugStackFrame,
  DebugVariable,
  JSMacroConfig,
} from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function build(
  text: string,
  config: JSMacroConfig = { cache: { enabled: false }, sourcemap: false },
  debug?: ReturnType<typeof createDebugController>,
  path = "src/app.js",
) {
  return compile({
    projectRoot: process.cwd(),
    config: { cache: { enabled: false }, sourcemap: false, ...config },
    parser,
    inputs: [{ path, sourceId: path, text }],
    ...(debug ? { debug } : {}),
  });
}

const innerMacro = defineMacro({
  id: "test/inner",
  kind: "call" as const,
  expand: (ctx) => ctx.ast.literal(41),
});

const outerMacro = defineMacro({
  id: "test/outer",
  kind: "call" as const,
  expand: (ctx) => ctx.ast.literal(99),
});

const simpleMacro = defineMacro({
  id: "test/simple",
  kind: "call" as const,
  expand: (ctx) => ctx.ast.literal(7),
});

const countMacro = defineMacro({
  id: "test/count",
  kind: "call" as const,
  expand: (ctx) => ctx.ast.literal(0),
});

function waitForNotification(
  controller: ReturnType<typeof createDebugController>,
  method: string,
  timeoutMs = 5000,
): Promise<DebugNotification> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`等待事件 ${method} 超时`));
    }, timeoutMs);
    const unsubscribe = controller.subscribe((notification) => {
      if (notification.method === method) {
        clearTimeout(timer);
        unsubscribe();
        resolve(notification);
      }
    });
  });
}

describe("debug controller", () => {
  it("pauses at a macro call breakpoint, exposes stack/variables/evaluate and resumes", async () => {
    const controller = createDebugController({ enabled: true });
    let hit: DebugNotification | undefined;
    let stackAtHit: DebugStackFrame[] = [];
    let variablesAtHit: DebugVariable[] = [];
    let scopeAtHit = "";
    let evaluateMacroId: unknown;
    let evaluateArgs: unknown;

    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") {
        hit = notification;
        stackAtHit = controller.getStack();
        scopeAtHit = stackAtHit[0]?.scopeId ?? "";
        variablesAtHit = controller.getVariables(scopeAtHit).variables;
        evaluateMacroId = controller.evaluate("macroId").value;
        evaluateArgs = controller.evaluate("input.arguments.length").value;
        controller.resume();
      }
    });

    controller.setBreakpoint({
      file: "src/app.js",
      line: 2,
      column: 16,
      macroId: "inner",
    });

    const result = await build(
      `import { outer, inner } from "jsmacro";\nconst x = outer(inner(1));`,
      {
        macros: { outer: outerMacro, inner: innerMacro },
        cache: { enabled: false },
        sourcemap: false,
      },
      controller,
      "src/app.js",
    );

    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("99");
    expect(hit).toBeDefined();
    const params = hit!.params as Record<string, unknown>;
    expect(params.macroId).toBe("test/inner");
    expect(params.chain).toEqual(["test/outer", "test/inner"]);
    expect(stackAtHit.map((frame) => frame.macroId)).toEqual(["test/inner", "test/outer"]);
    expect(stackAtHit[0]!.scopeId).toBe(scopeAtHit);
    expect(variablesAtHit.map((variable) => variable.name)).toEqual(
      expect.arrayContaining(["macroId", "callCount", "callee", "arguments"]),
    );
    expect(variablesAtHit.find((variable) => variable.name === "callee")?.type).toBe("Identifier");
    expect(evaluateMacroId).toBe("test/inner");
    expect(evaluateArgs).toBe(1);
  });

  it("supports conditional breakpoints, macroId filters, inputPattern and callCount", async () => {
    const controller = createDebugController({ enabled: true });
    const hits: Record<string, unknown>[] = [];
    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") {
        hits.push(notification.params as Record<string, unknown>);
        controller.resume();
      }
    });
    controller.setBreakpoint({
      file: "src/app.js",
      line: 2,
      column: 10,
      macroId: "count",
      condition: "input.arguments[0].value === 2",
    });
    controller.setBreakpoint({
      file: "src/app.js",
      line: 3,
      column: 10,
      macroId: "count",
      condition: "input.arguments[0].value === 2",
      inputPattern: { type: "CallExpression" },
      callCount: 2,
    });

    const result = await build(
      `import { count } from "jsmacro";\nconst a = count(1);\nconst b = count(2);`,
      { macros: { count: countMacro }, cache: { enabled: false }, sourcemap: false },
      controller,
      "src/app.js",
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.line).toBe(3);
    expect(hits[0]!.breakpointId).toBe("bp-2");
  });

  it("supports macroExpanded breakpoints with output AST", async () => {
    const controller = createDebugController({ enabled: true });
    let outputAST: unknown;
    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") {
        outputAST = (notification.params as Record<string, unknown>).outputAST;
        controller.resume();
      }
    });
    controller.setBreakpoint({
      type: "macroExpanded",
      file: "src/app.js",
      line: 2,
      column: 10,
      macroId: "simple",
    });
    const result = await build(
      `import { simple } from "jsmacro";\nconst x = simple();`,
      { macros: { simple: simpleMacro }, cache: { enabled: false }, sourcemap: false },
      controller,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(outputAST).toBeDefined();
    expect(JSON.stringify(outputAST)).toContain("Literal");
  });

  it("steps over macro calls starting from pause-on-start", async () => {
    const controller = createDebugController({ enabled: true, pauseOnStart: true });
    const reasons: string[] = [];
    const pausedMacros: string[] = [];
    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") {
        const params = notification.params as Record<string, unknown>;
        reasons.push(String(params.reason));
        if (params.macroId) pausedMacros.push(String(params.macroId));
        if (params.reason === "start" || params.reason === "over") {
          controller.stepOver();
        }
      }
    });
    const result = await build(
      `import { one, two } from "jsmacro";\nconst a = one();\nconst b = two();`,
      {
        macros: {
          one: defineMacro({ id: "test/one", kind: "call", expand: (ctx) => ctx.ast.literal(1) }),
          two: defineMacro({ id: "test/two", kind: "call", expand: (ctx) => ctx.ast.literal(2) }),
        },
        cache: { enabled: false },
        sourcemap: false,
      },
      controller,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(reasons).toEqual(["start", "over", "over"]);
    expect(pausedMacros).toEqual(["test/one", "test/two"]);
  });

  it("steps into nested macros and steps out to the caller depth", async () => {
    const controller = createDebugController({ enabled: true });
    const events: Array<{ reason: string; macroId: string; depth: number }> = [];
    let first = true;
    controller.subscribe((notification) => {
      if (notification.method !== "jsmacro/breakpointHit") return;
      const params = notification.params as Record<string, unknown>;
      events.push({
        reason: String(params.reason),
        macroId: String(params.macroId),
        depth: Number(params.depth),
      });
      if (first) {
        first = false;
        controller.stepInto();
      } else if (params.reason === "into") {
        controller.stepOut();
      } else {
        controller.resume();
      }
    });
    controller.setBreakpoint({ file: "src/app.js", line: 2, column: 10, macroId: "outer" });
    const result = await build(
      `import { outer, inner } from "jsmacro";\nconst x = outer(inner(1));\nconst y = outer(inner(3));`,
      {
        macros: { outer: outerMacro, inner: innerMacro },
        cache: { enabled: false },
        sourcemap: false,
      },
      controller,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(events.map((event) => `${event.reason}:${event.macroId}:${event.depth}`)).toEqual([
      "breakpoint:test/outer:1",
      "into:test/inner:2",
      "out:test/outer:1",
    ]);
  });

  it("emits compile and macro lifecycle events with detailed trace data", async () => {
    const controller = createDebugController({
      enabled: true,
      level: "detailed",
      recordExpansionChain: true,
      retainIntermediateAST: true,
    });
    const notifications: DebugNotification[] = [];
    controller.subscribe((notification) => notifications.push(notification));
    const result = await build(
      `import { simple } from "jsmacro";\nconst x = simple();`,
      { macros: { simple: simpleMacro }, cache: { enabled: false }, sourcemap: false },
      controller,
    );
    const methods = notifications.map((notification) => notification.method);
    expect(methods[0]).toBe("jsmacro/compileStart");
    expect(methods).toContain("jsmacro/macroStart");
    expect(methods).toContain("jsmacro/macroEnd");
    expect(methods).toContain("jsmacro/expansionComplete");
    expect(methods[methods.length - 1]).toBe("jsmacro/compileEnd");

    const macroStart = notifications.find((n) => n.method === "jsmacro/macroStart")!;
    expect(macroStart.params).toHaveProperty("inputAST");
    const macroEnd = notifications.find((n) => n.method === "jsmacro/macroEnd")!;
    const endParams = macroEnd.params as Record<string, unknown>;
    expect(endParams).toHaveProperty("outputAST");
    expect(typeof endParams.duration).toBe("number");
    expect(typeof endParams.memory).toBe("number");
    expect(result.debug?.events).toBeGreaterThan(0);
    expect(result.debug?.trace.length).toBeGreaterThan(0);
  });

  it("returns null scope variables and evaluate errors when not paused", () => {
    const controller = createDebugController({ enabled: true });
    expect(controller.getStack()).toEqual([]);
    expect(controller.getVariables().variables).toEqual([]);
    const evaluated = controller.evaluate("1 + 1");
    expect(evaluated.error).toBeTruthy();
  });
});

describe("debug protocol params", () => {
  it("reports invalid params and unknown methods", async () => {
    const controller = createDebugController({ enabled: true });
    const protocol = new DebugProtocol(controller);
    await expect(
      protocol.handle({ jsonrpc: "2.0", id: 1, method: "jsmacro/getSourceMap", params: {} }),
    ).resolves.toMatchObject({
      error: { code: -32602 },
    });
    await expect(
      protocol.handle({ jsonrpc: "2.0", id: 2, method: "jsmacro/evaluate", params: {} }),
    ).resolves.toMatchObject({ error: { code: -32602 } });
    await expect(
      protocol.handle({
        jsonrpc: "2.0",
        id: 3,
        method: "jsmacro/setBreakpoint",
        params: { file: "a.js" },
      }),
    ).resolves.toMatchObject({ error: { code: -32602 } });
    await expect(
      protocol.handle({ jsonrpc: "2.0", id: 4, method: "jsmacro/clearBreakpoint", params: {} }),
    ).resolves.toMatchObject({ error: { code: -32602 } });
    protocol.dispose();
  });
});

describe("debug websocket frames", () => {
  it("responds to ping and close frames", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "ws-frames" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const socket = new WebSocket(server.wsUrl);
    await new Promise<void>((resolve, reject) => {
      socket.on("open", () => resolve());
      socket.on("error", reject);
    });
    let pong = false;
    socket.on("pong", () => {
      pong = true;
    });
    socket.ping();
    for (let attempt = 0; attempt < 50 && !pong; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(pong).toBe(true);
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.close();
    protocol.dispose();
  });
});

describe("debug protocol methods", () => {
  it("handles pause, step and status methods", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "methods" });
    const protocol = new DebugProtocol(controller);
    await protocol.handle({ jsonrpc: "2.0", id: 1, method: "jsmacro/pause", params: {} });
    await protocol.handle({ jsonrpc: "2.0", id: 2, method: "jsmacro/stepOver", params: {} });
    await protocol.handle({ jsonrpc: "2.0", id: 3, method: "jsmacro/stepInto", params: {} });
    await protocol.handle({ jsonrpc: "2.0", id: 4, method: "jsmacro/stepOut", params: {} });
    await protocol.handle({ jsonrpc: "2.0", id: 5, method: "jsmacro/resume", params: {} });
    protocol.dispose();
  });
});

describe("debug protocol validation", () => {
  it("handles batches, notifications, listeners and optional breakpoint fields", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "protocol-validation" });
    const protocol = new DebugProtocol(controller);
    const broken = protocol.onNotification(() => {
      throw new Error("broken listener");
    });
    controller.emit("event", {});
    expect(await protocol.handle([])).toBeUndefined();
    expect(await protocol.handle(1)).toMatchObject({ error: { code: -32600 } });
    expect(await protocol.handle({})).toBeUndefined();
    expect(await protocol.handle({ method: "jsmacro/getStatus" })).toBeUndefined();
    const breakpoint = (await protocol.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "jsmacro/setBreakpoint",
      params: {
        file: "src/app.js",
        line: 1,
        column: 2,
        condition: "true",
        macroId: "macro",
        type: "macroExpanded",
        callCount: 2,
        chainContains: ["a", 1],
        inputPattern: { kind: "call" },
      },
    })) as any;
    const cleared = (await protocol.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "jsmacro/clearBreakpoint",
      params: { id: breakpoint.result.id },
    })) as any;
    expect(cleared.result.cleared).toBe(true);
    broken();
    protocol.dispose();
  });
});

describe("debug protocol extras", () => {
  it("handles source map, variables, stack and evaluate methods", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "protocol-extras" });
    const protocol = new DebugProtocol(controller);
    await protocol.handle({ jsonrpc: "2.0", id: 1, method: "jsmacro/getStack", params: {} });
    await protocol.handle({ jsonrpc: "2.0", id: 2, method: "jsmacro/getVariables", params: {} });
    await protocol.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "jsmacro/evaluate",
      params: { expression: "1 + 2" },
    });
    await protocol.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "jsmacro/getSourceMap",
      params: { file: "missing.js" },
    });
    await protocol.handle({ jsonrpc: "2.0", id: 5, method: "jsmacro/getStatus", params: {} });
    protocol.dispose();
  });
});

describe("debug http transport", () => {
  it("serves status, options, parse errors and requests", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "http" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const base = `http://127.0.0.1:${server.port}`;

    const status = await fetch(base);
    expect(status.status).toBe(200);
    const statusBody = await status.json();
    expect(statusBody.name).toBe("jsmacro-debug");

    const options = await fetch(base, { method: "OPTIONS" });
    expect(options.status).toBe(204);

    const parseError = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad json",
    });
    expect(parseError.status).toBe(200);
    const parseBody = await parseError.json();
    expect(parseBody.error.code).toBe(-32700);

    const ok = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "jsmacro/getStatus", params: {} }),
    });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.result).toBeDefined();

    const methodNotAllowed = await fetch(base, { method: "PUT" });
    expect(methodNotAllowed.status).toBe(405);

    await server.close();
    protocol.dispose();
  });

  it("handles websocket text, close and ping frames", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "ws-text" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const socket = new WebSocket(server.wsUrl);
    await new Promise<void>((resolve, reject) => {
      socket.on("open", () => resolve());
      socket.on("error", reject);
    });
    const messages: any[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(String(data))));
    socket.send("{bad json");
    for (let attempt = 0; attempt < 50 && messages.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(messages[0].error.code).toBe(-32700);

    socket.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "jsmacro/getStatus", params: {} }));
    for (let attempt = 0; attempt < 50 && messages.length < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(messages[1].result).toBeDefined();

    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.close();
    protocol.dispose();
  });
});

describe("debug controller branches", () => {
  it("manages breakpoints and status transitions", () => {
    const controller = createDebugController({ enabled: true, sessionId: "branches" });
    const breakpoint = controller.setBreakpoint({
      file: "src/app.js",
      line: 2,
      column: 0,
      condition: "true",
    });
    expect(controller.getBreakpoints()).toHaveLength(1);
    expect(controller.clearBreakpoint(breakpoint.id)).toBe(true);
    expect(controller.clearBreakpoint("missing")).toBe(false);
    controller.clearAllBreakpoints();
    expect(controller.getBreakpoints()).toHaveLength(0);

    controller.emitCompileStart({ configFile: "jsmacro.config.js", entryFiles: ["src/app.js"] });
    controller.emitExpansionComplete({ file: "src/app.js", totalMacros: 1, duration: 1 });
    const pauseResult = controller.pause();
    expect(typeof pauseResult.paused).toBe("boolean");
    const resumeResult = controller.resume();
    expect(typeof resumeResult.resumed).toBe("boolean");
    expect(controller.stepOver().stepping).toBeDefined();
    expect(controller.stepInto().stepping).toBeDefined();
    expect(controller.stepOut().stepping).toBeDefined();
    controller.emitCompileEnd({ success: true, errorCount: 0, warningCount: 0, duration: 1 });
    const snapshot = controller.snapshot();
    expect(snapshot.enabled).toBe(true);
  });

  it("resolves source maps and missing keys", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "sourcemaps" });
    expect((await controller.getSourceMap({ file: "missing.js" })).mappings).toEqual([]);

    controller.attachSourceMap("src/app.js", "{}");
    expect((await controller.getSourceMap({ file: "src/app.js", line: 1 })).mappings).toEqual([]);

    const validMap = JSON.stringify({
      version: 3,
      sources: ["src/app.js"],
      names: [],
      mappings: "AAAA",
    });
    controller.attachSourceMap("src/app.js", validMap);
    const withLine = await controller.getSourceMap({ file: "src/app.js", line: 1, column: 0 });
    expect(withLine.mappings.length).toBeGreaterThan(0);
    const all = await controller.getSourceMap({ file: "src/app.js" });
    expect(all.mappings.length).toBeGreaterThan(0);
  });

  it("returns variables and evaluates expressions", () => {
    const controller = createDebugController({ enabled: true, sessionId: "vars" });
    const scope = controller.getVariables();
    expect(scope).toBeDefined();
    const missing = controller.getVariables("missing");
    expect(missing).toBeDefined();
    expect(controller.evaluate({ expression: "1 + 2" })).toBeDefined();
  });
});

describe("debug transport extra branches", () => {
  it("serves sse, notifications and rejects invalid upgrades", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "transport-extra" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const base = `http://127.0.0.1:${server.port}`;

    const abort = new AbortController();
    const events = await fetch(`${base}/events`, { signal: abort.signal });
    expect(events.headers.get("content-type")).toContain("text/event-stream");
    abort.abort();

    const notification = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "jsmacro/event", params: {} }),
    });
    expect(notification.status).toBe(204);

    await new Promise<void>((resolve) => {
      const socket = connect(server.port, "127.0.0.1", () => {
        socket.write(
          "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
        );
      });
      socket.on("close", () => resolve());
    });

    await server.close();
    protocol.dispose();
  });

  it("parses large websocket frames", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "ws-large" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const socket = new WebSocket(server.wsUrl);
    await new Promise<void>((resolve, reject) => {
      socket.on("open", () => resolve());
      socket.on("error", reject);
    });
    const messages: any[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(String(data))));
    const big = "x".repeat(70000);
    socket.send(
      JSON.stringify({ jsonrpc: "2.0", id: 9, method: "jsmacro/getStatus", params: { big } }),
    );
    for (let attempt = 0; attempt < 100 && messages.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(messages[0].result).toBeDefined();
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.close();
    protocol.dispose();
  });

  it("handles stdio defaults, blank lines and broken output", () => {
    const controller = createDebugController({ enabled: true, sessionId: "stdio-extra" });
    const protocol = new DebugProtocol(controller);
    const defaults = attachStdioProtocol(protocol);
    defaults.close();

    const input = new PassThrough();
    const output = new PassThrough();
    output.write = (() => {
      throw new Error("broken pipe");
    }) as any;
    const handle = attachStdioProtocol(protocol, { input, output });
    input.write("\n");
    controller.emit("event", { value: 1 });
    handle.close();
    protocol.dispose();
  });
});

describe("debug client branches", () => {
  it("rejects when the server is unavailable", async () => {
    const client = createDebugClient({ host: "127.0.0.1", port: 1, timeoutMs: 50 });
    await expect(client.request("jsmacro/getStatus")).rejects.toThrow();
  });

  it("handles empty, invalid and error responses", async () => {
    const emptyServer = createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => emptyServer.listen(0, "127.0.0.1", () => resolve()));
    const emptyPort = (emptyServer.address() as any).port;
    const emptyClient = createDebugClient({ host: "127.0.0.1", port: emptyPort, timeoutMs: 1000 });
    await expect(emptyClient.request("jsmacro/getStatus")).rejects.toThrow(/空响应/);
    emptyServer.close();

    const invalidServer = createServer((_req, res) => res.end("not json"));
    await new Promise<void>((resolve) => invalidServer.listen(0, "127.0.0.1", () => resolve()));
    const invalidPort = (invalidServer.address() as any).port;
    const invalidClient = createDebugClient({
      host: "127.0.0.1",
      port: invalidPort,
      timeoutMs: 1000,
    });
    await expect(invalidClient.request("jsmacro/getStatus")).rejects.toThrow(/非法 JSON/);
    invalidServer.close();

    const errorServer = createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } }));
    });
    await new Promise<void>((resolve) => errorServer.listen(0, "127.0.0.1", () => resolve()));
    const errorPort = (errorServer.address() as any).port;
    const errorClient = createDebugClient({ host: "127.0.0.1", port: errorPort, timeoutMs: 1000 });
    await expect(errorClient.request("jsmacro/getStatus")).rejects.toThrow("boom");
    errorServer.close();

    const missingServer = createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify([]));
    });
    await new Promise<void>((resolve) => missingServer.listen(0, "127.0.0.1", () => resolve()));
    const missingPort = (missingServer.address() as any).port;
    const missingClient = createDebugClient({
      host: "127.0.0.1",
      port: missingPort,
      timeoutMs: 1000,
    });
    await expect(missingClient.request("jsmacro/getStatus")).rejects.toThrow(/没有返回响应/);
    missingServer.close();
  });

  it("uses default client options", () => {
    const client = createDebugClient();
    expect(client.host).toBe("127.0.0.1");
    expect(client.port).toBe(9229);
  });
});

describe("debug protocol transports", () => {
  it("serves JSON-RPC over HTTP, pushes events over WebSocket and resolves source maps", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "test-session" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const client = createDebugClient({ port: server.port, timeoutMs: 5000 });

    const socket = new WebSocket(server.wsUrl);
    const wsMessages: Array<Record<string, unknown>> = [];
    socket.addEventListener("message", (event: { data: string }) => {
      wsMessages.push(JSON.parse(event.data) as Record<string, unknown>);
    });
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("WebSocket 连接失败")));
    });

    try {
      const breakpoint = (await client.request("jsmacro/setBreakpoint", {
        file: "src/app.js",
        line: 2,
        column: 10,
        macroId: "simple",
      })) as { id: string; hitCount: number };
      expect(breakpoint.id).toBe("bp-1");
      expect(breakpoint.hitCount).toBe(0);

      const breakpoints = (await client.request("jsmacro/getBreakpoints")) as {
        breakpoints: unknown[];
      };
      expect(breakpoints.breakpoints).toHaveLength(1);

      const hitPromise = waitForNotification(controller, "jsmacro/breakpointHit");
      const compilePromise = build(
        `import { simple } from "jsmacro";\nconst x = simple();`,
        { macros: { simple: simpleMacro }, cache: { enabled: false }, sourcemap: true },
        controller,
      );
      await hitPromise;

      const stack = (await client.request("jsmacro/getStack")) as {
        stack: DebugStackFrame[];
        paused: boolean;
      };
      expect(stack.paused).toBe(true);
      expect(stack.stack[0]!.macroId).toBe("test/simple");

      const variables = (await client.request("jsmacro/getVariables", {
        scopeId: stack.stack[0]!.scopeId,
      })) as { scopeId: string; variables: DebugVariable[] };
      expect(variables.scopeId).toBe(stack.stack[0]!.scopeId);
      expect(variables.variables.length).toBeGreaterThan(0);

      const evaluated = (await client.request("jsmacro/evaluate", {
        expression: "macroId",
      })) as { value: unknown };
      expect(evaluated.value).toBe("test/simple");

      const status = (await client.request("jsmacro/getStatus")) as {
        sessionId: string;
        paused: boolean;
      };
      expect(status.sessionId).toBe("test-session");
      expect(status.paused).toBe(true);

      // Wait until the WebSocket received the breakpointHit broadcast.
      for (
        let attempt = 0;
        attempt < 50 && !wsMessages.some((m) => m.method === "jsmacro/breakpointHit");
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(wsMessages.some((m) => m.method === "jsmacro/breakpointHit")).toBe(true);

      // Send resume over WebSocket as well.
      socket.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "jsmacro/resume" }));
      for (let attempt = 0; attempt < 50 && !wsMessages.some((m) => m.id === 7); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const resumeResponse = wsMessages.find((message) => message.id === 7);
      expect(resumeResponse?.result).toEqual({ resumed: true });

      const result = await compilePromise;
      expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
      expect(result.files[0]!.code).toContain("7");

      for (
        let attempt = 0;
        attempt < 50 && !wsMessages.some((m) => m.method === "jsmacro/compileEnd");
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(wsMessages.some((m) => m.method === "jsmacro/compileStart")).toBe(true);
      expect(wsMessages.some((m) => m.method === "jsmacro/compileEnd")).toBe(true);

      const allMappings = (await client.request("jsmacro/getSourceMap", {
        file: "src/app.js",
      })) as { mappings: Array<Record<string, number | string>> };
      expect(allMappings.mappings.length).toBeGreaterThan(0);
      const first = allMappings.mappings[0]!;
      const located = (await client.request("jsmacro/getSourceMap", {
        file: "src/app.js",
        line: Number(first.generatedLine),
        column: Number(first.generatedColumn),
      })) as { mappings: Array<Record<string, number | string>> };
      expect(located.mappings.length).toBeGreaterThan(0);
      expect(located.mappings[0]!.originalLine).toBeGreaterThanOrEqual(1);

      const cleared = (await client.request("jsmacro/clearBreakpoint", {
        breakpointId: breakpoint.id,
      })) as { cleared: boolean };
      expect(cleared.cleared).toBe(true);

      await expect(client.request("jsmacro/unknownMethod")).rejects.toThrow(/未知的调试方法/);
    } finally {
      socket.close();
      await server.close();
      protocol.dispose();
    }
  });

  it("handles batch requests, parse errors and stdio transport", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "stdio-session" });
    const protocol = new DebugProtocol(controller);
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) if (part.trim()) lines.push(part);
    });
    const stdio = attachStdioProtocol(protocol, { input, output });
    const waitForLine = async (count: number): Promise<Record<string, unknown>> => {
      for (let attempt = 0; attempt < 100 && lines.length < count; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return JSON.parse(lines[count - 1]!) as Record<string, unknown>;
    };

    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "jsmacro/setBreakpoint",
        params: { file: "src/app.js", line: 1 },
      })}\n`,
    );
    const first = await waitForLine(1);
    expect((first.result as { id: string }).id).toBe("bp-1");

    input.write("{broken json\n");
    const second = await waitForLine(2);
    expect((second.error as { code: number }).code).toBe(-32700);

    input.write(
      `${JSON.stringify([
        { jsonrpc: "2.0", id: 2, method: "jsmacro/getBreakpoints" },
        { jsonrpc: "2.0", id: 3, method: "jsmacro/getStack" },
      ])}\n`,
    );
    const third = await waitForLine(3);
    const batch = third as unknown as Array<{ id: number; result: unknown }>;
    expect(Array.isArray(batch)).toBe(true);
    expect(batch.map((item) => item.id)).toEqual([2, 3]);

    input.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "jsmacro/getStatus",
      })}\n`,
    );
    const fourth = await waitForLine(4);
    expect((fourth.result as { sessionId: string }).sessionId).toBe("stdio-session");

    stdio.close();
    protocol.dispose();
  });
});
