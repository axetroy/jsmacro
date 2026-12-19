/**
 * Unified JavaScript AST model for JSMacro.
 *
 * The model is ESTree-aligned but adds JSMacro-specific fields: `span`,
 * `context`, `origin`, optional `comments` / `metadata`. No TypeScript nodes
 * belong to this model (ADR-013).
 *
 * @packageDocumentation
 */

/** Runtime list of node types supported by the Core out of the box. */
export const KNOWN_NODE_TYPES = [
  "Program",
  "Identifier",
  "PrivateIdentifier",
  "Literal",
  "ThisExpression",
  "Super",
  "ExpressionStatement",
  "BlockStatement",
  "EmptyStatement",
  "VariableDeclaration",
  "VariableDeclarator",
  "FunctionDeclaration",
  "ClassDeclaration",
  "ReturnStatement",
  "IfStatement",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
  "WhileStatement",
  "DoWhileStatement",
  "BreakStatement",
  "ContinueStatement",
  "ThrowStatement",
  "TryStatement",
  "CatchClause",
  "SwitchStatement",
  "SwitchCase",
  "LabeledStatement",
  "DebuggerStatement",
  "WithStatement",
  "CallExpression",
  "NewExpression",
  "MemberExpression",
  "BinaryExpression",
  "LogicalExpression",
  "UnaryExpression",
  "UpdateExpression",
  "AssignmentExpression",
  "ConditionalExpression",
  "ArrowFunctionExpression",
  "FunctionExpression",
  "ClassExpression",
  "ClassBody",
  "ObjectExpression",
  "ArrayExpression",
  "TemplateLiteral",
  "TemplateElement",
  "TaggedTemplateExpression",
  "SpreadElement",
  "RestElement",
  "AssignmentPattern",
  "ObjectPattern",
  "ArrayPattern",
  "AwaitExpression",
  "YieldExpression",
  "SequenceExpression",
  "ParenthesizedExpression",
  "ChainExpression",
  "MetaProperty",
  "Property",
  "MethodDefinition",
  "PropertyDefinition",
  "StaticBlock",
  "ImportDeclaration",
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "ExportAllDeclaration",
  "ExportSpecifier",
  "ImportExpression",
  "ImportAttribute",
  "JSXElement",
  "JSXFragment",
  "JSXAttribute",
  "JSXSpreadAttribute",
  "JSXIdentifier",
  "JSXMemberExpression",
  "JSXNamespacedName",
  "JSXExpressionContainer",
  "JSXText",
  "JSXSpreadChild",
] as const;

/** Node types supported by the Core out of the box. */
export type KnownNodeType = (typeof KNOWN_NODE_TYPES)[number];

/** Open union: plugins may register additional node types via `CompilerPlugin.nodes`. */
export type NodeType = KnownNodeType | (string & {});

/** Syntax context of a node; determines where the node may be inserted. */
export type NodeContext = "expression" | "statement" | "declaration" | "template" | "program";

/** A span in a source file. Line numbers start at 1, columns at 0. */
export interface SourceSpan {
  sourceId: string;
  start: number;
  end: number;
  line: number;
  column: number;
}

/** Origin of an AST node, used for Source Map and diagnostics. */
export type NodeOrigin =
  | { kind: "source"; span: SourceSpan }
  | { kind: "quote"; macroId: string; templateSpan: SourceSpan }
  | { kind: "synthetic"; macroId: string };

/** A source comment attached to a node. */
export interface Comment {
  type: "Line" | "Block";
  value: string;
  span?: SourceSpan;
}

/** Source location compatible with astring's Source Map support. */
export interface SourceLocation {
  start: { line: number; column: number };
  end: { line: number; column: number };
}

/** Common fields on every JSMacro AST node. */
export interface NodeBase {
  type: NodeType;
  span: SourceSpan;
  comments?: Comment[];
  context: NodeContext;
  origin: NodeOrigin;
  metadata?: Record<string, unknown>;
  /** Source location used by the code generator. */
  loc?: SourceLocation;
}

/** Generic AST node. Node-specific fields are described by the shapes below. */
export interface ASTNode extends NodeBase {
  [field: string]: unknown;
}

export type Expression = ASTNode;
export type Statement = ASTNode;
export type Declaration = ASTNode;
export type DeclarationStatement = ASTNode;

export interface Program extends ASTNode {
  type: "Program";
  body: Statement[];
  sourceType: "script" | "module";
}

export interface Identifier extends ASTNode {
  type: "Identifier";
  name: string;
}

export interface PrivateIdentifier extends ASTNode {
  type: "PrivateIdentifier";
  name: string;
}

export interface Literal extends ASTNode {
  type: "Literal";
  value: string | number | boolean | null | bigint;
  raw?: string;
  regex?: { pattern: string; flags: string };
}

export interface SpreadElement extends ASTNode {
  type: "SpreadElement";
  argument: Expression;
}

export interface CallExpression extends ASTNode {
  type: "CallExpression";
  callee: Expression;
  arguments: Array<Expression | SpreadElement>;
  optional?: boolean;
}

export interface NewExpression extends ASTNode {
  type: "NewExpression";
  callee: Expression;
  arguments: Array<Expression | SpreadElement>;
}

export interface MemberExpression extends ASTNode {
  type: "MemberExpression";
  object: Expression;
  property: Expression | Identifier | PrivateIdentifier;
  computed: boolean;
  optional?: boolean;
}

export interface BinaryExpression extends ASTNode {
  type: "BinaryExpression";
  operator: string;
  left: Expression;
  right: Expression;
}

export interface LogicalExpression extends ASTNode {
  type: "LogicalExpression";
  operator: "&&" | "||" | "??";
  left: Expression;
  right: Expression;
}

export interface UnaryExpression extends ASTNode {
  type: "UnaryExpression";
  operator: string;
  argument: Expression;
  prefix: boolean;
}

export interface UpdateExpression extends ASTNode {
  type: "UpdateExpression";
  operator: "++" | "--";
  argument: Expression;
  prefix: boolean;
}

export interface AssignmentExpression extends ASTNode {
  type: "AssignmentExpression";
  operator: string;
  left: Expression;
  right: Expression;
}

export interface ConditionalExpression extends ASTNode {
  type: "ConditionalExpression";
  test: Expression;
  consequent: Expression;
  alternate: Expression;
}

export interface ArrowFunctionExpression extends ASTNode {
  type: "ArrowFunctionExpression";
  params: ASTNode[];
  body: Expression | ASTNode;
  expression?: boolean;
  async?: boolean;
}

export interface FunctionExpression extends ASTNode {
  type: "FunctionExpression";
  id?: Identifier | null;
  params: ASTNode[];
  body: ASTNode;
  async?: boolean;
  generator?: boolean;
}

export interface FunctionDeclaration extends ASTNode {
  type: "FunctionDeclaration";
  id: Identifier | null;
  params: ASTNode[];
  body: ASTNode;
  async?: boolean;
  generator?: boolean;
}

export interface Property extends ASTNode {
  type: "Property";
  key: Expression;
  value: Expression;
  computed: boolean;
  kind: "init" | "get" | "set";
  method: boolean;
  shorthand: boolean;
}

export interface ObjectExpression extends ASTNode {
  type: "ObjectExpression";
  properties: Property[];
}

export interface ArrayExpression extends ASTNode {
  type: "ArrayExpression";
  elements: Array<Expression | null>;
}

export interface TemplateElement extends ASTNode {
  type: "TemplateElement";
  value: { raw: string; cooked: string };
  tail?: boolean;
}

export interface TemplateLiteral extends ASTNode {
  type: "TemplateLiteral";
  quasis: TemplateElement[];
  expressions: Expression[];
}

export interface TaggedTemplateExpression extends ASTNode {
  type: "TaggedTemplateExpression";
  tag: Expression;
  quasi: TemplateLiteral;
}

export interface ImportExpression extends ASTNode {
  type: "ImportExpression";
  source: Expression;
}

export interface ImportDeclaration extends ASTNode {
  type: "ImportDeclaration";
  specifiers: ASTNode[];
  source: Literal;
  attributes?: ASTNode[];
}

export interface VariableDeclaration extends ASTNode {
  type: "VariableDeclaration";
  kind: "var" | "let" | "const";
  declarations: ASTNode[];
}

export interface BlockStatement extends ASTNode {
  type: "BlockStatement";
  body: Statement[];
}

export interface IfStatement extends ASTNode {
  type: "IfStatement";
  test: Expression;
  consequent: Statement;
  alternate?: Statement | null;
}

export interface ReturnStatement extends ASTNode {
  type: "ReturnStatement";
  argument?: Expression | null;
}

export interface ThrowStatement extends ASTNode {
  type: "ThrowStatement";
  argument: Expression;
}

/** A read-only object of serialisable literal values. */
export interface LiteralObject {
  readonly [key: string]: LiteralValue;
}

/** Literal values that can be serialised safely at compile time. */
export type LiteralValue =
  string | number | boolean | null | bigint | readonly LiteralValue[] | LiteralObject;

/** A single source file in a compilation unit. */
export interface SourceFile {
  path: string;
  sourceId: string;
  text: string;
  ast: Program;
  hash: string;
}
