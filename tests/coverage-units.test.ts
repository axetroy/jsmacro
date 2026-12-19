import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSource } from "../packages/core/src/compiler/parser.js";
import { evaluateExpression } from "../packages/core/src/ast/evaluate.js";
import { Optimizer } from "../packages/core/src/compiler/optimizer.js";
import {
  FileCache,
  CACHE_FORMAT_VERSION,
  type FileCacheKey,
} from "../packages/core/src/compiler/cache.js";
import {
  MetadataStore,
  ScopedMetadataStore,
  SharedStateStore,
} from "../packages/core/src/compiler/state.js";
import { createASTFactory, UniqueIdGenerator } from "../packages/core/src/ast/factory.js";
import {
  containsNode,
  removeNodeFromTree,
  replaceNodeInTree,
} from "../packages/core/src/ast/traverse.js";
import { DiagnosticCollector } from "../packages/core/src/diagnostics/collector.js";
import { diagnosticSummary, formatDiagnostics } from "../packages/core/src/diagnostics/format.js";
import { createSourceAPI, SourceMapBuilderImpl } from "../packages/core/src/compiler/source.js";
import { resolveMaybe } from "../packages/core/src/utils/thenable.js";
import { defineConfig, defineMacro } from "../packages/core/src/public.js";
import {
  buildDependencyGraph,
  findStateDependencyCycles,
  hashClosureFiles,
  hashModuleClosures,
  invalidate,
  invalidateByPath,
  reportStateDependencyCycles,
  scanLocalModuleClosure,
} from "../packages/core/src/compiler/dependency-graph.js";
import { MacroRegistry, flattenMacrosConfig } from "../packages/core/src/compiler/registry.js";
import type {
  ASTNode,
  MacroDefinition,
  Program,
  SourceFile,
} from "../packages/core/src/types/index.js";

const temps: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `jsmacro-${prefix}-`));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

const lit = (value: unknown, extra: Record<string, unknown> = {}): ASTNode =>
  ({ type: "Literal", value, ...extra }) as ASTNode;
const ident = (name: string): ASTNode => ({ type: "Identifier", name }) as ASTNode;
const unary = (operator: string, argument: ASTNode): ASTNode =>
  ({ type: "UnaryExpression", operator, argument }) as ASTNode;
const binary = (operator: string, left: ASTNode, right: ASTNode): ASTNode =>
  ({ type: "BinaryExpression", operator, left, right }) as ASTNode;
const logical = (operator: string, left: ASTNode, right: ASTNode): ASTNode =>
  ({ type: "LogicalExpression", operator, left, right }) as ASTNode;
const member = (object: ASTNode, property: ASTNode, computed = false): ASTNode =>
  ({ type: "MemberExpression", object, property, computed }) as ASTNode;
const expression = (node: ASTNode): ASTNode =>
  ({ type: "ExpressionStatement", expression: node }) as ASTNode;
const program = (body: ASTNode[]): ASTNode => ({ type: "Program", body }) as ASTNode;

describe("parser adapter helper", () => {
  it("parses through an adapter", () => {
    const adapter = {
      name: "fake",
      parse(text: string, options: { filePath: string }) {
        return {
          type: "Program",
          body: [],
          sourceType: "module",
          span: { sourceId: options.filePath, start: 0, end: text.length, line: 1, column: 0 },
        };
      },
    };
    const source = parseSource(
      { path: "src/a.js", sourceId: "src/a.js", text: "const a = 1;" },
      adapter as never,
      { sourceType: "module", plugins: [], config: { macros: {} } },
    );
    expect(source.ast).toHaveProperty("type", "Program");
    expect(source.hash).toBe("");
  });
});

describe("JSX and custom code generation", () => {
  it("prints JSX elements, fragments, attributes and children", async () => {
    const { CodeGenerator } = await import("../packages/core/src/compiler/codegen.js");
    const name = (value: string) => ({ type: "JSXIdentifier", name: value });
    const element = (attrs: Record<string, unknown>[] = [], selfClosing = false) => ({
      type: "JSXElement",
      openingElement: {
        type: "JSXOpeningElement",
        name: name("div"),
        attributes: attrs,
        selfClosing,
      },
      children: [
        { type: "JSXText", value: { raw: "hi" } },
        { type: "JSXExpressionContainer", expression: ident("x") },
        { type: "JSXExpressionContainer", expression: { type: "JSXEmptyExpression" } },
        { type: "JSXSpreadChild", expression: ident("y") },
      ],
      closingElement: { type: "JSXClosingElement", name: name("div") },
    });
    const namespaced = {
      type: "JSXElement",
      openingElement: {
        type: "JSXOpeningElement",
        name: { type: "JSXNamespacedName", namespace: name("a"), name: name("b") },
        attributes: [
          { type: "JSXAttribute", name: name("id"), value: lit("root") },
          { type: "JSXAttribute", name: name("open"), value: null },
          { type: "JSXSpreadAttribute", argument: ident("props") },
        ],
        selfClosing: true,
      },
      children: [],
      closingElement: null,
    };
    const memberEl = {
      type: "JSXElement",
      openingElement: {
        type: "JSXOpeningElement",
        name: {
          type: "JSXMemberExpression",
          object: name("UI"),
          property: name("Button"),
        },
        attributes: [],
        selfClosing: true,
      },
      children: [],
      closingElement: null,
    };
    const fragment = {
      type: "JSXFragment",
      openingFragment: { type: "JSXOpeningFragment" },
      closingFragment: { type: "JSXClosingFragment" },
      children: [{ type: "JSXText", value: "plain" }],
    };
    const gen = new CodeGenerator();
    const code = gen.print(
      program([
        expression(element()),
        expression(namespaced),
        expression(memberEl),
        expression(fragment),
      ]),
    );
    expect(code).toContain("<div");
    expect(code).toContain("hi");
    expect(code).toContain("<a:b");
    expect(code).toContain("UI.Button");
    expect(code).toContain("<>plain</>");

    const custom = new CodeGenerator(
      new Map([
        [
          "CustomNode",
          {
            print(node: ASTNode, ctx: { print(child: ASTNode): string }) {
              return `/*${ctx.print((node as { value?: ASTNode }).value ?? lit(0))}*/`;
            },
          },
        ],
      ]),
    );
    const customCode = custom.print(
      program([expression({ type: "CustomNode", value: lit(1) } as ASTNode)]),
    );
    expect(customCode).toContain("/*1*/");
  });
});

describe("small utilities", () => {
  it("resolves sync and async maybe-values", async () => {
    expect(await resolveMaybe(3)).toBe(3);
    expect(await resolveMaybe(Promise.resolve(4))).toBe(4);
  });

  it("exports identity helpers from public API", async () => {
    const mod = await import("../packages/core/src/public.js");
    const config = { macros: {} };
    expect(defineConfig(config)).toBe(config);
    const macro = defineMacro({
      id: "t",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    expect(mod.default(macro)).toBe(macro);
  });

  it("finds, replaces and removes nodes in trees", () => {
    const child = expression(lit(1));
    const root = program([child, expression(lit(2))]);
    expect(containsNode(root, child)).toBe(true);
    expect(containsNode(root, ident("missing"))).toBe(false);
    expect(containsNode(child, lit(9))).toBe(false);

    expect(replaceNodeInTree(root, child, [])).toBe(false);
    expect(replaceNodeInTree(root, expression(lit(9)), [lit(1)])).toBe(false);
    const target = binary("+", lit(1), lit(2));
    const holder = program([expression(target)]);
    expect(replaceNodeInTree(holder, target, [lit(3)])).toBe(true);
    expect(JSON.stringify(holder)).toContain('"value":3');

    const prop = expression(lit(5));
    const propRoot = program([prop]);
    expect(removeNodeFromTree(propRoot, prop)).toBe(true);
    expect(removeNodeFromTree(propRoot, expression(lit(7)))).toBe(false);
    expect(removeNodeFromTree(program([]), expression(lit(7)))).toBe(false);
  });

  it("summarises diagnostics and handles collector extras", () => {
    const collector = new DiagnosticCollector({ max: 2 });
    const scope = collector.scope("a.js", {
      sourceId: "a.js",
      start: 0,
      end: 0,
      line: 1,
      column: 0,
    });
    scope.info("I", "info");
    scope.report({
      code: "R",
      level: "warning",
      message: "reported",
      file: "a.js",
      span: { sourceId: "a.js", start: 0, end: 0, line: 1, column: 0 },
    });
    expect(scope.list().length).toBe(2);
    expect(scope.finish().length).toBe(2);
    expect(collector.finish()).not.toBe(collector.list());
    collector.info("I2", "ignored");
    collector.report({
      code: "R2",
      level: "warning",
      message: "ignored",
      file: "a.js",
      span: { sourceId: "a.js", start: 0, end: 0, line: 1, column: 0 },
    });
    expect(collector.list().length).toBe(2);
    expect(diagnosticSummary(collector.list())).toEqual({ errors: 0, warnings: 1 });
    expect(formatDiagnostics([], "codeframe")).toBe("");
  });

  it("builds unique identifiers and AST factory nodes", () => {
    const unique = new UniqueIdGenerator(["reserved"]);
    unique.reserve("_tmp$1");
    expect(unique.next()).toBe("_tmp$2");
    const clone = unique.clone();
    expect(clone.next()).toBe("_tmp$3");
    const span = { sourceId: "a.js", start: 0, end: 1, line: 1, column: 0 };
    const ast = createASTFactory({ macroId: "m", span, unique: new UniqueIdGenerator() });
    expect(ast.conditional(ast.literal(true), ast.literal(1), ast.literal(2))).toMatchObject({
      type: "ConditionalExpression",
    });
    const withLoc = createASTFactory({
      macroId: "m",
      span,
      loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } },
    });
    expect(withLoc.identifier("x")).toMatchObject({ loc: { start: { line: 1, column: 0 } } });
  });

  it("reads source files and records source mappings", () => {
    const root = tempDir("source");
    writeFileSync(join(root, "a.txt"), "hello");
    const current = {
      path: "src/a.js",
      sourceId: "src/a.js",
      text: "",
      ast: undefined as never,
      hash: "",
    } as SourceFile;
    const api = createSourceAPI(root, current);
    expect(api.readFile("a.txt")).toBe("hello");
    expect(api.readFile("missing.txt")).toBeUndefined();
    expect(api.fileHash("missing.txt")).toBeUndefined();
    expect(api.listFiles("*.txt")).toEqual(["a.txt"]);
    expect(api.listFiles("[").length).toBeGreaterThanOrEqual(0);
    const builder = new SourceMapBuilderImpl("a.js");
    builder.addMapping(
      { line: 0, column: -1 },
      { sourceId: "a.js", start: 0, end: 0, line: 0, column: -1 },
    );
    expect(builder.mappingCount()).toBe(1);
    expect(builder.toJSON()).toHaveProperty("mappings");
    expect(builder.toString()).toContain("mappings");
  });
});

describe("pure expression evaluation", () => {
  it("evaluates literals, arrays, objects and templates", () => {
    expect(evaluateExpression(lit(1))).toMatchObject({ kind: "value", value: 1 });
    expect(evaluateExpression(lit(null)).kind).toBe("value");
    expect(evaluateExpression(lit(undefined)).kind).toBe("failed");
    expect(evaluateExpression(lit(1n)).kind).toBe("value");
    expect(evaluateExpression(lit("s")).kind).toBe("value");
    expect(evaluateExpression(lit(true)).kind).toBe("value");
    expect(evaluateExpression(lit(null, { regex: { pattern: "a" } })).kind).toBe("unsupported");
    expect(evaluateExpression(ident("undefined")).kind).toBe("failed");

    const array = (elements: Array<ASTNode | null>) =>
      ({ type: "ArrayExpression", elements }) as ASTNode;
    expect(evaluateExpression(array([lit(1), null]))).toMatchObject({ kind: "unsupported" });
    expect(
      evaluateExpression(array([{ type: "SpreadElement", argument: lit(1) } as ASTNode])),
    ).toMatchObject({ kind: "unsupported" });
    expect(evaluateExpression(array([lit(1), ident("undefined")])).kind).toBe("failed");
    expect(evaluateExpression(array([lit(1), array([lit(2)])]))).toMatchObject({
      kind: "value",
      value: [1, [2]],
    });

    const object = (properties: Record<string, unknown>[]) =>
      ({ type: "ObjectExpression", properties }) as ASTNode;
    expect(
      evaluateExpression(object([{ kind: "get", key: ident("a"), value: lit(1) }])),
    ).toMatchObject({ kind: "unsupported" });
    expect(
      evaluateExpression(object([{ kind: "init", method: true, key: ident("a"), value: lit(1) }])),
    ).toMatchObject({ kind: "unsupported" });
    expect(
      evaluateExpression(
        object([{ kind: "init", computed: true, key: ident("a"), value: lit(1) }]),
      ),
    ).toMatchObject({ kind: "unsupported" });
    expect(
      evaluateExpression(
        object([{ kind: "init", key: { type: "PrivateIdentifier", name: "x" }, value: lit(1) }]),
      ),
    ).toMatchObject({ kind: "unsupported" });
    expect(
      evaluateExpression(
        object([
          { kind: "init", key: ident("a"), value: lit(1) },
          { kind: "init", key: lit("b"), value: lit(2) },
        ]),
      ),
    ).toMatchObject({ kind: "value", value: { a: 1, b: 2 } });
    expect(
      evaluateExpression(object([{ kind: "init", key: ident("a"), value: ident("undefined") }]))
        .kind,
    ).toBe("failed");

    const template = (quasis: string[], expressions: ASTNode[]) =>
      ({
        type: "TemplateLiteral",
        quasis: quasis.map((raw) => ({ value: { raw } })),
        expressions,
      }) as ASTNode;
    expect(evaluateExpression(template(["a", ""], [lit(1)]))).toMatchObject({
      kind: "value",
      value: "a1",
    });
    expect(evaluateExpression(template(["a", ""], [ident("undefined")])).kind).toBe("failed");
  });

  it("evaluates unary, binary and logical expressions", () => {
    expect(evaluateExpression(unary("-", lit(2)))).toMatchObject({ value: -2 });
    expect(evaluateExpression(unary("+", lit("3")))).toMatchObject({ value: 3 });
    expect(evaluateExpression(unary("!", lit(false)))).toMatchObject({ value: true });
    expect(evaluateExpression(unary("~", lit(1)))).toMatchObject({ value: -2 });
    expect(evaluateExpression(unary("typeof", lit(1)))).toMatchObject({ value: "number" });
    expect(evaluateExpression(unary("void", lit(1))).kind).toBe("unsupported");
    expect(evaluateExpression(unary("-", ident("undefined"))).kind).toBe("failed");

    const ops = [
      "+",
      "-",
      "*",
      "/",
      "%",
      "**",
      "==",
      "!=",
      "===",
      "!==",
      "<",
      "<=",
      ">",
      ">=",
      "&",
      "|",
      "^",
      "<<",
      ">>",
      ">>>",
    ];
    for (const operator of ops) {
      expect(evaluateExpression(binary(operator, lit(6), lit(2))).kind).toBe("value");
    }
    expect(
      evaluateExpression(
        binary("in", lit("a"), {
          type: "ObjectExpression",
          properties: [{ kind: "init", key: ident("a"), value: lit(1) }],
        }),
      ),
    ).toMatchObject({ value: true });
    expect(evaluateExpression(binary("in", lit("a"), lit(1)))).toMatchObject({ value: false });
    expect(evaluateExpression(binary("instanceof", lit(1), lit(2))).kind).toBe("unsupported");
    expect(evaluateExpression(binary("+", lit(1n), lit(1))).kind).toBe("unsupported");
    expect(evaluateExpression(binary("+", ident("undefined"), lit(1))).kind).toBe("failed");
    expect(evaluateExpression(binary("+", lit(1), ident("undefined"))).kind).toBe("failed");

    expect(evaluateExpression(logical("&&", lit(false), lit(2)))).toMatchObject({ value: false });
    expect(evaluateExpression(logical("&&", lit(true), lit(2)))).toMatchObject({ value: 2 });
    expect(evaluateExpression(logical("||", lit(1), lit(2)))).toMatchObject({ value: 1 });
    expect(evaluateExpression(logical("||", lit(0), lit(2)))).toMatchObject({ value: 2 });
    expect(evaluateExpression(logical("??", lit(null), lit(2)))).toMatchObject({ value: 2 });
    expect(evaluateExpression(logical("??", lit(0), lit(2)))).toMatchObject({ value: 0 });
    expect(evaluateExpression(logical("&&", ident("undefined"), lit(2))).kind).toBe("failed");

    expect(
      evaluateExpression(
        member(
          {
            type: "ObjectExpression",
            properties: [{ kind: "init", key: ident("a"), value: lit(1) }],
          } as ASTNode,
          ident("a"),
        ),
      ),
    ).toMatchObject({ value: 1 });
    expect(
      evaluateExpression(
        member({ type: "ObjectExpression", properties: [] } as ASTNode, ident("a")),
      ).kind,
    ).toBe("unsupported");
    expect(evaluateExpression(member(lit(1), ident("a"))).kind).toBe("unsupported");
    expect(evaluateExpression(member(lit(1), ident("a"), true)).kind).toBe("unsupported");
    expect(evaluateExpression(member(ident("undefined"), ident("a"))).kind).toBe("failed");
  });

  it("rejects non-serialisable values and runs plugin evaluators", () => {
    expect(evaluateExpression(lit(new Date())).kind).toBe("failed");
    expect(evaluateExpression(lit(() => 1)).kind).toBe("failed");
    expect(evaluateExpression(lit(Symbol("x"))).kind).toBe("failed");
    expect(
      evaluateExpression({ type: "ArrayExpression", elements: [lit(1)] } as ASTNode).kind,
    ).toBe("value");

    const call = { type: "CallExpression" } as ASTNode;
    expect(
      evaluateExpression(call, [
        { name: "skip", test: () => false, evaluate: () => ({ kind: "value", value: 1 }) } as never,
        {
          name: "unsupported",
          test: () => true,
          evaluate: () => ({ kind: "unsupported", node: call, reason: "no" }),
        } as never,
      ]).kind,
    ).toBe("unsupported");
    expect(
      evaluateExpression(call, [
        { name: "value", test: () => true, evaluate: () => ({ kind: "value", value: 5 }) } as never,
      ]),
    ).toMatchObject({ kind: "value", value: 5 });
  });
});

describe("optimizer", () => {
  it("folds expressions and removes dead branches", () => {
    const optimizer = new Optimizer();
    expect(optimizer.optimize(binary("+", lit(1), lit(2)))).toMatchObject({
      type: "Literal",
      value: 3,
    });
    expect(optimizer.optimize(binary("+", lit(1n), lit(2n)))).toMatchObject({
      type: "Literal",
      value: 3n,
      raw: "3n",
    });
    const conditional = (test: ASTNode, consequent: ASTNode, alternate: ASTNode): ASTNode =>
      ({ type: "ConditionalExpression", test, consequent, alternate }) as ASTNode;
    expect(
      optimizer.optimize(conditional(lit(true), binary("+", lit(1), lit(1)), lit(9))),
    ).toMatchObject({ value: 2 });
    expect(
      optimizer.optimize(conditional(lit(false), lit(9), binary("+", lit(2), lit(2)))),
    ).toMatchObject({ value: 4 });
    const array = { type: "ArrayExpression", elements: [binary("+", lit(1), lit(2))] } as ASTNode;
    expect(optimizer.optimize(array)).toMatchObject({ elements: [{ value: 3 }] });
    const object = {
      type: "ObjectExpression",
      properties: [{ kind: "init", key: ident("a"), value: binary("+", lit(1), lit(3)) }],
    } as ASTNode;
    expect(optimizer.optimize(object)).toMatchObject({ type: "ObjectExpression" });

    const ifStmt = (test: ASTNode, consequent: ASTNode, alternate?: ASTNode): ASTNode =>
      ({ type: "IfStatement", test, consequent, alternate: alternate ?? null }) as ASTNode;
    expect(
      optimizer.eliminateDeadBranches(ifStmt(lit(true), expression(lit(1)), expression(lit(2)))),
    ).toMatchObject({ expression: { value: 1 } });
    expect(
      optimizer.eliminateDeadBranches(ifStmt(lit(false), expression(lit(1)), expression(lit(2)))),
    ).toMatchObject({ expression: { value: 2 } });
    expect(optimizer.eliminateDeadBranches(ifStmt(lit(false), expression(lit(1))))).toMatchObject({
      type: "EmptyStatement",
    });
    const nested = program([ifStmt(lit(false), expression(lit(1)))]);
    expect(optimizer.eliminateDeadBranches(nested)).toMatchObject({
      body: [{ type: "EmptyStatement" }],
    });
    expect(optimizer.eliminateDeadBranches(ifStmt(ident("x"), expression(lit(1))))).toMatchObject({
      type: "IfStatement",
    });
  });
});

describe("file cache", () => {
  const key = (): FileCacheKey => ({
    filePath: "a.js",
    sourceHash: "s",
    configHash: "c",
    registryHash: "r",
    dependencies: { files: {}, env: {} },
    version: CACHE_FORMAT_VERSION,
  });

  it("skips reads and writes when disabled", () => {
    const dir = tempDir("cache");
    const cache = new FileCache(dir, { report() {} } as never, false);
    cache.write(key(), { filePath: "a.js", code: "x" });
    expect(cache.read(key())).toBeUndefined();
  });

  it("reports corrupt entries for invalid shapes, versions and hashes", () => {
    const dir = tempDir("cache-corrupt");
    const diagnostics: string[] = [];
    const cache = new FileCache(dir, {
      report: (d: { code: string }) => diagnostics.push(d.code),
    } as never);
    const k = key();
    cache.write(k, { filePath: "a.js", code: "const a = 1;" });
    expect(cache.read(k)?.code).toBe("const a = 1;");
    const file = join(dir, "files", `${cache.keyHash(k)}.json`);
    writeFileSync(file, JSON.stringify({}));
    expect(cache.read(k)).toBeUndefined();
    writeFileSync(
      file,
      JSON.stringify({ version: 99, filePath: "a.js", code: "x", outputHash: "bad" }),
    );
    expect(cache.read(k)).toBeUndefined();
    writeFileSync(
      file,
      JSON.stringify({
        version: CACHE_FORMAT_VERSION,
        filePath: "a.js",
        code: "x",
        outputHash: "bad",
      }),
    );
    expect(cache.read(k)).toBeUndefined();
    expect(diagnostics.filter((code) => code === "JS0701").length).toBe(3);
    expect(readdirSync(join(dir, "files"))).toEqual([]);
  });
});

describe("shared state stores", () => {
  it("handles declared, owned and missing shared state keys", () => {
    const diagnostics = {
      error: (code: string) => {
        throw new Error(code);
      },
    } as never;
    const store = new SharedStateStore(diagnostics);
    store.seed("m", { a: 1 });
    const collect = store.view("m", "collect", ["a", "missing", "o:missing"]);
    expect(collect.get("a")).toBe(1);
    expect(collect.get("unknown")).toBeUndefined();
    expect(() => collect.get("missing")).toThrow("JS0104");
    expect(() => collect.get("missing", "o")).toThrow("JS0104");
    const overrideErrors: string[] = [];
    const overrideView = store.view("m", "collect", [], {
      error: (code: string) => {
        overrideErrors.push(code);
        return "ERR" as never;
      },
    } as never);
    expect(overrideView.get("missing")).toBeUndefined();
    const overrideTransform = store.view("m", "transform", [], {
      error: (code: string) => {
        overrideErrors.push(code);
        return "ERR" as never;
      },
    } as never);
    expect(overrideTransform.set("x", 1)).toBe("ERR");
    expect(overrideErrors).toContain("JS0103");
    expect(collect.has("a")).toBe(true);
    expect(collect.has("a", "o")).toBe(false);
    collect.set("b", 2);
    expect(store.rawHas("m:b")).toBe(true);
    store.rawSet("m:c", 3);
    expect(store.rawGet("m:c")).toBe(3);
    expect(store.snapshot()).toEqual({ "m:a": 1, "m:b": 2, "m:c": 3 });
    expect(collect.delete("b")).toBe(true);
    expect(collect.delete("a", "other")).toBe(false);
    const transform = store.view("m", "transform", [], diagnostics);
    expect(() => transform.delete("a")).toThrow("JS0103");
    expect(() => transform.set("a", 1)).toThrow("JS0103");
  });

  it("tracks metadata deletion and scoped views", () => {
    const store = new MetadataStore();
    expect(store.get("k")).toBeUndefined();
    expect(store.has("k")).toBe(false);
    expect(store.delete("k")).toBe(false);
    store.set("k", "global");
    store.set("k", "later", 2);
    expect(store.get("k")).toBe("global");
    expect(store.has("k", 2)).toBe(true);
    expect(store.delete("k", 1)).toBe(false);
    expect(store.delete("k", -1)).toBe(true);
    expect(store.get("k", 0)).toBeUndefined();
    expect(store.delete("k", 2)).toBe(true);
    expect(store.keys()).toEqual([]);

    store.set("a", 1, 0);
    store.set("b", 2, 3);
    const scoped = new ScopedMetadataStore(store, 0);
    expect(scoped.get("a")).toBe(1);
    expect(scoped.has("b")).toBe(false);
    expect(scoped.keys()).toEqual(["a"]);
    expect(scoped.snapshot()).toEqual({ a: 1 });
    scoped.set("c", 3);
    expect(scoped.get("c")).toBe(3);
    expect(scoped.delete("c")).toBe(true);
    expect(new MetadataStore(0).get("x")).toBeUndefined();
  });
});

describe("dependency graph helpers", () => {
  function registryForCycles() {
    const diagnostics = {
      items: [] as unknown[],
      report(d: unknown) {
        this.items.push(d);
      },
    } as never;
    const state = new SharedStateStore(diagnostics);
    const registry = new MacroRegistry(diagnostics, state, { name: "proj", version: "1.0.0" });
    const macroA: MacroDefinition = {
      id: "proj/a",
      kind: "call",
      dependencies: { files: ["tpl.txt"], env: [] },
      moduleImports: ["mod.js"],
      stateDependencies: ["proj/b:x", "own"],
      expand: (ctx) => ctx.ast.literal(1),
    };
    const macroB: MacroDefinition = {
      id: "proj/b",
      kind: "call",
      stateDependencies: ["proj/a:y"],
      expand: (ctx) => ctx.ast.literal(2),
    };
    registry.registerMacros(flattenMacrosConfig({ a: macroA, b: macroB }), { macros: {} } as never);
    return { registry, diagnostics };
  }

  function sourceFileAst(): ASTNode {
    return program([
      {
        type: "ImportDeclaration",
        source: lit("jsmacro"),
        specifiers: [
          { type: "ImportSpecifier", imported: ident("a"), local: ident("a") },
          { type: "ImportSpecifier", imported: lit("b"), local: ident("bb") },
          { type: "ImportSpecifier", imported: { type: "Other" }, local: ident("cc") },
          { type: "ImportDefaultSpecifier", local: ident("d") },
          { type: "ImportNamespaceSpecifier", local: ident("ns") },
          { type: "ImportSpecifier", imported: ident("x"), local: { type: "Other" } },
        ],
      } as ASTNode,
      { type: "ImportDeclaration", source: lit("other"), specifiers: [] } as ASTNode,
      expression({ type: "CallExpression", callee: ident("a"), arguments: [] } as ASTNode),
      expression({
        type: "CallExpression",
        callee: member(ident("ns"), ident("b")),
        arguments: [],
      } as ASTNode),
      expression({
        type: "CallExpression",
        callee: member(ident("ns"), ident("b"), true),
        arguments: [],
      } as ASTNode),
      expression({
        type: "CallExpression",
        callee: member(lit("x"), ident("b")),
        arguments: [],
      } as ASTNode),
      expression({
        type: "CallExpression",
        callee: member(ident("ns"), { type: "Other" } as ASTNode),
        arguments: [],
      } as ASTNode),
      expression({ type: "CallExpression", callee: ident("missing"), arguments: [] } as ASTNode),
      expression({ type: "CallExpression", callee: ident("ns"), arguments: [] } as ASTNode),
      {
        type: "TaggedTemplateExpression",
        tag: ident("a"),
        quasi: { type: "TemplateLiteral", quasis: [], expressions: [] },
      } as ASTNode,
    ]);
  }

  it("builds graphs with bindings, dependencies and state cycles", () => {
    const { registry, diagnostics } = registryForCycles();
    const file: SourceFile = {
      path: "src/app.js",
      sourceId: "src/app.js",
      text: "",
      ast: sourceFileAst() as Program,
      hash: "",
    };
    const graph = buildDependencyGraph([file], registry);
    expect(graph.nodes.has("file:src/app.js")).toBe(true);
    expect(graph.nodes.has("file:tpl.txt")).toBe(true);
    expect(graph.nodes.has("file:mod.js")).toBe(true);
    expect(graph.nodes.has("macro:proj/a")).toBe(true);
    expect(graph.stateOwners.get("state:proj/b:x")).toBe("proj/b");
    const wrapped = buildDependencyGraph({ sourceFiles: [file] }, registry);
    expect(wrapped.nodes.size).toBe(graph.nodes.size);
    const cycles = findStateDependencyCycles(graph);
    expect(cycles.length).toBeGreaterThan(0);
    reportStateDependencyCycles(graph, diagnostics);
    expect(
      (diagnostics as unknown as { items: Array<{ code: string }> }).items.some(
        (d) => d.code === "JS0110",
      ),
    ).toBe(true);
    expect(
      invalidate({ type: "file", targetNodeId: "file:tpl.txt" }, graph).has("macro:proj/a"),
    ).toBe(true);
    expect(invalidateByPath("tpl.txt", graph).has("macro:proj/a")).toBe(true);
  });

  it("skips malformed graph edges in cycle detection", () => {
    const graph = {
      nodes: new Map<string, { id: string; kind: string; macroId?: string }>([
        ["macro:a", { id: "macro:a", kind: "macro", macroId: "a" }],
        ["file:f", { id: "file:f", kind: "file" }],
        ["state:s", { id: "state:s", kind: "state" }],
        ["state:owned", { id: "state:owned", kind: "state" }],
      ]),
      edges: new Set([
        { from: "missing", to: "state:s", type: "depends" },
        { from: "file:f", to: "state:s", type: "depends" },
        { from: "macro:a", to: "state:missing", type: "depends" },
        { from: "macro:a", to: "file:f", type: "depends" },
        { from: "macro:a", to: "state:owned", type: "depends" },
        { from: "macro:a", to: "state:s", type: "reads" },
      ]) as never,
      stateOwners: new Map([["state:owned", "a"]]),
    };
    expect(findStateDependencyCycles(graph as never)).toEqual([]);
  });

  it("scans local module closures and hashes them", () => {
    const root = tempDir("closure");
    writeFileSync(
      join(root, "entry.js"),
      'import "./a.js";\nexport { x } from "./missing";\nconst y = require("./sub");\nimport "pkg";\n',
    );
    writeFileSync(join(root, "a.js"), "const z = 1;\n");
    const sub = join(root, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, "index.js"), "export default 1;\n");
    const closure = scanLocalModuleClosure(join(root, "entry.js"));
    expect(closure.files.some((file) => file.endsWith("a.js"))).toBe(true);
    expect(closure.files.some((file) => file.endsWith("missing"))).toBe(true);
    expect(closure.files.some((file) => file.endsWith("index.js"))).toBe(true);
    expect(closure.hash.length).toBeGreaterThan(0);
    expect(hashClosureFiles(closure.files)).toBe(closure.hash);
    expect(hashClosureFiles([join(root, "does-not-exist.js")]).length).toBeGreaterThan(0);
    expect(hashModuleClosures([join(root, "entry.js")]).length).toBeGreaterThan(0);
    const missing = scanLocalModuleClosure(join(root, "nope.js"));
    expect(missing.files.length).toBe(1);
  });
});
