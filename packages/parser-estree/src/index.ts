import * as espree from "espree";
import type {
  ASTNode,
  Comment,
  NodeContext,
  ParserAdapter,
  ParserOptions,
  Program,
  SourceLocation,
  SourceSpan,
} from "@jsmacro/core";

const EXPRESSION_TYPES = new Set([
  "Identifier",
  "PrivateIdentifier",
  "Literal",
  "ThisExpression",
  "Super",
  "ArrayExpression",
  "ObjectExpression",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassExpression",
  "CallExpression",
  "NewExpression",
  "MemberExpression",
  "ChainExpression",
  "BinaryExpression",
  "LogicalExpression",
  "UnaryExpression",
  "UpdateExpression",
  "AssignmentExpression",
  "ConditionalExpression",
  "SequenceExpression",
  "TemplateLiteral",
  "TaggedTemplateExpression",
  "AwaitExpression",
  "YieldExpression",
  "ImportExpression",
  "MetaExpression",
  "MetaProperty",
  "ParenthesizedExpression",
  "JSXElement",
  "JSXFragment",
  "JSXIdentifier",
  "JSXMemberExpression",
  "JSXNamespacedName",
  "JSXExpressionContainer",
  "JSXSpreadChild",
  "JSXText",
]);

const STATEMENT_TYPES = new Set([
  "ExpressionStatement",
  "BlockStatement",
  "EmptyStatement",
  "DebuggerStatement",
  "WithStatement",
  "ReturnStatement",
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
  "IfStatement",
  "SwitchStatement",
  "ThrowStatement",
  "TryStatement",
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "VariableDeclaration",
  "FunctionDeclaration",
  "ClassDeclaration",
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "ExportAllDeclaration",
]);

const DECLARATION_TYPES = new Set([
  "VariableDeclarator",
  "FunctionDeclaration",
  "ClassDeclaration",
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
  "MethodDefinition",
  "PropertyDefinition",
  "StaticBlock",
]);

/** Map an ESTree node type to its JSMacro syntax context. */
export function nodeContext(type: string): NodeContext {
  if (type === "Program") return "program";
  if (type === "TemplateElement") return "template";
  if (EXPRESSION_TYPES.has(type)) return "expression";
  if (DECLARATION_TYPES.has(type)) return "declaration";
  if (STATEMENT_TYPES.has(type)) return "statement";
  return "expression";
}

function toSpan(
  range: [number, number] | undefined,
  loc: { start: { line: number; column: number } } | undefined,
  sourceId: string,
): SourceSpan {
  return {
    sourceId,
    start: range?.[0] ?? 0,
    end: range?.[1] ?? 0,
    line: loc?.start.line ?? 1,
    column: loc?.start.column ?? 0,
  };
}

function convertComments(comments: unknown, sourceId: string): Comment[] | undefined {
  if (!Array.isArray(comments) || comments.length === 0) return undefined;
  return comments.map((raw) => {
    const comment = raw as {
      type?: string;
      value?: string;
      range?: [number, number];
      loc?: { start: { line: number; column: number } };
    };
    return {
      type: comment.type === "Block" ? "Block" : "Line",
      value: comment.value ?? "",
      span: toSpan(comment.range, comment.loc, sourceId),
    };
  });
}

/** Recursively convert an ESTree node into a JSMacro node. */
function convert(value: unknown, sourceId: string): unknown {
  if (Array.isArray(value)) return value.map((item) => convert(item, sourceId));
  if (value === null || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  if (typeof object.type !== "string") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(object)) out[key] = convert(item, sourceId);
    return out;
  }

  const span = toSpan(
    object.range as [number, number] | undefined,
    object.loc as { start: { line: number; column: number } } | undefined,
    sourceId,
  );
  const loc = object.loc as SourceLocation | undefined;
  const out: Record<string, unknown> = { ...object };
  delete out.range;
  delete out.start;
  delete out.end;

  for (const [key, item] of Object.entries(object)) {
    if (key === "loc" || key === "range" || key === "comments" || key === "tokens") continue;
    out[key] = convert(item, sourceId);
  }

  out.span = span;
  out.loc = loc;
  out.context = nodeContext(String(object.type));
  out.origin = { kind: "source", span };
  return out;
}

/** Default ESTree parser adapter (JS + optional JSX). */
export class EstreeParserAdapter implements ParserAdapter {
  readonly name = "@jsmacro/parser-estree";

  parse(text: string, options: ParserOptions): Program {
    const ecmaFeatures: Record<string, boolean> = {};
    if (options.plugins.includes("jsx")) ecmaFeatures.jsx = true;
    const ast = espree.parse(text, {
      ecmaVersion: "latest",
      sourceType: options.sourceType,
      ecmaFeatures,
      range: true,
      loc: true,
      comment: true,
      tokens: false,
    }) as unknown as Record<string, unknown>;

    const converted = convert(ast, options.sourceId) as ASTNode;
    const comments = convertComments(ast.comments, options.sourceId);
    if (comments) converted.comments = comments;
    return converted as Program;
  }
}

/** Create a parser adapter instance. */
export function createParserAdapter(): ParserAdapter {
  return new EstreeParserAdapter();
}

export default EstreeParserAdapter;
