import { describe, expect, it } from "vitest";
import {
  normalizeOutput,
  validateNoResidualMacros,
  Validator,
} from "../packages/core/src/compiler/validation.js";
import type { ASTNode, MacroCall } from "../packages/core/src/types/index.js";

const span = { sourceId: "a.js", start: 0, end: 0, line: 1, column: 0 };
function node(type: string, extra: Record<string, unknown> = {}): any {
  return {
    type,
    span,
    context: "expression",
    origin: { kind: "synthetic", macroId: "m" },
    ...extra,
  };
}
function makeCall(overrides: Record<string, unknown> = {}): MacroCall {
  return {
    callId: "c1",
    macroId: "m",
    macro: { id: "m", kind: "call", expand: () => undefined },
    identity: { package: "p", name: "m", version: "1.0.0", id: "p/m" },
    node: node("CallExpression"),
    input: { arguments: [] },
    span,
    scope: { id: "s", kind: "program", bindings: new Set() },
    chain: [],
    ...overrides,
  } as unknown as MacroCall;
}

function diagnosticsCollector() {
  const items: Array<{ code: string; message: string }> = [];
  return {
    items,
    report(d: { code: string; message: string }) {
      items.push({ code: d.code, message: d.message });
    },
  };
}

const env = {
  config: { aliases: [], macros: {} },
  nodeTypes: new Set<string>(),
  meta: { keys: () => [] },
} as never;

describe("output normalization and validation", () => {
  it("normalizes all output shapes", () => {
    expect(normalizeOutput([] as never)).toEqual({ ast: [], artifacts: [] });
    expect(normalizeOutput(node("Literal", { value: 1 }) as ASTNode)).toEqual({
      ast: [node("Literal", { value: 1 })],
      artifacts: [],
    });
    expect(normalizeOutput({ ast: undefined } as never)).toEqual({ ast: [], artifacts: [] });
    expect(normalizeOutput({ ast: node("Literal", { value: 1 }) } as never).ast).toHaveLength(1);
    expect(
      normalizeOutput({
        ast: [node("Literal", { value: 1 })],
        artifacts: [{ path: "x", content: "y", origin: { kind: "synthetic", macroId: "m" } }],
      } as never).artifacts,
    ).toHaveLength(1);
    expect(normalizeOutput(null as never)).toEqual({ ast: [], artifacts: [] });
  });

  it("rejects wrong output kinds, unknown nodes and invalid synthetic positions", () => {
    const validator = new Validator(env);
    const diag = diagnosticsCollector();
    const declarationCall = makeCall({
      macro: { id: "m", kind: "declaration", expand: () => undefined },
    });
    expect(validator.validate({ ast: [], artifacts: [] }, declarationCall, diag as never)).toBe(
      false,
    );
    expect(diag.items.some((d) => d.code === "JS0301")).toBe(true);

    const call = makeCall();
    expect(
      validator.validate(
        { ast: [node("Literal", { value: 1 }), node("Literal", { value: 2 })], artifacts: [] },
        call,
        diag as never,
      ),
    ).toBe(false);
    expect(diag.items.some((d) => d.code === "JS0300")).toBe(true);

    expect(
      validator.validate(
        { ast: [node("Literal", { value: 1, context: "statement" })], artifacts: [] },
        call,
        diag as never,
      ),
    ).toBe(false);

    expect(
      validator.validate(
        { ast: [node("UnknownType", { context: "expression" })], artifacts: [] },
        call,
        diag as never,
      ),
    ).toBe(false);
    expect(diag.items.some((d) => d.code === "JS0302")).toBe(true);

    const registeredEnv = { ...env, nodeTypes: new Set(["UnknownType"]) } as never;
    expect(
      new Validator(registeredEnv).validate(
        { ast: [node("UnknownType", { context: "expression" })], artifacts: [] },
        call,
        diagnosticsCollector() as never,
      ),
    ).toBe(true);
  });

  it("reports unsafe transformations and duplicated side effects", () => {
    const validator = new Validator(env, ["allowed"]);
    const diag = diagnosticsCollector();
    const call = makeCall({
      input: { arguments: [node("CallExpression", { callee: node("Identifier", { name: "f" }) })] },
    });
    const side = () => node("CallExpression", { callee: node("Identifier", { name: "f" }) });
    expect(
      validator.validate(
        { ast: [node("ArrayExpression", { elements: [side(), side()] })], artifacts: [] },
        call,
        diag as never,
      ),
    ).toBe(false);
    expect(diag.items.some((d) => d.code === "JS0500")).toBe(true);

    const unsafeDiag = diagnosticsCollector();
    const unsafe = node("ArrayExpression", {
      elements: [],
      metadata: { unsafe: true },
    });
    expect(
      validator.validate({ ast: [unsafe], artifacts: [] }, makeCall(), unsafeDiag as never),
    ).toBe(false);
    expect(unsafeDiag.items.some((d) => d.code === "JS0502")).toBe(true);
  });

  it("checks identifier hygiene and property positions", () => {
    const validator = new Validator(env, ["allowed"]);
    const diag = diagnosticsCollector();
    const unbound = node("ArrayExpression", {
      elements: [node("Identifier", { name: "missing" })],
    });
    expect(validator.validate({ ast: [unbound], artifacts: [] }, makeCall(), diag as never)).toBe(
      false,
    );
    expect(diag.items.some((d) => d.code === "JS0501")).toBe(true);

    // Bound through var, function, class, params and catch clause.
    const boundAst = node("ArrowFunctionExpression", {
      params: [node("Identifier", { name: "p" })],
      body: node("BlockStatement", {
        body: [
          node("VariableDeclaration", {
            kind: "const",
            context: "statement",
            declarations: [
              node("VariableDeclarator", {
                id: node("Identifier", { name: "v" }),
                init: node("Literal", { value: 1 }),
                context: "declaration",
              }),
            ],
          }),
          node("FunctionDeclaration", {
            id: node("Identifier", { name: "fn" }),
            params: [],
            body: node("BlockStatement", { body: [] }),
            context: "statement",
          }),
          node("ClassDeclaration", {
            id: node("Identifier", { name: "Cls" }),
            body: node("ClassBody", { body: [] }),
            context: "statement",
          }),
          node("TryStatement", {
            block: node("BlockStatement", { body: [] }),
            handler: node("CatchClause", {
              param: node("Identifier", { name: "e" }),
              body: node("BlockStatement", { body: [] }),
            }),
          }),
          node("ExpressionStatement", {
            expression: node("ArrayExpression", {
              elements: [
                node("Identifier", { name: "p" }),
                node("Identifier", { name: "v" }),
                node("Identifier", { name: "fn" }),
                node("Identifier", { name: "Cls" }),
                node("Identifier", { name: "e" }),
                node("Identifier", { name: "allowed" }),
                node("Identifier", { name: "Math" }),
              ],
            }),
          }),
        ],
      }),
    });
    const boundDiag = diagnosticsCollector();
    const boundOk = validator.validate(
      { ast: [boundAst], artifacts: [] },
      makeCall(),
      boundDiag as never,
    );
    expect(boundOk, JSON.stringify(boundDiag.items)).toBe(true);

    // Property keys, member properties and JSX attributes are exempt from binding checks.
    const propertyAst = node("ArrayExpression", {
      elements: [
        node("ObjectExpression", {
          properties: [
            node("Property", {
              key: node("Identifier", { name: "key" }),
              value: node("Literal", { value: 1 }),
              computed: false,
            }),
          ],
        }),
        node("MemberExpression", {
          object: node("Literal", { value: 1 }),
          property: node("Identifier", { name: "prop" }),
          computed: false,
        }),
        node("JSXAttribute", {
          name: node("Identifier", { name: "attr" }),
          value: null,
        }),
      ],
    });
    const propDiag = diagnosticsCollector();
    expect(
      validator.validate({ ast: [propertyAst], artifacts: [] }, makeCall(), propDiag as never),
    ).toBe(true);
    expect(propDiag.items).toEqual([]);

    // Import declarations introduce their own bindings.
    const importDiag = diagnosticsCollector();
    const importAst = node("ImportDeclaration", {
      context: "statement",
      specifiers: [node("ImportDefaultSpecifier", { local: node("Identifier", { name: "imp" }) })],
      source: node("Literal", { value: "x" }),
    });
    const declarationCall = makeCall({
      macro: { id: "m", kind: "declaration", expand: () => undefined },
    });
    expect(
      new Validator(env, []).validate(
        { ast: [importAst], artifacts: [] },
        declarationCall,
        importDiag as never,
      ),
    ).toBe(true);
    expect(importDiag.items).toEqual([]);
  });

  it("rejects synthetic nodes mapped only to file start", () => {
    const validator = new Validator(env);
    const diag = diagnosticsCollector();
    const call = makeCall({ span: { ...span, line: 3 } });
    const output = node("Literal", {
      value: 1,
      span: { sourceId: "a.js", start: 0, end: 0, line: 1, column: 0 },
    });
    expect(validator.validate({ ast: [output], artifacts: [] }, call, diag as never)).toBe(false);
    expect(diag.items.some((d) => d.code === "JS0600")).toBe(true);

    const fineDiag = diagnosticsCollector();
    const fine = node("Literal", { value: 1, span: { ...span, line: 3, column: 2 } });
    expect(validator.validate({ ast: [fine], artifacts: [] }, call, fineDiag as never)).toBe(true);
  });

  it("detects residual macro imports and binding references", () => {
    const diag = diagnosticsCollector();
    const importNode = node("ImportDeclaration", {
      specifiers: [],
      source: node("Literal", { value: "jsmacro" }),
    });
    const program = node("Program", { body: [importNode, node("Identifier", { name: "m" })] });
    expect(
      validateNoResidualMacros(
        program,
        new Set([importNode]),
        new Set(["m"]),
        diag as never,
        "a.js",
      ),
    ).toBe(false);
    expect(diag.items.filter((d) => d.code === "JS0601")).toHaveLength(2);

    const clean = node("Program", { body: [node("Literal", { value: 1 })] });
    expect(
      validateNoResidualMacros(
        clean,
        new Set(),
        new Set(),
        diagnosticsCollector() as never,
        "a.js",
      ),
    ).toBe(true);
  });
});
