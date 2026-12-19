import { PassThrough } from "node:stream";
import WebSocket from "ws";
import { describe, expect, it } from "vitest";
import {
  attachStdioProtocol,
  createDebugController,
  DebugProtocol,
  startDebugServer,
} from "@jsmacro/core";

const span = { sourceId: "app.js", start: 0, end: 0, line: 1, column: 0 };
const identity = { package: "p", name: "macro", version: "1.0.0", id: "p/macro" };
const scope = { id: "s1", kind: "program", bindings: new Set<string>() };
function node(type: string, extra: Record<string, unknown> = {}): any {
  return {
    type,
    span,
    context: "expression",
    origin: { kind: "synthetic", macroId: "p/macro" },
    ...extra,
  };
}
function makeCall(overrides: Record<string, unknown> = {}): any {
  const inputNode = node("Identifier", { name: "x" });
  return {
    callId: "c1",
    macroId: "p/macro",
    macro: { id: "p/macro", kind: "call", expand: () => undefined },
    identity,
    node: inputNode,
    input: {
      kind: "call",
      node: inputNode,
      span,
      macro: identity,
      scope,
      callee: node("Identifier", { name: "macro" }),
      arguments: [node("Literal", { value: 1 }), node("Literal", { value: 2 })],
      values: [1, 2],
      tagged: { quasis: [] },
      nested: { a: 1 },
      "bad-key": true,
    },
    span,
    scope,
    chain: ["p/macro"],
    ...overrides,
  };
}

function waitFor<T>(fn: () => T | undefined, timeout = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const value = fn();
      if (value !== undefined) return resolve(value);
      if (Date.now() - started > timeout) return reject(new Error("timeout"));
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe("debug controller extra coverage", () => {
  it("handles pause requests, array outputs, missing frames and evaluate edge cases", async () => {
    const controller = createDebugController({ enabled: true, recordExpansionChain: true });
    await controller.waitForStart();
    controller.emitCompileStart({});
    expect(controller.pause()).toEqual({ paused: false, pending: true });

    const hits: any[] = [];
    let pausedController: any;
    controller.subscribe((notification) => {
      if (notification.method !== "jsmacro/breakpointHit") return;
      hits.push(notification.params);
      if (pausedController) {
        expect(pausedController.pause()).toEqual({ paused: true, pending: false });
        pausedController = undefined;
      }
      controller.resume();
    });

    const call = makeCall({ identity: undefined });
    call.input = { ...call.input, identity: undefined };
    await controller.beforeExpand(call, 1);
    expect(hits.length).toBe(1);
    expect(hits[0].reason).toBe("pause");
    expect(hits[0].breakpointId).toBeNull();
    expect(controller.getStack()[0]).toMatchObject({ macroName: undefined, package: undefined });

    // Evaluate with an explicit scope id while paused.
    let scopeId = "";
    controller.subscribe(() => {});
    controller.setBreakpoint({ file: "app.js", line: 1, condition: "true" });
    const onHit = (notification: any) => {
      if (notification.method !== "jsmacro/breakpointHit") return;
      scopeId = controller.getStack()[0]!.scopeId;
      expect(controller.evaluate("1 + 1", scopeId).value).toBe(2);
      expect(controller.evaluate("'a' + 'b'", "missing").value).toBe("ab");
      expect(controller.evaluate("(() => { throw 'x'; })()").error).toBe("x");
      controller.resume();
    };
    const unsubscribe = controller.subscribe(onHit);
    await controller.beforeExpand(makeCall(), 0);
    unsubscribe();
    expect(scopeId).not.toBe("");

    // Step commands while paused exercise the waiter-released branches.
    controller.clearAllBreakpoints();
    const hits2: string[] = [];
    const unsub2 = controller.subscribe((notification) => {
      if (notification.method !== "jsmacro/breakpointHit") return;
      hits2.push(String(notification.params?.reason));
      if (hits2.length === 1) controller.stepOut();
      else controller.resume();
    });
    controller.setBreakpoint({ file: "app.js", line: 1, macroId: "p/macro" });
    await controller.beforeExpand(makeCall(), 0);
    await controller.afterExpand(makeCall(), 0, [node("Literal", { value: 1 })]);
    unsub2();

    const unknown = makeCall({ callId: "unknown", identity: undefined });
    controller.emitMacroEnd(unknown, 0, [node("Literal", { value: 1 })], 3);
    controller.afterExpand(unknown, 0, node("Literal", { value: 2 }));
    controller.leaveCall(unknown);
    controller.resume();
    controller.emitCompileEnd({ success: true, errorCount: 0, warningCount: 0 });

    const arrayInput = makeCall({
      callId: "array-input",
      input: { node: node("Identifier", { name: "z" }), args: [node("Literal", { value: 1 })] },
    });
    await controller.beforeExpand(arrayInput, 0);
    expect(controller.getVariables().variables.some((v) => v.name === "args")).toBe(true);
    controller.leaveCall(arrayInput);
  });

  it("matches breakpoint path variants and source map suffix variants", async () => {
    const controller = createDebugController({ enabled: true });
    const validMap = JSON.stringify({
      version: 3,
      sources: ["app.js"],
      names: ["x"],
      mappings: "AAAA",
    });
    controller.attachSourceMap("app.js", validMap);
    const byReverse = await controller.getSourceMap({ file: "src/app.js", line: 1, column: 0 });
    expect(byReverse.file).toBe("app.js");
    expect((await controller.getSourceMap({ file: "src/app.js", line: 9 })).mappings).toEqual([]);
    controller.attachSourceMap("src/other.js", validMap);
    expect((await controller.getSourceMap({ file: "other.js" })).mappings.length).toBeGreaterThan(
      0,
    );
    expect(
      (await controller.getSourceMap({ file: "src\\other.js", line: 1, column: 0 })).mappings
        .length,
    ).toBeGreaterThan(0);

    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") controller.resume();
    });
    const written = controller.setBreakpoint({ file: "src\\app.js", line: 1, column: 0 });
    await controller.beforeExpand(makeCall(), 0);
    expect(written.hitCount).toBe(1);

    controller.clearAllBreakpoints();
    const reverse = controller.setBreakpoint({ file: "src/app.js", line: 1, macroId: "macro" });
    await controller.beforeExpand(makeCall(), 0);
    expect(reverse.hitCount).toBe(1);
  });
});

describe("debug protocol extra coverage", () => {
  it("handles notifications that fail, startDebug branches and non-record params", async () => {
    const controller = createDebugController({ enabled: true });
    const protocol = new DebugProtocol(controller);
    expect(await protocol.handle({ method: "jsmacro/unknown" })).toBeUndefined();
    expect(
      await protocol.handle({ jsonrpc: "2.0", id: 1, method: "jsmacro/getStatus", params: [] }),
    ).toMatchObject({
      id: 1,
    });
    const idle = (await protocol.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "jsmacro/startDebug",
      params: {},
    })) as any;
    expect(idle.result.started).toBe(false);
    expect(idle.result.error).toBeDefined();

    const withHandler = new DebugProtocol(controller, { onStartDebug: async () => undefined });
    const started = (await withHandler.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "jsmacro/startDebug",
      params: { configFile: "c.js", entryFile: "a.js" },
    })) as any;
    expect(started.result.started).toBe(true);

    controller.emitCompileStart({});
    const running = (await withHandler.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "jsmacro/startDebug",
    })) as any;
    expect(running.result.started).toBe(true);
    protocol.dispose();
    withHandler.dispose();
  });
});

describe("debug transport extra coverage", () => {
  it("ignores binary and notification frames over websocket", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "ws-binary" });
    const protocol = new DebugProtocol(controller);
    const server = await startDebugServer(protocol, { port: 0 });
    const socket = new WebSocket(server.wsUrl);
    await new Promise<void>((resolve, reject) => {
      socket.on("open", () => resolve());
      socket.on("error", reject);
    });
    const messages: any[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(String(data))));
    socket.send(Buffer.from([1, 2, 3]));
    socket.send(Buffer.from("hello"));
    socket.send(JSON.stringify({ jsonrpc: "2.0", method: "jsmacro/event", params: {} }));
    socket.send(
      JSON.stringify({ jsonrpc: "2.0", id: 10, method: "jsmacro/getStatus", params: {} }),
    );
    await waitFor(() => (messages.length > 0 ? messages : undefined));
    expect(messages[0].id).toBe(10);
    socket.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await server.close();
    protocol.dispose();
  });

  it("writes nothing for stdio notifications", async () => {
    const controller = createDebugController({ enabled: true, sessionId: "stdio-note" });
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
    const handle = attachStdioProtocol(protocol, { input, output });
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "jsmacro/event", params: {} }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "jsmacro/getStatus" }) + "\n");
    await waitFor(() => (lines.length > 0 ? lines : undefined));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).id).toBe(1);
    handle.close();
    protocol.dispose();
  });
});
