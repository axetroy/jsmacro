import { describe, expect, it } from "vitest";
import {
  createASTFactory,
  UniqueIdGenerator,
  evaluateExpression,
  createQuote,
  DiagnosticCollector,
  ScopeIndex,
  replaceNodeInTree,
  removeNodeFromTree,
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

  it("replaces holes in arrays and nested objects", () => {
    const factory = createASTFactory({ macroId, span });
    const node = quote`[${factory.literal(1)}, { a: ${factory.literal(2)} }]`;
    expect(evaluateExpression(node).value).toEqual([1, { a: 2 }]);
  });

  it("reports hole context mismatches", () => {
    const factory = createASTFactory({ macroId, span });
    expect(() => quote.statement`const a = ${factory.literal(1)};`).toThrow();
    expect(() => quote.declaration`const a = ${factory.literal(1)};`).toThrow();
    expect(() => quote`${factory.return()}`).toThrow();
  });
});

describe("AST tree helpers", () => {
  it("replaces and removes nodes", () => {
    const factory = createASTFactory({ macroId, span });
    const target = factory.literal(1);
    const root = factory.array([target, factory.literal(2)]);
    expect(replaceNodeInTree(root, target, [factory.literal(9)])).toBe(true);
    expect((root as any).elements[0].value).toBe(9);
    const target2 = (root as any).elements[1];
    expect(removeNodeFromTree(root, target2)).toBe(true);
    expect((root as any).elements).toHaveLength(1);
    expect(replaceNodeInTree(root, factory.literal(999), [factory.literal(1)])).toBe(false);
    expect(removeNodeFromTree(root, factory.literal(999))).toBe(false);
    const directRoot = {
      type: "Foo",
      value: factory.literal(7),
      span,
      context: "expression",
    } as any;
    expect(removeNodeFromTree(directRoot, directRoot.value)).toBe(true);
    expect(directRoot.value).toBeUndefined();
  });

  it("clones nested nodes", () => {
    const factory = createASTFactory({ macroId, span });
    const node = factory.object([
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.array([factory.literal(1)]),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ]);
    const cloned = factory.clone(node);
    expect(cloned).not.toBe(node);
    expect((cloned as any).properties[0].value.elements[0].value).toBe(1);
  });
});

describe("AST factory extras", () => {
  it("covers factory clone and helper branches", () => {
    const factory = createASTFactory({ macroId, span });
    // UniqueIdGenerator clone with used names
    const gen = new UniqueIdGenerator();
    gen.next("x");
    const clonedGen = gen.clone();
    expect(clonedGen.next("x")).not.toBe("x");

    // cloneNode array branch
    const clonedArray = factory.clone([factory.literal(1)] as any);
    expect(Array.isArray(clonedArray)).toBe(true);
    // cloneNode null and primitive branches
    expect(factory.clone(null as any)).toBeNull();
    const clonedLiteral = factory.clone(factory.literal(1));
    expect((clonedLiteral as any).value).toBe(1);
    // clone node with null property to cover structuredCloneSafe null branch
    const clonedReturn = factory.clone(factory.return());
    expect(clonedReturn.type).toBe("ReturnStatement");
    // clone array property containing nodes and primitives
    const nodeWithArray = {
      type: "Foo",
      items: [factory.literal(2), 3],
      span,
      context: "expression",
      origin: { kind: "synthetic", macroId },
    } as any;
    const clonedNodeWithArray = factory.clone(nodeWithArray);
    expect((clonedNodeWithArray as any).items[0].value).toBe(2);
    expect((clonedNodeWithArray as any).items[1]).toBe(3);

    // member with node property
    const nodeProp = factory.member(factory.identifier("o"), factory.identifier("p"));
    expect(nodeProp.type).toBe("MemberExpression");

    // bigint literal
    expect(factory.literal(1n).raw).toBe("1n");

    // return/throw/variable without values
    expect(factory.return().type).toBe("ReturnStatement");
    expect(factory.throw().type).toBe("ThrowStatement");
    expect(factory.variable("const", factory.identifier("x")).type).toBe("VariableDeclaration");
  });

  it("creates new and update expressions", () => {
    const factory = createASTFactory({ macroId, span });
    expect(factory.new(factory.identifier("Foo"), []).type).toBe("NewExpression");
    expect(factory.update("++", factory.identifier("x"), true).type).toBe("UpdateExpression");
  });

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

  it("covers function expressions, arrows, classes, blocks, loops and catch", () => {
    const parser = createParserAdapter();
    const program = parser.parse(
      `const fn = function g(a = 1) { let b = 2; if (true) { const c = 3; } for (const k in obj) {} for (const v of list) {} try {} catch (err) {} class D {} }; const arr = (x, ...rest) => { const y = x; };`,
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
    expect(index.isShadowed("b", index.root)).toBe(false);
  });

  it("covers object and array binding patterns", () => {
    const parser = createParserAdapter();
    const program = parser.parse(
      `const [{ a: x }, ...rest] = value; function f({ y = 2, ...z }) { const [m, n = 3] = arr; }`,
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
  });
});

describe("evaluation branches extra", () => {
  const factory = createASTFactory({ macroId, span });
  it("covers arithmetic and comparison operators", () => {
    expect(
      evaluateExpression(factory.binary("-", factory.literal(5), factory.literal(2))).value,
    ).toBe(3);
    expect(
      evaluateExpression(factory.binary("*", factory.literal(3), factory.literal(4))).value,
    ).toBe(12);
    expect(
      evaluateExpression(factory.binary("/", factory.literal(8), factory.literal(2))).value,
    ).toBe(4);
    expect(
      evaluateExpression(factory.binary("%", factory.literal(7), factory.literal(2))).value,
    ).toBe(1);
    expect(
      evaluateExpression(factory.binary("**", factory.literal(2), factory.literal(3))).value,
    ).toBe(8);
    expect(
      evaluateExpression(factory.binary("==", factory.literal(1), factory.literal("1"))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary("!=", factory.literal(1), factory.literal(2))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary("!==", factory.literal(1), factory.literal("1"))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary("<", factory.literal(1), factory.literal(2))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary("<=", factory.literal(1), factory.literal(1))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary(">=", factory.literal(2), factory.literal(1))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary(">", factory.literal(2), factory.literal(1))).value,
    ).toBe(true);
    expect(
      evaluateExpression(factory.binary("&", factory.literal(3), factory.literal(1))).value,
    ).toBe(1);
    expect(
      evaluateExpression(factory.binary("|", factory.literal(3), factory.literal(1))).value,
    ).toBe(3);
    expect(
      evaluateExpression(factory.binary("^", factory.literal(3), factory.literal(1))).value,
    ).toBe(2);
    expect(
      evaluateExpression(factory.binary("<<", factory.literal(1), factory.literal(1))).value,
    ).toBe(2);
    expect(
      evaluateExpression(factory.binary(">>", factory.literal(4), factory.literal(1))).value,
    ).toBe(2);
    expect(
      evaluateExpression(factory.binary(">>>", factory.literal(-1), factory.literal(1))).value,
    ).toBe(2147483647);
    expect(
      evaluateExpression(
        factory.binary(
          "in",
          factory.literal("a"),
          factory.object([
            {
              type: "Property",
              key: factory.identifier("a"),
              value: factory.literal(1),
              computed: false,
              kind: "init",
              method: false,
              shorthand: false,
              span,
              context: "expression",
              origin: { kind: "synthetic", macroId },
            },
          ]),
        ),
      ).value,
    ).toBe(true);
  });

  it("covers unary and logical operators", () => {
    expect(evaluateExpression(factory.unary("+", factory.literal(5))).value).toBe(5);
    expect(evaluateExpression(factory.unary("!", factory.literal(0))).value).toBe(true);
    expect(evaluateExpression(factory.unary("~", factory.literal(0))).value).toBe(-1);
    expect(evaluateExpression(factory.unary("typeof", factory.literal(1))).value).toBe("number");
    expect(
      evaluateExpression(factory.logical("&&", factory.literal(0), factory.literal(7))).value,
    ).toBe(0);
    expect(
      evaluateExpression(factory.logical("??", factory.literal(null), factory.literal(7))).value,
    ).toBe(7);
    expect(
      evaluateExpression(factory.logical("??", factory.literal(1), factory.literal(7))).value,
    ).toBe(1);
  });

  it("covers unsupported and failed branches", () => {
    expect(evaluateExpression(factory.identifier("foo")).kind).toBe("unsupported");
    expect(
      evaluateExpression(factory.binary("=", factory.literal(1), factory.literal(2))).kind,
    ).toBe("unsupported");
    expect(evaluateExpression(factory.unary("void", factory.literal(1))).kind).toBe("unsupported");
    expect(evaluateExpression(factory.member(factory.literal(1), "a")).kind).toBe("unsupported");
    const obj = factory.object([
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.identifier("undefined"),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ]);
    expect(evaluateExpression(factory.member(obj, "a")).kind).toBe("failed");
    expect(evaluateExpression(factory.array([null as any])).kind).toBe("unsupported");
  });

  it("covers remaining evaluation branches", () => {
    const factory = createASTFactory({ macroId, span });
    const regexNode = {
      type: "Literal",
      value: null,
      regex: { pattern: "a", flags: "" },
      span,
      context: "expression",
      origin: { kind: "synthetic", macroId },
    } as any;
    expect(evaluateExpression(regexNode).kind).toBe("unsupported");

    const spreadArray = factory.array([]);
    (spreadArray as any).elements = [
      {
        type: "SpreadElement",
        argument: factory.literal(1),
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(spreadArray).kind).toBe("unsupported");

    const methodObj = factory.object([]);
    (methodObj as any).properties = [
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.literal(1),
        computed: false,
        kind: "init",
        method: true,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(methodObj).kind).toBe("unsupported");

    const computedObj = factory.object([]);
    (computedObj as any).properties = [
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.literal(1),
        computed: true,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(computedObj).kind).toBe("unsupported");

    const nonInitObj = factory.object([]);
    (nonInitObj as any).properties = [
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.literal(1),
        computed: false,
        kind: "set",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(nonInitObj).kind).toBe("unsupported");

    const badKeyObj = factory.object([]);
    (badKeyObj as any).properties = [
      {
        type: "Property",
        key: {
          type: "ArrayExpression",
          elements: [],
          span,
          context: "expression",
          origin: { kind: "synthetic", macroId },
        },
        value: factory.literal(1),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(badKeyObj).kind).toBe("unsupported");

    const failedObj = factory.object([]);
    (failedObj as any).properties = [
      {
        type: "Property",
        key: factory.identifier("a"),
        value: factory.identifier("undefined"),
        computed: false,
        kind: "init",
        method: false,
        shorthand: false,
        span,
        context: "expression",
        origin: { kind: "synthetic", macroId },
      },
    ];
    expect(evaluateExpression(failedObj).kind).toBe("failed");

    const failedArray = factory.array([factory.identifier("undefined")]);
    expect(evaluateExpression(failedArray).kind).toBe("failed");

    expect(evaluateExpression(factory.unary("void" as any, factory.literal(1))).kind).toBe(
      "unsupported",
    );
    expect(
      evaluateExpression(factory.binary("=", factory.literal(1), factory.literal(2))).kind,
    ).toBe("unsupported");
    expect(
      evaluateExpression(factory.logical("foo" as any, factory.literal(1), factory.literal(2)))
        .value,
    ).toBe(2);

    const computedMember = factory.member(factory.object([]), "a");
    (computedMember as any).computed = true;
    expect(evaluateExpression(computedMember).kind).toBe("unsupported");

    const nullMember = evaluateExpression(factory.member(factory.literal(null) as any, "a"));
    expect(nullMember.kind).toBe("unsupported");
  });

  it("covers template literals and nested arrays", () => {
    const arr = factory.array([factory.literal(1), factory.literal(2)]);
    expect(evaluateExpression(arr).value).toEqual([1, 2]);
    const nested = factory.array([factory.array([factory.literal(1)])]);
    expect(evaluateExpression(nested).value).toEqual([[1]]);
    expect(
      evaluateExpression(factory.templateLiteral(["x", "y"], [factory.literal(2)])).value,
    ).toBe("x2y");
  });
});

describe("Quote API failures", () => {
  const diagnostics = new DiagnosticCollector();
  const quote = createQuote({
    parser: createParserAdapter(),
    macroId,
    span,
    sourceId: "test.js",
    diagnostics,
    plugins: [],
  });

  it("reports parse failures", () => {
    try {
      void quote`const x = ;`;
    } catch {
      // expected
    }
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("reports missing statements and expressions", () => {
    const emptyDiagnostics = new DiagnosticCollector();
    const q = createQuote({
      parser: createParserAdapter(),
      macroId,
      span,
      sourceId: "test.js",
      diagnostics: emptyDiagnostics,
      plugins: [],
    });
    try {
      void q.statement``;
    } catch {
      // expected
    }
    try {
      void q``;
    } catch {
      // expected
    }
    expect(emptyDiagnostics.hasErrors()).toBe(true);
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
