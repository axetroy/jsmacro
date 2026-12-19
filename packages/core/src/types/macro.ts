import type {
  ASTNode,
  Expression,
  LiteralValue,
  NodeOrigin,
  NodeType,
  Program,
  SourceFile,
  SourceSpan,
  Statement,
} from "./ast.js";
import type { Diagnostic, DiagnosticAPI } from "./diagnostic.js";
import type { JSMacroConfig } from "./config.js";
import type { MacroContext, MacroMetadataAPI, SharedStateAPI } from "./context.js";

/** Core built-in macro kinds. */
export type KnownMacroKind = "call" | "tagged" | "declaration";
/** Open union: plugins may register custom kinds via `CompilerPlugin.kinds`. */
export type MacroKind = KnownMacroKind | (string & {});
/** Macro execution phase; the order is fixed: collect → transform → emit. */
export type MacroPhase = "collect" | "transform" | "emit";

/** Identity of a macro, uniquely determined by a four-tuple. */
export interface MacroIdentity {
  package: string;
  name: string;
  version: string;
  id: string;
}

/** Common fields of every macro input. */
export interface MacroInputBase {
  node: ASTNode;
  span: SourceSpan;
  macro: MacroIdentity;
  scope: ScopeRef;
}

/** Input for call macros. */
export interface CallMacroInput extends MacroInputBase {
  kind: "call";
  callee: Expression;
  arguments: Array<Expression | ASTNode>;
}

/** Input for tagged-template macros. */
export interface TaggedMacroInput extends MacroInputBase {
  kind: "tagged";
  tag: Expression;
  quasis: Array<{ raw: string; cooked: string; span: SourceSpan }>;
  expressions: Expression[];
}

/** Input for declaration macros. */
export interface DeclarationMacroInput extends MacroInputBase {
  kind: "declaration";
  declaration: ASTNode;
  name: Expression | undefined;
  initializer: Expression | undefined;
}

/** Base input for custom (plugin-provided) kinds. */
export interface CustomMacroInput extends MacroInputBase {
  kind: string;
  [key: string]: unknown;
}

/** Declaration-merged map from kind to input type. */
export interface MacroInputMap {
  call: CallMacroInput;
  tagged: TaggedMacroInput;
  declaration: DeclarationMacroInput;
}

/** Union of all known macro inputs. */
export type MacroInput = MacroInputMap[keyof MacroInputMap] | CustomMacroInput;

/** Resolve the input type of a macro kind. */
export type MacroInputOf<K extends MacroKind> = K extends keyof MacroInputMap
  ? MacroInputMap[K]
  : CustomMacroInput;

/** Serializable view of a lexical scope. */
export interface ScopeRef {
  readonly id: string;
  readonly parent?: ScopeRef;
  readonly kind: "program" | "function" | "block" | "class" | "macro-generated";
  readonly bindings: ReadonlySet<string>;
}

/** Result of `ctx.evaluate()`. */
export interface EvalResult {
  kind: "value" | "unsupported" | "failed";
  value?: LiteralValue;
  node?: ASTNode;
  reason?: string;
}

/** Macro-generated auxiliary file, committed by Core in the emit phase. */
export interface MacroArtifact {
  path: string;
  content: string;
  origin: NodeOrigin;
  contentType?: "js" | "json" | "text";
}

/** Extended macro output. */
export interface MacroOutputObject {
  ast?: ASTNode | ASTNode[];
  artifacts?: MacroArtifact[];
}

/** Macro output forms; a bare node or node array is equivalent to `{ ast }`. */
export type MacroOutput = ASTNode | ASTNode[] | MacroOutputObject;

/** Statically analysable options validator. */
export interface OptionsSchema<T> {
  parse(value: unknown): T;
  default?: T;
  description?: string;
}

/** Optional declarations of external inputs, used only for cache keys. */
export interface MacroDependencies {
  files?: string[];
  env?: string[];
}

/** A complete macro definition, produced by `defineMacro()`. */
export interface MacroDefinition<K extends MacroKind = MacroKind, O = unknown> {
  id?: string;
  kind: K;
  dependencies?: MacroDependencies;
  stateDependencies?: string[];
  /** Local modules statically imported by the macro module (caching.md §2). */
  moduleImports?: string[];
  cache?: boolean;
  phase?: MacroPhase;
  options?: OptionsSchema<O>;
  state?: Record<string, unknown>;
  cacheKey?(ctx: MacroContext, input: MacroInputOf<K>): string | Promise<string>;
  onProgramStart?(ctx: ProgramContext): void | Promise<void>;
  onProgramEnd?(ctx: ProgramContext): void | MacroOutputObject | Promise<void | MacroOutputObject>;
  expand(ctx: MacroContext, input: MacroInputOf<K>): MacroOutput | Promise<MacroOutput>;
  fallback?(ctx: MacroContext, input: MacroInputOf<K>): MacroOutput | Promise<MacroOutput>;
}

/** A macro registration with optional per-macro options. */
export interface MacroRegistration {
  macro: MacroDefinition;
  options?: Record<string, unknown>;
}

/** Recursive macro configuration; may contain namespaces and registrations. */
export interface MacrosConfig {
  [key: string]: MacroDefinition | MacroRegistration | MacrosConfig;
}

/** Context passed to program-level hooks. */
export interface ProgramContext {
  program: Program;
  sourceFiles: readonly SourceFile[];
  phase: MacroPhase;
  state: SharedStateAPI;
  meta: MacroMetadataAPI;
  diagnostics: DiagnosticAPI;
  config: Readonly<JSMacroConfig>;
}

/** Optional arguments of `ctx.invoke()`. */
export interface InvokeOptions {
  allowArtifacts?: boolean;
}

/** A pure, deterministic, synchronous evaluator registered by a plugin. */
export interface PureEvaluator {
  name: string;
  test(node: ASTNode): boolean;
  evaluate(node: ASTNode, ctx: MacroContext): EvalResult;
}

/** Recogniser and validator for a custom macro kind. */
export interface KindHandler {
  kind: string;
  discover(node: ASTNode, env: import("./context.js").CompileEnv): MacroCallCandidate | undefined;
  validate(output: MacroOutputObject, call: MacroCall): void;
}

/** Validator and printer for a plugin-provided AST node type. */
export interface NodeHandler {
  type: string;
  compat: string;
  validate(node: ASTNode, env: import("./context.js").CompileEnv): void;
  print(node: ASTNode, codegen: { print(node: ASTNode): string }): string;
}

/** Context passed to a custom node printer. */
export interface CodegenContext {
  print(node: ASTNode): string;
}

/** Compiler plugin hooks. All may be async; Core awaits only thenables. */
export interface PluginHooks {
  onConfig?(
    config: JSMacroConfig,
    env: import("./context.js").CompileEnv,
  ): JSMacroConfig | Promise<JSMacroConfig>;
  onParse?(source: SourceFile, env: import("./context.js").CompileEnv): Program | Promise<Program>;
  onResolve?(
    specifier: string,
    importer: string,
    env: import("./context.js").CompileEnv,
  ): Resolution | undefined | Promise<Resolution | undefined>;
  onDiscover?(
    node: ASTNode,
    env: import("./context.js").CompileEnv,
  ): MacroCallCandidate[] | undefined | Promise<MacroCallCandidate[] | undefined>;
  onExpand?(
    call: MacroCall,
    output: MacroOutputObject,
    env: import("./context.js").CompileEnv,
  ): MacroOutputObject | Promise<MacroOutputObject>;
  onValidate?(
    call: MacroCall,
    output: MacroOutputObject,
    env: import("./context.js").CompileEnv,
  ): void | Promise<void>;
  onEmit?(
    program: Program,
    artifacts: MacroArtifact[],
    env: import("./context.js").CompileEnv,
  ): EmittedFile[] | Promise<EmittedFile[]>;
}

/** Compiler plugin manifest. */
export interface CompilerPlugin {
  name: string;
  version?: string;
  kinds?: KindHandler[];
  nodes?: NodeHandler[];
  evaluators?: PureEvaluator[];
  hooks?: PluginHooks;
}

/** Module resolution result. */
export interface Resolution {
  specifier: string;
  resolved: string;
  kind: "module" | "macro" | "external";
}

/** Final emitted file. */
export interface EmittedFile {
  path: string;
  content: string;
  sourceMap?: string;
}

/** Import binding tracked for import elimination. */
export interface ImportBinding {
  localName: string;
  exportName: string;
  source: "jsmacro" | string;
  macroId?: string;
  runtimeUsage: number;
  macroUsage: number;
  span: SourceSpan;
}

/** A macro call queued for expansion. */
export interface MacroCall {
  callId: string;
  macroId: string;
  macro: MacroDefinition;
  identity: MacroIdentity;
  node: ASTNode;
  input: MacroInput;
  span: SourceSpan;
  scope: ScopeRef;
  chain: readonly string[];
  /** True when the call was created during expansion or via `ctx.invoke()`. */
  nonStatic?: boolean;
}

/** Candidate returned by a discovery handler; Core fills in chain/callId. */
export interface MacroCallCandidate {
  macroId: string;
  macro: MacroDefinition;
  identity: MacroIdentity;
  node: ASTNode;
  input: MacroInput;
  span: SourceSpan;
  scope: ScopeRef;
}

/** Compiler-internal helper aliases (kept in sync with the public spec). */
export type { Diagnostic, NodeType, SourceSpan, Statement };
