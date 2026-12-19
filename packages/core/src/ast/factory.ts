import type {
  ASTNode,
  ASTFactory,
  ArrayExpression,
  ArrowFunctionExpression,
  BinaryExpression,
  BlockStatement,
  CallExpression,
  ConditionalExpression,
  Identifier,
  IfStatement,
  ImportExpression,
  Literal,
  LogicalExpression,
  MemberExpression,
  NewExpression,
  NodeContext,
  ObjectExpression,
  ReturnStatement,
  SourceLocation,
  SourceSpan,
  TemplateElement,
  TemplateLiteral,
  ThrowStatement,
  UnaryExpression,
  UpdateExpression,
  AssignmentExpression,
  VariableDeclaration,
} from "../types/index.js";

export interface FactoryOptions {
  macroId: string;
  /** Span of the macro call; every synthetic node maps here by default. */
  span: SourceSpan;
  /** Optional explicit location; derived from `span` when omitted. */
  loc?: SourceLocation;
  /** Shared unique-identifier generator. */
  unique?: UniqueIdGenerator;
}

/** Monotonic identifier generator scoped to one compilation unit. */
export class UniqueIdGenerator {
  private counter = 0;
  private readonly used: Set<string>;

  constructor(used: Iterable<string> = []) {
    this.used = new Set(used);
  }

  reserve(name: string): void {
    this.used.add(name);
  }

  /** Create an independent copy with the same counter and used-name set. */
  clone(): UniqueIdGenerator {
    const copy = new UniqueIdGenerator();
    copy.counter = this.counter;
    for (const name of this.used) copy.used.add(name);
    return copy;
  }

  next(hint = "tmp"): string {
    let name: string;
    do {
      this.counter += 1;
      name = `_${hint}$${this.counter}`;
    } while (this.used.has(name));
    this.used.add(name);
    return name;
  }
}

/** Deep-clone a node, marking every cloned node as synthetic for this macro. */
function cloneNode(node: ASTNode, macroId: string, span: SourceSpan, loc: SourceLocation): ASTNode {
  if (Array.isArray(node)) {
    return node.map((item) => cloneNode(item, macroId, span, loc)) as unknown as ASTNode;
  }
  if (node === null || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "span" || key === "origin" || key === "loc") continue;
    if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item && typeof item === "object" && "type" in item
          ? cloneNode(item as ASTNode, macroId, span, loc)
          : structuredCloneSafe(item),
      );
    } else if (value && typeof value === "object" && "type" in value) {
      out[key] = cloneNode(value as ASTNode, macroId, span, loc);
    } else {
      out[key] = structuredCloneSafe(value);
    }
  }
  return {
    ...out,
    span,
    loc,
    context: node.context,
    origin: { kind: "synthetic", macroId },
  } as ASTNode;
}

function structuredCloneSafe<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

/** Create a single synthetic node with the call site's source mapping. */
export function createSyntheticNode(
  type: string,
  props: Record<string, unknown>,
  macroId: string,
  span: SourceSpan,
  context: NodeContext = "expression",
): ASTNode {
  return {
    type,
    ...props,
    span,
    loc: {
      start: { line: span.line, column: span.column },
      end: { line: span.line, column: span.column },
    },
    context,
    origin: { kind: "synthetic", macroId },
  } as ASTNode;
}

/** Create a function-style AST factory bound to a macro call site. */
export function createASTFactory(options: FactoryOptions): ASTFactory {
  const loc: SourceLocation = options.loc ?? {
    start: { line: options.span.line, column: options.span.column },
    end: { line: options.span.line, column: options.span.column },
  };
  const unique = options.unique ?? new UniqueIdGenerator();
  const synthetic = (
    type: string,
    props: Record<string, unknown>,
    context: NodeContext,
  ): ASTNode => ({
    type,
    ...props,
    span: options.span,
    loc,
    context,
    origin: { kind: "synthetic", macroId: options.macroId },
  });

  const factory: ASTFactory = {
    identifier(name) {
      return synthetic("Identifier", { name }, "expression") as Identifier;
    },
    literal(value) {
      if (typeof value === "bigint") {
        return synthetic(
          "Literal",
          { value, raw: `${value.toString()}n` },
          "expression",
        ) as Literal;
      }
      return synthetic("Literal", { value }, "expression") as Literal;
    },
    templateLiteral(quasis, expressions) {
      return synthetic(
        "TemplateLiteral",
        {
          quasis: quasis.map((raw, index) =>
            synthetic(
              "TemplateElement",
              { value: { raw, cooked: raw }, tail: index === quasis.length - 1 },
              "template",
            ),
          ),
          expressions,
        },
        "expression",
      ) as TemplateLiteral;
    },
    call(callee, args) {
      return synthetic(
        "CallExpression",
        { callee, arguments: args, optional: false },
        "expression",
      ) as CallExpression;
    },
    member(object, property) {
      const prop = typeof property === "string" ? factory.identifier(property) : property;
      return synthetic(
        "MemberExpression",
        { object, property: prop, computed: typeof property !== "string", optional: false },
        "expression",
      ) as MemberExpression;
    },
    binary(op, left, right) {
      return synthetic(
        "BinaryExpression",
        { operator: op, left, right },
        "expression",
      ) as BinaryExpression;
    },
    conditional(test, consequent, alternate) {
      return synthetic(
        "ConditionalExpression",
        { test, consequent, alternate },
        "expression",
      ) as ConditionalExpression;
    },
    arrow(params, body) {
      return synthetic(
        "ArrowFunctionExpression",
        {
          id: null,
          params,
          body,
          expression: body.type !== "BlockStatement",
          async: false,
          generator: false,
        },
        "expression",
      ) as ArrowFunctionExpression;
    },
    object(properties) {
      return synthetic("ObjectExpression", { properties }, "expression") as ObjectExpression;
    },
    array(elements) {
      return synthetic("ArrayExpression", { elements }, "expression") as ArrayExpression;
    },
    block(statements) {
      return synthetic("BlockStatement", { body: statements }, "statement") as BlockStatement;
    },
    if(test, consequent, alternate) {
      return synthetic(
        "IfStatement",
        { test, consequent, alternate: alternate ?? null },
        "statement",
      ) as IfStatement;
    },
    return(value) {
      return synthetic(
        "ReturnStatement",
        { argument: value ?? null },
        "statement",
      ) as ReturnStatement;
    },
    throw(value) {
      return synthetic(
        "ThrowStatement",
        { argument: value ?? factory.identifier("undefined") },
        "statement",
      ) as ThrowStatement;
    },
    variable(kind, name, init) {
      const id = factory.identifier(name);
      return synthetic(
        "VariableDeclaration",
        {
          kind,
          declarations: [
            synthetic("VariableDeclarator", { id, init: init ?? null }, "declaration"),
          ],
        },
        "statement",
      ) as VariableDeclaration;
    },
    uniqueIdentifier(hint) {
      const name = unique.next(hint);
      return factory.identifier(name);
    },
    new(callee, args) {
      return synthetic("NewExpression", { callee, arguments: args }, "expression") as NewExpression;
    },
    unary(op, argument) {
      return synthetic(
        "UnaryExpression",
        { operator: op, argument, prefix: true },
        "expression",
      ) as UnaryExpression;
    },
    logical(op, left, right) {
      return synthetic(
        "LogicalExpression",
        { operator: op, left, right },
        "expression",
      ) as LogicalExpression;
    },
    update(op, argument, prefix = false) {
      return synthetic(
        "UpdateExpression",
        { operator: op, argument, prefix },
        "expression",
      ) as UpdateExpression;
    },
    assignment(op, left, right) {
      return synthetic(
        "AssignmentExpression",
        { operator: op, left, right },
        "expression",
      ) as AssignmentExpression;
    },
    import(specifier) {
      return synthetic("ImportExpression", { source: specifier }, "expression") as ImportExpression;
    },
    templateElement(raw, cooked) {
      return synthetic(
        "TemplateElement",
        { value: { raw, cooked } },
        "template",
      ) as TemplateElement;
    },
    clone(node) {
      return cloneNode(node, options.macroId, options.span, loc);
    },
  };
  return factory;
}
