# 30 · 核心 API 类型参考（API Types）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档是 JSMacro 公共类型的**唯一真值来源**。其它章节中的同名代码块仅用于说明，若与本文件冲突，以本文件为准。
> 所有代码块中的 JSDoc 是契约的一部分：宏作者可直接据此获得 IDE 提示，实现者必须保持行为与注释一致。

## 1. 引用而非重定义

以下类型已在各自章节定义，本文件仅引用：

| 类型 | 定义位置 |
| --- | --- |
| `SourceSpan`、`NodeBase`、`NodeContext`、`NodeOrigin`、`ASTNode`、`Comment` | [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §2 |
| `MacroContext`、`ASTFactory`、`QuoteAPI` | [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §3/§4 |
| `MacroDefinition`、`MacroDependencies` | [../01-language/define-macro.md](../01-language/define-macro.md) §2 |
| `MacroInput`、`CallMacroInput`、`TaggedMacroInput`、`DeclarationMacroInput`、`MacroInputOf` | [../01-language/call-tagged-declaration.md](../01-language/call-tagged-declaration.md) §1 |
| `MacroIdentity` | [../01-language/macro-import.md](../01-language/macro-import.md) §3 |
| `JSMacroConfig` | [../03-tooling/config.md](../03-tooling/config.md) §2 |
| `Diagnostic` | [../04-quality/diagnostics.md](../04-quality/diagnostics.md) §1 |

本文件 §2–§9 定义的开放扩展类型（`MacroOutputObject`、`MacroArtifact`、`OptionsSchema`、`MacrosConfig`、`SharedStateAPI`、`MacroMetadataAPI`、`ProgramContext`、`InvokeOptions`、`PureEvaluator`、`KindHandler`、`NodeHandler`、`PluginHooks`、`CompilerPlugin` 等）具有最终解释权。

## 2. AST 节点类型集合

```ts
/**
 * Core 内置支持的 JS 节点种类。
 *
 * @remarks
 * - 不包含任何 TypeScript 专属节点（类型注解、`as`、`satisfies`、泛型等）。
 * - TS 项目必须先 transpile 为 JS（见 vision.md §1.1）。
 */
type KnownNodeType =
  | "Program" | "Identifier" | "PrivateIdentifier" | "Literal" | "ThisExpression" | "Super"
  | "ExpressionStatement" | "BlockStatement" | "EmptyStatement"
  | "VariableDeclaration" | "VariableDeclarator" | "FunctionDeclaration" | "ClassDeclaration"
  | "ReturnStatement" | "IfStatement" | "ForStatement" | "ForOfStatement"
  | "ForInStatement" | "WhileStatement" | "DoWhileStatement" | "BreakStatement" | "ContinueStatement"
  | "ThrowStatement" | "TryStatement" | "CatchClause" | "SwitchStatement" | "SwitchCase" | "LabeledStatement"
  | "DebuggerStatement" | "WithStatement"
  | "CallExpression" | "NewExpression" | "MemberExpression"
  | "BinaryExpression" | "LogicalExpression" | "UnaryExpression"
  | "UpdateExpression" | "AssignmentExpression" | "ConditionalExpression"
  | "ArrowFunctionExpression" | "FunctionExpression" | "ClassExpression" | "ClassBody"
  | "ObjectExpression" | "ArrayExpression" | "TemplateLiteral" | "TemplateElement"
  | "TaggedTemplateExpression" | "SpreadElement" | "RestElement" | "AssignmentPattern"
  | "ObjectPattern" | "ArrayPattern" | "AwaitExpression" | "YieldExpression"
  | "SequenceExpression" | "ParenthesizedExpression" | "ChainExpression" | "MetaProperty"
  | "Property" | "MethodDefinition" | "PropertyDefinition" | "StaticBlock"
  | "ImportDeclaration" | "ImportSpecifier" | "ImportDefaultSpecifier" | "ImportNamespaceSpecifier"
  | "ExportNamedDeclaration" | "ExportDefaultDeclaration" | "ExportAllDeclaration"
  | "ExportSpecifier" | "ImportExpression" | "ImportAttribute"
  | "JSXElement" | "JSXFragment" | "JSXAttribute" | "JSXSpreadAttribute"
  | "JSXIdentifier" | "JSXMemberExpression" | "JSXNamespacedName" | "JSXExpressionContainer"
  | "JSXText" | "JSXSpreadChild";

/**
 * 开放联合：插件可声明新节点类型，但必须通过 `CompilerPlugin.nodes` 注册
 * `NodeHandler`（含 validate 与 print），否则 Validation 报 `JS0302`。
 */
type NodeType = KnownNodeType | (string & {});

/** 所有 AST 节点的公共基类；具体字段由节点 type 决定。 */
interface ASTNode extends NodeBase {
  [field: string]: unknown;
}

/** 表达式节点。运行时由 `node.context === "expression"` 约束。 */
type Expression = ASTNode;

/** 语句节点。运行时由 `node.context === "statement"` 约束。 */
type Statement = ASTNode;

/** 声明节点。运行时由 `node.context === "declaration"` 约束。 */
type Declaration = ASTNode;

/** 可出现在声明位置的语句节点。 */
type DeclarationStatement = ASTNode;

interface SpreadElement extends ASTNode {
  argument: Expression;
}

interface NewExpression extends ASTNode {
  callee: Expression;
  arguments: Array<Expression | SpreadElement>;
}

interface UnaryExpression extends ASTNode {
  operator: string;
  argument: Expression;
  prefix: boolean;
}

interface LogicalExpression extends ASTNode {
  operator: "&&" | "||" | "??";
  left: Expression;
  right: Expression;
}

interface UpdateExpression extends ASTNode {
  operator: "++" | "--";
  argument: Expression;
  prefix: boolean;
}

interface AssignmentExpression extends ASTNode {
  operator: string;
  left: Expression;
  right: Expression;
}

interface ImportExpression extends ASTNode {
  source: Expression;
}

interface TemplateElement extends ASTNode {
  value: { raw: string; cooked: string };
}

/** 标识符节点，`name` 为源码中的原始名称。 */
interface Identifier extends ASTNode {
  name: string;
}

/** 字面量节点，`value` 为编译期可直接读取的 JS 值。 */
interface Literal extends ASTNode {
  value: string | number | boolean | null | bigint;
}

/** 对象属性节点；`computed: true` 时 `key` 为表达式。 */
interface Property extends ASTNode {
  key: Expression;
  value: Expression;
  computed: boolean;
}

/** 对象表达式，`properties` 保持源码顺序。 */
interface ObjectExpression extends ASTNode {
  properties: Property[];
}

/** 数组表达式，`elements` 中的 `null` 表示稀疏位。 */
interface ArrayExpression extends ASTNode {
  elements: Array<Expression | null>;
}

/** 调用表达式；宏调用识别时 `callee` 会追溯到 `LocalBinding`。 */
interface CallExpression extends ASTNode {
  callee: Expression;
  arguments: Expression[];
}

/** 成员表达式；`computed: true` 时 `property` 为表达式，否则通常为 Identifier。 */
interface MemberExpression extends ASTNode {
  object: Expression;
  property: Expression | Identifier;
  /** `true` 时 `property` 为表达式，`false` 时为点访问。 */
  computed: boolean;
}

/** 程序根节点；`sourceType` 决定模块语义。 */
interface Program extends ASTNode {
  body: Statement[];
  sourceType: "script" | "module";
}

/** 单个源文件的编译期表示。 */
interface SourceFile {
  /** 项目内相对路径。 */
  path: string;
  /** Source Map 使用的稳定标识。 */
  sourceId: string;
  /** 原始源码文本。 */
  text: string;
  /** 解析后的 JS AST。 */
  ast: Program;
  /** 内容 hash，参与缓存键。 */
  hash: string;
}
```

> 运行时由 AST Validation 根据 `node.context` 实施上述节点类型约束，而非仅依赖类型标注。

## 3. 诊断 API

```ts
/** 宏与编译器共用的诊断通道。 */
interface DiagnosticAPI {
  /**
   * 上报致命错误并终止当前宏展开。
   *
   * @returns `never`，因此可直接写在 `return ctx.diagnostics.error(...)` 中，
   * 不需要伪造一个 AST 节点来满足 `MacroOutput`。
   */
  error(code: string, message: string, options?: DiagnosticOptions): never;

  /** 上报警告，不中断展开。 */
  warn(code: string, message: string, options?: DiagnosticOptions): void;

  /** 上报 informational 诊断，不中断展开。 */
  info(code: string, message: string, options?: DiagnosticOptions): void;

  /**
   * 编译器内部上报**可恢复**诊断（循环检测等）。
   *
   * @remarks 宏作者不应使用此接口；它不会终止流程。
   */
  report(diagnostic: Diagnostic): void;

  /** 当前已收集的诊断的只读快照。 */
  list(): readonly Diagnostic[];

  /** 编译结束时冻结并返回完整诊断列表。 */
  finish(): readonly Diagnostic[];
}

/** 创建诊断时可附加的位置与修复信息。 */
interface DiagnosticOptions {
  /** 宏调用位置。 */
  span?: SourceSpan;
  /** 宏定义位置。 */
  macroSpan?: SourceSpan;
  /** 给用户的修复建议文本。 */
  hint?: string;
  /** 从根调用到当前的展开链。 */
  expansionChain?: string[];
}
```

`error()` 返回 `never` 是冻结契约：宏可用 `return ctx.diagnostics.error(...)` 终止展开而不返回伪造的 AST 节点。

## 4. 源码访问 API

```ts
/** 编译期受控的文件系统视图。 */
interface SourceAPI {
  /**
   * 读取项目内文件（便利 API）。
   *
   * @returns 文件内容；文件不存在或不可读时为 `undefined`。
   * @remarks 读取不受任何限制；在 `dependencies.files` 声明后文件 hash 进入缓存键。
   */
  readFile(path: string): string | undefined;

  /** 列出匹配 glob 的项目文件（只读）。 */
  listFiles(glob: string): string[];

  /** 返回文件 hash，供宏自行参与缓存键计算。 */
  fileHash(path: string): string | undefined;

  /** 项目根目录的只读视图。 */
  readonly projectRoot: string;

  /**
   * 当前正在被编译的源文件（宏调用所在的文件）。
   *
   * @remarks 宏可以通过此属性读取当前文件的完整 AST、源码文本、
   * 路径和 hash，用于做上下文感知的宏展开。只读，不得修改。
   */
  readonly currentFile: SourceFile;
}

```

## 5. 受控求值结果

```ts
/** `ctx.evaluate()` 的结果，始终显式区分成功与失败。 */
interface EvalResult {
  /**
   * - `value`：求值成功，`value` 可用；
   * - `unsupported`：表达式不在白名单内，返回原节点；
   * - `failed`：结果不可序列化，返回原节点。
   *
   * @remarks `unsupported` / `failed` 不是错误，调用方必须处理。
   */
  kind: "value" | "unsupported" | "failed";

  /** 仅在 `kind === "value"` 时存在。 */
  value?: LiteralValue;

  /** 仅在 `kind !== "value"` 时存在，为原始输入节点。 */
  node?: ASTNode;

  /** 失败或不支持的原因，用于诊断。 */
  reason?: string;
}

/** 可序列化的纯字面量结构，绝不返回宿主对象引用。 */
type LiteralValue =
  | string | number | boolean | null | bigint
  | readonly LiteralValue[]
  | Readonly<Record<string, LiteralValue>>;
```

`evaluate()` 的精确规则见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §6。

## 6. 作用域引用

```ts
/** 词法作用域的不透明句柄，用于 Hygiene 与标识符生成。 */
interface ScopeRef {
  /** 作用域唯一 id。 */
  readonly id: string;
  /** 父作用域；程序作用域无父级。 */
  readonly parent?: ScopeRef;
  /** 作用域种类；`macro-generated` 表示宏新创建的作用域。 */
  readonly kind: "program" | "function" | "block" | "class" | "macro-generated";
  /** 该作用域内已绑定的名称，避免 `uniqueIdentifier()` 生成冲突名。 */
  readonly bindings: ReadonlySet<string>;
}
```

## 7. 扩展性类型（Extensibility）

完整协议与约束见 [../00-overview/extensibility.md](../00-overview/extensibility.md)，此处仅给出类型形状。

```ts
/** 宏执行阶段；顺序固定为 collect → transform → emit。 */
type MacroPhase = "collect" | "transform" | "emit";

/**
 * 宏的扩展输出形式。
 *
 * @remarks 裸 `ASTNode` / `ASTNode[]` 在运行时等价于 `{ ast }`，保持向后兼容。
 */
interface MacroOutputObject {
  /** 要替换调用节点的新 AST。 */
  ast?: ASTNode | ASTNode[];
  /** 附属产物文件，由 Core 在 emit 阶段统一提交。 */
  artifacts?: MacroArtifact[];
}

/** 宏生成的附属文件。 */
interface MacroArtifact {
  /** 相对输出目录的路径。 */
  path: string;
  /** 文件内容。 */
  content: string;
  /** 来源标记，用于 Source Map 与诊断。 */
  origin: NodeOrigin;
  /** 内容类型提示。 */
  contentType?: "js" | "json" | "text";
}

/** 每宏选项的静态可分析校验器。 */
interface OptionsSchema<T> {
  /** 解析并校验配置原始值。 */
  parse(value: unknown): T;
  /** 未提供选项时使用的值。 */
  default?: T;
  /** 供工具展示的说明文本。 */
  description?: string;
}

/** 带选项的宏注册项。 */
interface MacroRegistration {
  /** 宏定义本体。 */
  macro: MacroDefinition;
  /** 经 `OptionsSchema.parse()` 校验前的原始配置。 */
  options?: Record<string, unknown>;
}

/**
 * 宏注册表配置；可嵌套形成分组。
 *
 * @remarks
 * - 值为宏定义（含 `expand`）时，键即导出名；
 * - 值为只含 `macro` 与可选 `options` 且 `macro` 是宏定义的对象时，按 `MacroRegistration` 处理，键即导出名；
 * - 其它对象视为分组对象递归展平，最内层叶键为导出名；`macro` 与 `options` 是分组对象中的保留键。
 *
 * @example
 * ```js
 * { html: { html, css }, sql: { macro: sql, options: { dialect: "pg" } } }
 * ```
 */
type MacrosConfig = Record<
  string,
  MacroDefinition | MacroRegistration | MacrosConfig
>;

/**
 * 编译期跨宏、跨阶段的共享状态；表示**当前宏自己的状态**。
 *
 * @remarks
 * - 键是宏本地名（如 `routes`），不需要前缀；Core 自动以当前宏 id 命名空间化；
 * - 仅 `collect` 阶段可写/删除；
 * - `stateDependencies` 每项为本地键 `key`，或跨宏读取时的 `owner:key`（`owner` 为状态所属宏 id）；声明的键在 `collect` 结束后必须存在，否则读取报 `JS0104`；未声明且不存在的键返回 `undefined`。
 */
interface SharedStateAPI {
  /**
   * 读取状态。
   *
   * @param owner 状态所属宏 id；省略时读取当前宏自己的状态。
   */
  get<T>(key: string, owner?: string): T | undefined;

  /** 写入当前宏的状态（owner 恒为当前宏 id，不可冒写）。 */
  set<T>(key: string, value: T): void;

  /** 判断键是否存在。 */
  has(key: string, owner?: string): boolean;

  /** 删除当前宏命名空间内的状态键；`owner` 省略时为当前宏，不能删除其它宏的状态。 */
  delete(key: string, owner?: string): boolean;

  /** 当前所处阶段。 */
  readonly phase: MacroPhase;
}

/**
 * 编译期跨宏、跨阶段的共享元数据表。
 *
 * @remarks
 * - 全局共享元数据；同一编译会话内跨宏、跨文件、跨阶段可见；任意阶段可读写，不做权限或阶段限制；
 * - 键是全局名，约定使用 `owner/key`（如 `my-macro/routes`），与 `ctx.state` 的本地键区分；键不自动命名空间化；
 * - 值可以是任意 JS 值；若元数据影响宏输出，读取方应将其纳入 `cacheKey` 或设置 `cache: false`；
 * - 命中文件编译缓存时该文件的宏不执行，因此 `expand()` 中的 `set` 不会发生；需要在缓存命中后仍可读到的元数据，应在 `collect` 阶段的 `onProgramStart` 写入；若宏输出依赖这些元数据，应设置 `cache: false` 或通过 `cacheKey` 纳入文件缓存键；
 * - 仅存在于单次编译内存中，不跨构建持久化，不自动进入缓存键或磁盘缓存。
 */
interface MacroMetadataAPI {
  /** 读取元数据；未设置时返回 `undefined`。 */
  get<T = unknown>(key: string): T | undefined;
  /** 写入元数据；任意阶段可调用，覆盖已有值。 */
  set<T = unknown>(key: string, value: T): void;
  /** 判断键是否存在。 */
  has(key: string): boolean;
  /** 删除元数据，返回该键是否存在。 */
  delete(key: string): boolean;
  /** 列出所有元数据键。 */
  keys(): string[];
  /** 返回当前元数据的只读快照（浅拷贝）。 */
  snapshot(): Readonly<Record<string, unknown>>;
}

/** 全程序阶段钩子的上下文。 */
interface ProgramContext {
  /** 当前程序 AST。 */
  program: Program;
  /** 编译单元内的所有源文件。 */
  sourceFiles: readonly SourceFile[];
  /** 当前阶段。 */
  phase: MacroPhase;
  /** 共享状态。 */
  state: SharedStateAPI;
  /** 编译期共享元数据；与 `MacroContext.meta` 为同一数据源。 */
  meta: MacroMetadataAPI;
  /** 诊断通道。 */
  diagnostics: DiagnosticAPI;
  /** 只读配置快照。 */
  config: Readonly<JSMacroConfig>;
}

/** `ctx.invoke()` 的可选参数。 */
interface InvokeOptions {
  /** 是否允许被调宏产生产物，默认 `false`。 */
  allowArtifacts?: boolean;
}

/** 可注册的纯函数求值器，扩展 `ctx.evaluate()` 的能力。 */
interface PureEvaluator {
  /** 求值器名称，用于诊断。 */
  name: string;
  /** 判断能否处理该节点。 */
  test(node: ASTNode): boolean;
  /** 执行求值；必须纯、确定、同步、无 I/O。 */
  evaluate(node: ASTNode, ctx: MacroContext): EvalResult;
}

/** 自定义宏调用形态的识别与校验器。 */
interface KindHandler {
  /** 该 handler 负责的 kind 名。 */
  kind: string;
  /** 从 AST 节点识别宏调用并构造输入；返回 `undefined` 表示不匹配。 */
  discover(node: ASTNode, env: CompileEnv): MacroCallCandidate | undefined;
  /** 校验该 kind 的输出结构；失败报 `JS0302` 或抛出，由 Validation 统一处理。 */
  validate(output: MacroOutputObject, call: MacroCall): void;
}

/** 插件自定义 AST 节点的校验与打印器。 */
interface NodeHandler {
  /** 节点 type 名，不能与内置节点或其它插件节点重复。 */
  type: string;
  /** 兼容的 JSMacro Core 版本范围（semver）。 */
  compat: string;
  /** 校验节点结构；失败报 `JS0302`。 */
  validate(node: ASTNode, env: CompileEnv): void;
  /** 将节点打印为标准 JavaScript 文本。 */
  print(node: ASTNode, codegen: CodegenContext): string;
}

/** Code Generator 传给自定义节点打印器的上下文。 */
interface CodegenContext {
  /** 打印子节点。 */
  print(node: ASTNode): string;
}

/**
 * 插件钩子默认异步。
 *
 * @remarks 签名写 `Promise<T>`；实现可直接返回普通值或 Promise。Core 先判断返回值是否为 thenable：是才 `await`，普通值走同步快速路径直接继续（ADR-020）。
 */
interface PluginHooks {
  /** 配置加载后，可返回改写后的配置。 */
  onConfig?(config: JSMacroConfig, env: CompileEnv): Promise<JSMacroConfig>;
  /** 解析阶段，可替换 AST。 */
  onParse?(source: SourceFile, env: CompileEnv): Promise<Program>;
  /** 模块解析阶段；返回 `undefined` 表示放行。 */
  onResolve?(specifier: string, importer: string, env: CompileEnv): Promise<Resolution | undefined>;
  /** 宏发现阶段，可补充或抑制调用。 */
  onDiscover?(node: ASTNode, env: CompileEnv): Promise<MacroCallCandidate[] | undefined>;
  /** 展开后，可改写输出；改写结果仍受 Validation 约束。 */
  onExpand?(call: MacroCall, output: MacroOutputObject, env: CompileEnv): Promise<MacroOutputObject>;
  /** 只能追加校验，不能移除核心检查项。 */
  onValidate?(call: MacroCall, output: MacroOutputObject, env: CompileEnv): Promise<void>;
  /** 发射阶段，可改写最终产物与产物列表。 */
  onEmit?(program: Program, artifacts: MacroArtifact[], env: CompileEnv): Promise<EmittedFile[]>;
}

/** 编译器插件清单形状。 */
interface CompilerPlugin {
  /** 插件唯一名称；重复注册报 `JS0015`。 */
  name: string;
  /** 插件版本，参与缓存键。 */
  version?: string;
  /** 注册的自定义 kind。 */
  kinds?: KindHandler[];
  /** 注册的自定义 AST 节点处理器。 */
  nodes?: NodeHandler[];
  /** 注册的纯函数求值器。 */
  evaluators?: PureEvaluator[];
  /** 编译阶段钩子。 */
  hooks?: PluginHooks;
}

/** 模块解析结果。 */
interface Resolution {
  /** 原始 specifier。 */
  specifier: string;
  /** 解析到的路径或虚拟模块名。 */
  resolved: string;
  /** 解析类别。 */
  kind: "module" | "macro" | "external";
}

/** 最终写出的文件。 */
interface EmittedFile {
  /** 输出路径。 */
  path: string;
  /** 文件内容。 */
  content: string;
  /** 可选的 Source Map 文本。 */
  sourceMap?: string;
}
```

## 8. 编译器环境（伪代码辅助类型）

```ts
/** 单次编译的共享环境，宏与插件都通过它访问服务。 */
interface CompileEnv {
  /** 宏注册表。 */
  registry: MacroRegistry;
  /** 当前 Node 进程内的宏加载与执行器（无 VM/Worker、无资源限制）。 */
  runtime: MacroRuntime;
  /** 当前编译单元的源文件集合。 */
  sourceFiles: SourceFile[];
  /** 诊断通道。 */
  diagnostics: DiagnosticAPI;
  /** Source Map 构造器。 */
  sourceMap: SourceMapBuilder;
  /** 受控文件访问。 */
  source: SourceAPI;
  /** 只读配置。 */
  config: Readonly<JSMacroConfig>;
  /** 编译期共享元数据；与 `ctx.meta` / `ProgramContext.meta` 为同一数据源。 */
  meta: MacroMetadataAPI;
}

/** 一次待展开的宏调用。 */
interface MacroCall {
  /** 唯一调用点身份：源文件 span + 生成序号。 */
  callId: string;
  /** 宏注册表 id。 */
  macroId: string;
  /** 宏定义本体。 */
  macro: MacroDefinition;
  /** 被替换的 AST 节点。 */
  node: ASTNode;
  /** 按 kind 绑定的输入。 */
  input: MacroInput;
  /** 调用位置。 */
  span: SourceSpan;
  /** 词法作用域。 */
  scope: ScopeRef;
  /** 从根调用到当前的宏 id 链；循环检测只看这条链。 */
  chain: readonly string[];
}

/** 插件/自定义 kind 发现阶段返回的候选调用，由 Core 补全 chain 等信息。 */
interface MacroCallCandidate {
  /** 宏注册表 id。 */
  macroId: string;
  /** 被替换的 AST 节点。 */
  node: ASTNode;
  /** 按 kind 绑定的输入。 */
  input: MacroInput;
  /** 调用位置。 */
  span: SourceSpan;
  /** 词法作用域。 */
  scope: ScopeRef;
}

/**
 * 配置类型的废弃别名。
 *
 * @deprecated 请使用 `JSMacroConfig`；新代码不得使用此别名。
 */
type MacroConfig = JSMacroConfig;
```

`MacroRegistry`、`MacroRuntime`、`SourceMapBuilder` 为实现细节，由各包导出但不纳入公共宏 API。

## 9. 展开算法辅助函数签名

以下签名使 [../02-compiler/pipeline.md](../02-compiler/pipeline.md) §2 的伪代码可静态检查：

```ts
/** 在程序中按源码顺序发现所有宏调用。 */
declare function discoverMacroCalls(program: Program, registry: MacroRegistry): MacroCall[];

/** 在宏输入中继续发现内层宏调用。 */
declare function discoverIn(input: MacroInput, registry: MacroRegistry): MacroCall[];

/** 为指定调用构造 MacroContext。 */
declare function makeContext(env: CompileEnv, call: MacroCall): MacroContext;

/** 判定值是否为 thenable（ADR-020 同步快速路径的唯一判据）。 */
declare function isThenable(value: unknown): value is PromiseLike<unknown>;

/** 展开单个调用；与外层共享 queue。内部调用宏/钩子时只有 thenable 才 await（ADR-020）。 */
declare function expandOne(call: MacroCall, env: CompileEnv, queue: MacroCall[]): Promise<void>;

/** 校验输出并上报诊断（含插件 onValidate，返回值是 thenable 才 await，ADR-020）；失败不写回。接受扩展输出形式，内部读取 `output.ast`。 */
declare function validateOutput(output: MacroOutput | MacroOutputObject, call: MacroCall, diagnostics: DiagnosticAPI): Promise<void>;

/** 将输出写回 AST，并登记 Source Map 映射；同时收集 `output.artifacts` 到 Artifact Store。 */
declare function replaceNode(node: ASTNode, output: MacroOutput | MacroOutputObject, sourceMap: SourceMapBuilder): void;
```
