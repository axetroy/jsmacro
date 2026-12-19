import type {
  ASTNode,
  ArrayExpression,
  ArrowFunctionExpression,
  BinaryExpression,
  BlockStatement,
  CallExpression,
  ConditionalExpression,
  Expression,
  Identifier,
  IfStatement,
  ImportExpression,
  Literal,
  LogicalExpression,
  MemberExpression,
  NewExpression,
  ObjectExpression,
  Property,
  Program,
  ReturnStatement,
  SourceFile,
  SourceSpan,
  TemplateElement,
  TemplateLiteral,
  ThrowStatement,
  UnaryExpression,
  UpdateExpression,
  AssignmentExpression,
  VariableDeclaration,
  NodeType,
  Statement,
  Declaration,
} from "./ast.js";
import type { DiagnosticAPI } from "./diagnostic.js";
import type {
  MacroArtifact,
  EvalResult,
  InvokeOptions,
  MacroDefinition,
  MacroIdentity,
  MacroInput,
  MacroInputOf,
  MacroPhase,
  MacroOutput,
  MacroOutputObject,
} from "./macro.js";
import type { JSMacroConfig } from "./config.js";

/** Function-style AST builder. */
export interface ASTFactory {
  identifier(name: string): Identifier;
  literal(value: string | number | boolean | null | bigint): Literal;
  templateLiteral(quasis: string[], expressions: Expression[]): TemplateLiteral;
  call(callee: Expression, args: Expression[]): CallExpression;
  member(object: Expression, property: string | Expression): MemberExpression;
  binary(op: string, left: Expression, right: Expression): BinaryExpression;
  conditional(
    test: Expression,
    consequent: Expression,
    alternate: Expression,
  ): ConditionalExpression;
  arrow(params: Identifier[], body: Expression | BlockStatement): ArrowFunctionExpression;
  object(properties: Property[]): ObjectExpression;
  array(elements: Expression[]): ArrayExpression;
  block(statements: Statement[]): BlockStatement;
  if(test: Expression, consequent: Statement, alternate?: Statement): IfStatement;
  return(value?: Expression): ReturnStatement;
  throw(value?: Expression): ThrowStatement;
  variable(kind: "var" | "let" | "const", name: string, init?: Expression): VariableDeclaration;
  uniqueIdentifier(hint?: string): Identifier;
  /** Construct a `new` expression. Quoted because `new` is a construct-signature keyword. */
  "new"(callee: Expression, args: Expression[]): NewExpression;
  unary(op: string, argument: Expression): UnaryExpression;
  logical(op: string, left: Expression, right: Expression): LogicalExpression;
  update(op: string, argument: Expression, prefix?: boolean): UpdateExpression;
  assignment(op: string, left: Expression, right: Expression): AssignmentExpression;
  import(specifier: Expression): ImportExpression;
  templateElement(raw: string, cooked: string): TemplateElement;
  clone(node: ASTNode): ASTNode;
}

/** Template-style AST builder; each entry uses its own parser start symbol. */
export interface QuoteAPI {
  (strings: TemplateStringsArray, ...values: unknown[]): Expression;
  statement(strings: TemplateStringsArray, ...values: unknown[]): Statement;
  declaration(strings: TemplateStringsArray, ...values: unknown[]): Declaration;
  program(strings: TemplateStringsArray, ...values: unknown[]): Program;
}

/** Compile-time read-only view of the project's files. */
export interface SourceAPI {
  readFile(path: string): string | undefined;
  listFiles(glob: string): string[];
  fileHash(path: string): string | undefined;
  readonly projectRoot: string;
  readonly currentFile: SourceFile;
}

/** Compile-time shared state, namespaced by macro id. */
export interface SharedStateAPI {
  get<T>(key: string, owner?: string): T | undefined;
  set<T>(key: string, value: T): void;
  has(key: string, owner?: string): boolean;
  delete(key: string, owner?: string): boolean;
  readonly phase: MacroPhase;
}

/** Global in-memory metadata, shared by macros, phases and plugins. */
export interface MacroMetadataAPI {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  keys(): string[];
  snapshot(): Readonly<Record<string, unknown>>;
}

/** Everything a macro can access while expanding. No capability gates exist. */
export interface MacroContext {
  ast: ASTFactory;
  quote: QuoteAPI;
  diagnostics: DiagnosticAPI;
  source: SourceAPI;
  config: Readonly<JSMacroConfig>;
  invoke(macroId: string, input: MacroInput, options?: InvokeOptions): Promise<MacroOutputObject>;
  resolveMacro(name: string): MacroIdentity | undefined;
  state: SharedStateAPI;
  meta: MacroMetadataAPI;
  node(type: NodeType, props: Record<string, unknown>): ASTNode;
  evaluate(expr: Expression): EvalResult;
  optimize(node: ASTNode): ASTNode;
  uniqueIdentifier(hint?: string): Identifier;
}

/** Minimal registry surface used by `ctx.resolveMacro()` and the expander. */
export interface MacroRegistryLike {
  getById(id: string): { definition: MacroDefinition; identity: MacroIdentity } | undefined;
  getByExport(name: string): { definition: MacroDefinition; identity: MacroIdentity } | undefined;
  getExportNames(): readonly string[];
}

/** Minimal runtime surface used by the expander. */
export interface MacroRuntimeLike {
  run(
    macro: MacroDefinition,
    ctx: MacroContext,
    input: MacroInput,
  ): MacroOutput | Promise<MacroOutput> | undefined;
}

/** Minimal source-map builder surface used by replacement. */
export interface SourceMapBuilder {
  addMapping(generated: { line: number; column: number }, original: SourceSpan): void;
  toJSON(): unknown;
  toString(): string;
}

/** Shared compilation environment. */
export interface CompileEnv {
  registry: MacroRegistryLike;
  runtime: MacroRuntimeLike;
  sourceFiles: SourceFile[];
  diagnostics: DiagnosticAPI;
  sourceMap: SourceMapBuilder;
  source: SourceAPI;
  config: Readonly<JSMacroConfig>;
  meta: MacroMetadataAPI;
  projectRoot: string;
  /** Parser adapter used by Quote templates. */
  parser?: import("../compiler/parser.js").ParserAdapter;
  /** Node types registered by compiler plugins (in addition to built-ins). */
  nodeTypes?: ReadonlySet<string>;
  /** Pure evaluators registered by compiler plugins. */
  evaluators?: readonly import("./macro.js").PureEvaluator[];
  /** Active debugger controller when debug mode is enabled. */
  debug?: import("../debugger/controller.js").DebugController;
  /** Tracks state declared as dependencies for cache keys. */
  markStateDependency?(key: string): void;
  /** Marks the current file as ineligible for file caching. */
  markNoCache?(): void;
}

/** Re-exported for convenience in macro implementations. */
export type { MacroArtifact, MacroInputOf, MacroOutputObject };
