import { describe, expect, it } from "vitest";
import {
  createDebugController,
  describeDebugNode,
  toAstSnapshot,
  toSerializable,
} from "@jsmacro/core";

const span = { sourceId: "src/app.js", start: 0, end: 0, line: 1, column: 0 };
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
  const input = {
    kind: "call",
    node: inputNode,
    span,
    macro: identity,
    scope,
    callee: node("Identifier", { name: "macro" }),
    arguments: [node("Literal", { value: 1 }), "raw", 3],
    values: [1, 2],
    tagged: { quasis: [] },
    nested: { a: 1 },
    "bad-key": true,
  };
  return {
    callId: "c1",
    macroId: "p/macro",
    macro: { id: "p/macro", kind: "call", expand: () => undefined },
    identity,
    node: inputNode,
    input,
    span,
    scope,
    chain: ["p/macro"],
    ...overrides,
  };
}

describe("debug controller helpers", () => {
  it("describes debug nodes across types", () => {
    expect(describeDebugNode(null as any)).toBeNull();
    expect(describeDebugNode(node("Identifier", { name: "a" }), 7)).toBe("Identifier");
    expect(describeDebugNode(node("Identifier", { name: "a" }))).toBe("a");
    expect(describeDebugNode(node("PrivateIdentifier", { name: "x" }))).toBe("#x");
    expect(describeDebugNode(node("Literal", { value: 5n }))).toBe("5n");
    expect(describeDebugNode(node("ThisExpression"))).toBe("this");
    expect(
      describeDebugNode(
        node("ArrayExpression", { elements: [node("Literal", { value: 1 }), null] }),
      ),
    ).toEqual([1, null]);
    expect(
      describeDebugNode(
        node("ObjectExpression", {
          properties: [
            node("SpreadElement"),
            node("Property", {
              key: node("Identifier", { name: "a" }),
              value: node("Literal", { value: 1 }),
            }),
            node("Property", {
              key: node("Literal", { value: "b" }),
              value: node("Literal", { value: 2 }),
            }),
            node("Property", {
              key: node("Other", { name: "c" }),
              value: node("Literal", { value: 3 }),
            }),
          ],
        }),
      ),
    ).toEqual({ a: 1, b: 2, Other: 3 });
    expect(
      describeDebugNode(
        node("CallExpression", {
          callee: node("Identifier", { name: "f" }),
          arguments: [node("Literal", { value: 1 })],
        }),
      ),
    ).toEqual({ callee: "f", arguments: [1] });
    expect(
      describeDebugNode(
        node("CallExpression", {
          callee: node("MemberExpression", {
            object: node("Identifier", { name: "o" }),
            property: node("Identifier", { name: "p" }),
          }),
          arguments: [],
        }),
      ),
    ).toEqual({ callee: "o.p", arguments: [] });
    expect(describeDebugNode(node("CallExpression", { arguments: [] }))).toEqual({
      callee: null,
      arguments: [],
    });
    expect(
      describeDebugNode(
        node("TemplateLiteral", {
          quasis: [{ value: { raw: "a" } }, { value: {} }],
          expressions: [node("Literal", { value: 1 })],
        }),
      ),
    ).toEqual({ quasis: ["a", ""], expressions: [1] });
    expect(
      describeDebugNode(
        node("MemberExpression", {
          object: node("Identifier", { name: "o" }),
          property: node("Identifier", { name: "p" }),
        }),
      ),
    ).toBe("o.p");
    expect(describeDebugNode(node("MemberExpression"))).toBe(".");
    expect(describeDebugNode(node("Unknown"))).toBe("Unknown");
  });

  it("serializes arbitrary values", () => {
    expect(toSerializable(null)).toBeNull();
    expect(toSerializable(undefined)).toBeNull();
    expect(toSerializable("a")).toBe("a");
    expect(toSerializable(true)).toBe(true);
    expect(toSerializable(1)).toBe(1);
    expect(toSerializable(Infinity)).toBe("Infinity");
    expect(toSerializable(2n)).toBe("2n");
    const named = function named() {};
    const anonymous = function () {};
    expect(toSerializable(named)).toContain("[Function");
    expect(toSerializable(anonymous)).toContain("[Function");
    expect(toSerializable(Symbol("s"))).toBe("Symbol(s)");
    expect(toSerializable({}, 9)).toBe("[MaxDepth]");
    expect(toSerializable(node("Identifier", { name: "a" }))).toBe("a");
    expect(toSerializable(new Date("2020-01-01T00:00:00.000Z"))).toBe("2020-01-01T00:00:00.000Z");
    expect(toSerializable(/a/g)).toBe("/a/g");
    expect(toSerializable(new Set([1]))).toEqual([1]);
    expect(toSerializable(new Map([["a", 1]]))).toEqual({ a: 1 });
    const cyclic: any = { a: 1 };
    cyclic.self = cyclic;
    expect(toSerializable(cyclic)).toEqual({ a: 1, self: "[Circular]" });
    expect(toSerializable([1, 2])).toEqual([1, 2]);
    expect(toSerializable({ loc: "x", keep: 1 })).toEqual({ keep: 1 });
  });

  it("snapshots AST values", () => {
    expect(toAstSnapshot(null)).toBeNull();
    expect(toAstSnapshot(undefined)).toBeNull();
    expect(toAstSnapshot(2n)).toBe("2n");
    expect(toAstSnapshot(1)).toBe(1);
    expect(toAstSnapshot({}, 41)).toBe("[MaxDepth]");
    expect(toAstSnapshot([1])).toEqual([1]);
    expect(toAstSnapshot(new Set([1]))).toEqual([1]);
    expect(toAstSnapshot(new Map([["a", 1]]))).toEqual({ a: 1 });
    expect(toAstSnapshot({ loc: "x", fn: () => 1, keep: { a: 1 } })).toEqual({ keep: { a: 1 } });
  });
});

describe("debug controller lifecycle", () => {
  it("supports subscriptions, options, status and start pause", async () => {
    const controller = createDebugController({
      enabled: true,
      level: "detailed",
      retainIntermediateAST: true,
      pauseOnStart: true,
      recordExpansionChain: false,
    });
    expect(controller.options.pauseOnStart).toBe(true);
    const events: string[] = [];
    const unsubscribe = controller.subscribe((notification) => events.push(notification.method));
    const broken = controller.subscribe(() => {
      throw new Error("broken");
    });
    controller.emit("jsmacro/custom", { value: 1 });
    controller.emit("custom2", { value: 2 });
    expect(events).toEqual(["jsmacro/custom", "jsmacro/custom2"]);
    unsubscribe();
    broken();

    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") {
        controller.stepOver();
      }
    });
    await controller.waitForStart({});
    expect(controller.getStatus().running).toBe(false);

    controller.emitCompileStart({});
    const pending = controller.pause();
    expect(pending).toEqual({ paused: false, pending: true });
    controller.resume();
    controller.emitCompileEnd({ success: true, errorCount: 0, warningCount: 0 });
    controller.emitExpansionComplete({ file: "src/app.js", totalMacros: 1, duration: 1 });
    expect(controller.getStatus().paused).toBe(false);
  });

  it("handles steps, stacks, variables and evaluation", async () => {
    const controller = createDebugController({ enabled: true });
    expect(controller.pause()).toEqual({ paused: false, pending: false });
    expect(controller.stepOver().paused).toBe(false);
    expect(controller.stepInto().paused).toBe(false);
    expect(controller.stepOut().paused).toBe(false);
    expect(controller.getVariables()).toEqual({ scopeId: "", callId: "", variables: [] });
    expect(controller.getVariables("missing").variables).toEqual([]);
    expect(controller.evaluate("1 + 1").error).toBeDefined();

    const call = makeCall();
    await controller.beforeExpand(call, 0);
    expect(controller.getStack()).toHaveLength(1);
    const vars = controller.getVariables();
    expect(vars.variables.some((variable) => variable.name === "arguments")).toBe(true);
    expect(vars.variables.some((variable) => variable.name === "values")).toBe(true);
    expect(vars.variables.some((variable) => variable.name === "tagged")).toBe(true);
    expect(vars.variables.some((variable) => variable.name === "nested")).toBe(true);
    expect(controller.evaluate("macroId").value).toBe("p/macro");
    expect(controller.evaluate("(() => { throw new Error('bad') })()").error).toContain("bad");
    expect(controller.evaluate("1 + 1", "missing").value).toBe(2);
    await controller.afterExpand(call, 0, node("Literal", { value: 1 }));
    controller.emitMacroEnd(call, 0, node("Literal", { value: 1 }), 5);
    controller.emitMacroError(call, 0, new Error("boom"));
    controller.emitMacroError(call, 0, "string error");
    controller.emitMacroError(call, 0, 42);
    controller.leaveCall(call);
    controller.leaveCall(call);
    expect(controller.getStack()).toHaveLength(0);
    expect(controller.snapshot().level).toBe("normal");
  });

  it("handles source maps with and without mappings", async () => {
    const controller = createDebugController({ enabled: true });
    controller.attachSourceMap("src/app.js", "{}");
    expect((await controller.getSourceMap({ file: "app.js" })).mappings).toEqual([]);
    const validMap = JSON.stringify({
      version: 3,
      sources: ["src/app.js"],
      names: ["x"],
      mappings: "AAAA",
    });
    controller.attachSourceMap("src/app.js", validMap);
    const withLine = await controller.getSourceMap({ file: "app.js", line: 1, column: 0 });
    expect(withLine.mappings.length).toBeGreaterThan(0);
    const all = await controller.getSourceMap({ file: "app.js" });
    expect(all.mappings.length).toBeGreaterThan(0);
  });

  it("matches breakpoint filters and records traces", async () => {
    const controller = createDebugController({
      enabled: true,
      recordExpansionChain: false,
      level: "normal",
    });
    controller.subscribe((notification) => {
      if (notification.method === "jsmacro/breakpointHit") controller.resume();
    });
    const call = makeCall();
    controller.setBreakpoint({ file: "other.js", line: 1 });
    controller.setBreakpoint({ file: "src/app.js", line: 2 });
    controller.setBreakpoint({ file: "src/app.js", line: 1, column: 5 });
    controller.setBreakpoint({ file: "src/app.js", line: 1, macroId: "other" });
    controller.setBreakpoint({ file: "src/app.js", line: 1, callCount: 9 });
    controller.setBreakpoint({ file: "src/app.js", line: 1, chainContains: ["other"] });
    controller.setBreakpoint({ file: "src/app.js", line: 1, inputPattern: { kind: "no" } });
    controller.setBreakpoint({ file: "src/app.js", line: 1, condition: "invalid syntax (" });
    await controller.beforeExpand(call, 0);
    expect(controller.getStack()).toHaveLength(1);

    const matching = controller.setBreakpoint({
      file: "app.js",
      line: 1,
      column: 1,
      macroId: "macro",
      callCount: 2,
      chainContains: ["p/macro"],
      inputPattern: { kind: "call" },
      condition: "callCount === 2",
    });
    await controller.beforeExpand(call, 0);
    expect(matching.hitCount).toBe(1);

    const expanded = controller.setBreakpoint({
      type: "macroExpanded",
      file: "src/app.js",
      line: 1,
      condition: "true",
    });
    await controller.afterExpand(call, 0, node("Literal", { value: 1 }));
    expect(expanded.hitCount).toBe(1);

    controller.setBreakpoint({
      type: "macroExpanded",
      file: "src/app.js",
      line: 1,
      condition: "false",
    });
    await controller.afterExpand(call, 0, node("Literal", { value: 1 }));
    // recordExpansionChain=false keeps only breakpointHit entries
    expect(controller.snapshot().trace.every((entry) => entry.kind === "breakpointHit")).toBe(true);
  });
});
