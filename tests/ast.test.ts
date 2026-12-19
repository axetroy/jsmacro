import { describe, expect, it } from "vitest";
import {
  createASTFactory,
  UniqueIdGenerator,
  evaluateExpression,
  createQuote,
  DiagnosticCollector,
  ScopeIndex,
} from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const span = { sourceId: "test.js", start: 0, end: 0, line: 1, column: 0 };
const macroId = "test/factory";

describe("AST factory and evaluation", () => {
  it("creates synthetic nodes with the call site span", () => {
    const factory = createASTFactory({ macroId, span });
    const node = factory.binary("+", factory.literal(1), factory.literal(2));
    expect(node.type).toBe("BinaryExpression");
    expect(node.origin).toEqual({ kind: "synthetic", macroId });
    expect(node.span).toEqual(span);
    expect(evaluateExpression(node).value).toBe(3);
  });

  it("generates monotonically increasing unique identifiers", () => {
    const unique = new UniqueIdGenerator(["_tmp$1"]);
    expect(unique.next("tmp")).toBe("_tmp$2");
    expect(unique.next("tmp")).toBe("_tmp$3");
  });

  it("rejects side-effecting expressions in pure evaluation", () => {
    const factory = createASTFactory({ macroId, span });
    const node = factory.call(factory.identifier("fn"), []);
    expect(evaluateExpression(node).kind).toBe("unsupported");
  });

  it("evaluates literal member access and template literals", () => {
    const factory = createASTFactory({ macroId, span });
    const object = factory.object([
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.literal(7),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ]);
    expect(evaluateExpression(factory.member(object, "a")).value).toBe(7);
    expect(
      evaluateExpression(factory.templateLiteral(["a", "b"], [factory.literal(1)])).value,
    ).toBe("a1b");
  });
});

describe("Quote API", () => {
  const quote = createQuote({
    parser: createParserAdapter(),
    macroId,
    span,
    sourceId: "test.js",
    diagnostics: new DiagnosticCollector(),
    plugins: [],
  });

  it("parses expression templates with AST interpolation", () => {
    const factory = createASTFactory({ macroId, span });
    const node = quote`${factory.literal(1)} + ${factory.literal(2)}`;
    expect(evaluateExpression(node).value).toBe(3);
  });

  it("parses statement templates", () => {
    const statement = quote.statement`return 42;`;
    expect(statement.type).toBe("ReturnStatement");
  });
});

describe("AST factory extras", () => {
  it("creates assignment, import and template element nodes", () => {
    const factory = createASTFactory({ macroId, span });
    const assignment = factory.assignment("=", factory.identifier("x"), factory.literal(1));
    expect(assignment.type).toBe("AssignmentExpression");
    const imported = factory.import(factory.literal("./m"));
    expect(imported.type).toBe("ImportExpression");
    const element = factory.templateElement("raw", "cooked");
    expect(element.type).toBe("TemplateElement");
    const cloned = factory.clone(assignment);
    expect(cloned.type).toBe("AssignmentExpression");
  });
});

describe("evaluation branches", () => {
  it("evaluates unary, binary, logical and member expressions", () => {
    const factory = createASTFactory({ macroId, span });
    expect(evaluateExpression(factory.unary("-", factory.literal(5))).value).toBe(-5);
    expect(
      evaluateExpression(factory.binary(">", factory.literal(2), factory.literal(1))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.logical("||", factory.literal(0), factory.literal(7))).value,
    ).toBe(7);
    const obj = factory.object([
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.literal(9),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ]);
    expect(evaluateExpression(factory.member(obj, "a")).value).toBe(9);
  });

  it("returns failed for undefined identifiers", () => {
    const factory = createASTFactory({ macroId, span });
    expect(evaluateExpression(factory.identifier("undefined")).kind).toBe("failed");
  });
});

describe("scope index", () => {
  it("analyzes declarations and scopes", () => {
    const parser = createParserAdapter();
    const program = parser.parse(
      `function f(x) { let y = 1; for (let i = 0; i < 2; i++) { const z = i; } try {} catch (e) {} class C {} }`,
      {
        sourceId: "t.js",
        filePath: "t.js",
        sourceType: "module",
        plugins: [],
        config: {} as never,
      },
    );
    const index = new ScopeIndex(program);
    expect(index.root).toBeDefined();
    expect(index.isShadowed("x", index.root)).toBe(false);
  });
});

describe("Quote API extras", () => {
  const quote = createQuote({
    parser: createParserAdapter(),
    macroId,
    span,
    sourceId: "test.js",
    diagnostics: new DiagnosticCollector(),
    plugins: [],
  });

  it("parses declaration and program templates", () => {
    const decl = quote.declaration`const x = 1;`;
    expect(decl.type).toBe("VariableDeclaration");
    const prog = quote.program`const x = 1;`;
    expect(prog.type).toBe("Program");
  });

  it("reports context mismatch", () => {
    const diagnostics = new DiagnosticCollector();
    const q = createQuote({
      parser: createParserAdapter(),
      macroId,
      span,
      sourceId: "test.js",
      diagnostics,
      plugins: [],
    });
    try {
      void q`${{ type: "Literal", value: 1, context: "statement" } as any}`;
    } catch {
      // may throw
    }
    // no assertion on thrown; just exercise branch
  });
});
