# 03 · 扩展性架构（Extensibility）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 的**开放扩展协议**。目标：宏作者与第三方包可以新增调用形态、AST 节点、求值器和编译阶段，而无需修改或 fork Core。
> **作用域只有 JavaScript**，不存在任何类型扩展点。
>
> 本文档的代码块用于说明协议语义；所有公共类型的**唯一真值来源**是 [../05-reference/api-types.md](../05-reference/api-types.md)，两者冲突时以该文件为准。

---

## 1. 扩展层次总览

| 层次 | 扩展点 | 注册方式 | 稳定级别 |
| --- | --- | --- | --- |
| 宏形态 | `MacroKind` + `KindHandler` + `MacroInputMap` | `CompilerPlugin.kinds` | Core 内置稳定；插件实验性 |
| AST 节点 | `NodeType`（开放联合）+ `ctx.node()` | `CompilerPlugin.nodes` / Parser Adapter | 插件节点需声明 `compat` 并注册 `NodeHandler` |
| 求值器 | `PureEvaluator` | `CompilerPlugin.evaluators` | 纯、确定、同步、无 I/O |
| 编译阶段 | `PluginHooks` | `CompilerPlugin.hooks` | 钩子顺序确定 |
| 宏组合 | `ctx.invoke()` | 宏身份注册表 | V1.0 |
| 跨文件 | `phase` + `SharedStateAPI` + `MacroArtifact` | 宏定义字段 | V1.0 |
| 编译期元数据 | `ctx.meta` / `MacroMetadataAPI` | 宏上下文、`ProgramContext` 与 `CompileEnv` | V1.0 |
| 缓存 | `cacheKey()` 钩子 | 宏定义字段 | V1.0 |

---

## 2. 开放类型模式（Open Union）

所有"本应可扩展"的枚举都采用**已知字面量 + 品牌字符串**模式，而不是封闭联合：

```ts
/** Core 内置调用形态。 */
type KnownMacroKind = "call" | "tagged" | "declaration";

/** 开放联合：插件可注册新形态，但需提供 KindHandler，否则报 JS0014。 */
type MacroKind = KnownMacroKind | (string & {});

/** 开放联合：插件节点类型须声明 compat 并通过 Validation。 */
type NodeType = KnownNodeType | (string & {});
```

**效果**：

- 已知值仍获得完整 IDE 补全与穷尽检查；
- 未知 kind 必须由对应 `KindHandler` 注册，否则报 `JS0014`；
- 运行时校验是最终防线：开放联合**不意味着跳过 Validation**。

### 2.1 可声明合并的输入映射

`MacroInputOf<K>` 通过接口合并扩展，避免硬编码条件分支：

```ts
interface MacroInputMap {
  call: CallMacroInput;
  tagged: TaggedMacroInput;
  declaration: DeclarationMacroInput;
}

type MacroInput = MacroInputMap[keyof MacroInputMap];
type MacroInputOf<K extends MacroKind> =
  K extends keyof MacroInputMap ? MacroInputMap[K] : CustomMacroInput;

interface CustomMacroInput extends MacroInputBase {
  kind: string;
  [key: string]: unknown;
}
```

第三方宏包扩展方式：

```js
// 在 .d.ts 中（仅用于宏作者自身的开发提示，不参与 JSMacro 编译）
declare module "jsmacro" {
  interface MacroInputMap {
    statement: StatementMacroInput;
  }
}
```

`NodeType` 是开放联合；插件节点类型须通过 `CompilerPlugin.nodes` 注册 `NodeHandler`（见 [../05-reference/api-types.md](../05-reference/api-types.md) §2、§7）。

---

## 3. Kind 注册表

```ts
/**
 * 自定义宏调用形态的识别与校验器。
 *
 * @remarks 第三方宏包可通过此接口注册新的 `kind`（如 `"statement"`），
 * 使宏系统支持除 `call` / `tagged` / `declaration` 之外的新调用形态。
 * 未注册的 kind 在宏发现阶段会报 `JS0014`。
 */
interface KindHandler {
  /** 该 handler 负责的 kind 名（如 `"statement"`）。 */
  kind: string;

  /**
   * 从 AST 节点识别宏调用并构造输入；Core 将补全 chain、callId 等信息。
   *
   * @param node 待检查的 AST 节点
   * @param env 当前编译环境
   * @returns 若节点属于本 kind 的宏调用，返回 MacroCallCandidate；否则返回 `undefined`
   */
  discover(node: ASTNode, env: CompileEnv): MacroCallCandidate | undefined;

  /**
   * 校验该 kind 的输出结构。
   *
   * @param output 宏展开产出
   * @param call 当前宏调用信息
   * @remarks 校验失败应抛出错误或通过 diagnostics 上报（`JS0302`），由 Validation 清单统一处理。
   */
  validate(output: MacroOutputObject, call: MacroCall): void;

}
```

**注册规则（冻结）**：

1. 重复注册同名 kind 或同名插件/节点报 `JS0015`；
2. 未注册的 kind 报 `JS0014`，未注册的自定义节点类型或校验失败报 `JS0302`；
3. 插件与宏一样在当前 Node 进程内以完全权限运行，不设资源限制；但不得绕过 Validation 与展开链检查（否则报 `JS0900`）。

自定义 AST 节点必须通过 `CompilerPlugin.nodes` 提供 `NodeHandler`（`type`、`compat`、`validate`、`print`），定义见 [../05-reference/api-types.md](../05-reference/api-types.md) §7；Code Generator 使用 `print` 输出标准 JS。

---

## 4. 编译器插件协议

```ts
/**
 * 编译器插件清单形状，用于在 `jsmacro.config.js` 的 `plugins` 数组中注册。
 *
 * @remarks 插件通过此机制注册自定义 `kind`、求值器与编译阶段钩子，
 * 无需修改或 fork Core。与构建工具插件（Vite/Rollup/Webpack plugin）
 * 及 Parser 语法插件是不同的概念。
 */
interface CompilerPlugin {
  /**
   * 插件唯一名称，用于缓存键与重复注册检测。
   *
   * @remarks 重复注册同名插件会报 `JS0015`。
   */
  name: string;
  /** 插件版本，参与缓存键计算。 */
  version?: string;
  /** 注册的自定义宏调用形态处理器。 */
  kinds?: KindHandler[];
  /** 注册的自定义 AST 节点校验与打印处理器。 */
  nodes?: NodeHandler[];
  /** 注册的纯函数求值器，扩展 `ctx.evaluate()` 的能力。 */
  evaluators?: PureEvaluator[];
  /** 编译阶段钩子，按数组顺序执行。 */
  hooks?: PluginHooks;
}

/**
 * 编译器插件钩子，按配置数组顺序依次执行；返回值是 thenable 才 `await`，普通值同步继续（ADR-020）。
 *
 * @remarks 签名写 `Promise<T>`；实现可直接返回普通值或 Promise。
 */
interface PluginHooks {
  /** 配置加载后触发，可返回改写后的配置。 */
  onConfig?(config: JSMacroConfig, env: CompileEnv): Promise<JSMacroConfig>;
  /** 解析阶段触发，可替换或增强 AST。 */
  onParse?(source: SourceFile, env: CompileEnv): Promise<Program>;
  /**
   * 模块解析阶段触发。
   *
   * @returns 返回 `Resolution` 表示拦截并重定向；返回 `undefined` 表示放行，
   * 由默认解析逻辑继续处理。
   */
  onResolve?(specifier: string, importer: string, env: CompileEnv): Promise<Resolution | undefined>;
  /** 宏发现阶段触发，可补充或抑制宏调用发现。 */
  onDiscover?(node: ASTNode, env: CompileEnv): Promise<MacroCallCandidate[] | undefined>;
  /**
   * 展开后触发，可改写宏输出。
   *
   * @remarks 改写后的结果仍受同一套 Validation 清单约束，不能绕过核心检查项。
   */
  onExpand?(call: MacroCall, output: MacroOutputObject, env: CompileEnv): Promise<MacroOutputObject>;
  /**
   * 校验阶段触发，只能**追加**检查，不能移除核心检查项。
   */
  onValidate?(call: MacroCall, output: MacroOutputObject, env: CompileEnv): Promise<void>;
  /**
   * 发射阶段触发，可改写最终产物与产物列表。
   */
  onEmit?(program: Program, artifacts: MacroArtifact[], env: CompileEnv): Promise<EmittedFile[]>;
}
```

- 插件通过配置的 `plugins` 数组注册（与构建工具插件区分开，见 [../03-tooling/config.md](../03-tooling/config.md)）。
- 钩子按注册顺序执行；`onResolve` 返回 `undefined` 表示不拦截。
- 插件可以改变 AST，但仍受同一套 Validation 清单约束（[../02-compiler/pipeline.md](../02-compiler/pipeline.md) §8）。
- 插件失败报 `JS0900`，并进入失败恢复流程（保留原节点、不写半成品）。

---

## 5. 宏组合：`ctx.invoke()`

```ts
/**
 * 宏上下文中的组合能力子集（与 ast-quote-context.md §3 中的完整 MacroContext 互补）。
 */
interface MacroContext {
  /**
   * 显式调用另一个宏，并按调用点异步执行一次展开，返回 Promise。
   *
   * @remarks 创建新的子调用并继承当前展开链；链中已包含被调宏 id 时按循环检测报 `JS0100`；禁止直接调用 `definition.expand()`，
   * 否则会绕过展开链与 Validation。被调宏的 `input.kind` 必须与其定义匹配，不匹配时以 Promise rejection 抛出错误；
   * 返回的 AST 由调用方 `await` 后作为当前宏输出的一部分返回；其中的新宏调用在写回后进入 Expander 队列。
   * 被调宏的 `ctx.source.currentFile` 与调用方相同，`ctx.meta` 共享同一数据源；`invoke()` 直接执行被调宏的 `expand()`，不读取也不写入文件编译缓存。
   * 被调宏的 `cacheKey()`、`dependencies`、`stateDependencies` 不进入调用方文件缓存键；若被调宏是缓存敏感调用，调用方文件不写入缓存（ADR-022）。
   * `artifacts` 默认被拒绝（`JS0900`），除非 `allowArtifacts: true`；错误通过诊断抛出或 Promise rejection 上报，不返回半成品。
   */
  invoke(macroId: string, input: MacroInput, options?: InvokeOptions): Promise<MacroOutputObject>;

  /** 按导出名查询宏身份；未注册返回 `undefined`。 */
  resolveMacro(name: string): MacroIdentity | undefined;
}

/** `ctx.invoke()` 的可选参数。 */
interface InvokeOptions {
  /**
   * 是否允许被调宏产生产物（artifacts）。
   *
   * @default false
   * @remarks 默认禁止，防止宏之间隐式产生副作用文件。
   */
  allowArtifacts?: boolean;
}
```

规则（冻结）：

1. `invoke()` 与正常发现流程共用**同一执行路径**：Validation 与展开链；
2. 继承当前 `chain`（宏 id 调用链），因此宏之间的递归同样由 `JS0100` 阻断；
3. `input.kind` 必须与被调宏定义匹配；被调宏与调用方共享 `ctx.source.currentFile` 与 `ctx.meta`；`invoke()` 不读取文件编译缓存；
4. 宏能力不设门禁，外部输入的使用只影响缓存键与可复现性（见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §2）；
5. 默认禁止被调宏产生产物，需显式 `allowArtifacts: true`；
6. 直接调用 `definition.expand()` 绕过上述约束属于**宏作者错误**，应在 lint 规则中禁止（见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md)）；
7. `ctx.invoke()` 对宏作者仍返回 Promise，调用方按 Promise 使用（如 `await ctx.invoke(...)`）；同步快速路径只作用于 Core 侧调用宏生命周期方法、`cacheKey`、插件钩子以及 `invoke()` 内部执行被调宏的位置（ADR-020）；
8. `ctx.invoke()` 不读取也不写入文件编译缓存；被调宏的 `cacheKey()`、`dependencies`、`stateDependencies` 不进入调用方文件缓存键；若被调宏是缓存敏感调用（`cache: false`、声明 `dependencies` / `stateDependencies` 或实现 `cacheKey()`），调用方文件不写入缓存（ADR-022，见 [../03-tooling/caching.md](../03-tooling/caching.md) §2.1）。

---

## 6. 阶段、共享状态、元数据与产物

### 6.1 三阶段模型

```ts
/**
 * 宏执行阶段，顺序固定为 `collect` → `transform` → `emit`。
 *
 * @remarks 宏通过 `MacroDefinition.phase` 字段声明所属阶段；缺省为 `"transform"`。
 * 三阶段由 Core 强制边界，阶段间通过 `SharedStateAPI` 与 `ctx.meta` 传递信息。
 */
type MacroPhase = "collect" | "transform" | "emit";
```

| 阶段 | 可见性 | 典型用途 |
| --- | --- | --- |
| `collect` | 全程序 AST 只读；状态可写；`onProgramStart` 钩子 | `glob`、`routes` 扫描文件与收集信息 |
| `transform` | 单文件 AST 可写；状态只读；所有调用点的 `expand()` | 常规 `call` / `tagged` / `declaration` 宏展开 |
| `emit` | 全程序只读；状态只读；`onProgramEnd` 可产出 artifacts | 生成 `routes.js`、聚合注册表 |

执行顺序固定：`collect`（全文件）→ `transform`（逐文件）→ `emit`（一次）。宏通过 `phase` 字段声明程序钩子阶段；缺省为 `transform`。**调用点的 `expand()` 始终在 `transform` 阶段执行**，因此像 `routes` 这样声明 `phase: "collect"` 的宏在 `onProgramStart` 中写入状态，再在 `expand()` 中只读状态并返回 AST。

### 6.2 共享状态

```ts
/**
 * 编译期跨宏、跨阶段的共享状态。
 *
 * @remarks 键自动以当前宏 id 命名空间化，避免冲突；
 * 值必须可序列化（参与缓存键与可复现构建校验）；
 * `collect` 阶段写入的状态在 `transform` / `emit` 可读；
 * `emit` 阶段不可再写状态；
 * 状态仅存在于单次编译，不跨构建持久化（持久化要靠 artifacts）。
 */
interface SharedStateAPI {
  /**
   * 读取状态。
   *
   * @param key 状态键名
   * @param owner 状态所属宏 id；省略时读取当前宏自己的状态
   * @returns 存储的值，不存在时返回 `undefined`
   */
  get<T>(key: string, owner?: string): T | undefined;

  /**
   * 写入状态。
   *
   * @param key 状态键名
   * @param value 要存储的值（必须可序列化）
   * @remarks 仅 `collect` 阶段可调用；`transform` / `emit` 阶段调用报 `JS0103`。
   * owner 恒为当前宏 id，不可冒写其它宏的状态。
   */
  set<T>(key: string, value: T): void;

  /** 判断键是否存在。 */
  has(key: string, owner?: string): boolean;

  /** 删除当前宏命名空间内的状态键；仅 `collect` 阶段可调用，`transform` / `emit` 阶段报 `JS0103`。 */
  delete(key: string, owner?: string): boolean;

  /** 当前所处的宏执行阶段。 */
  readonly phase: MacroPhase;
}
```

- `ctx.state` 表示**当前宏自己的状态**：键是宏本地名（如 `routes`），不需要前缀；Core 自动以宏 id 命名空间化（`<macroId>:routes`），跨宏读取只能用 `owner` 参数查询；
- 值必须可序列化（参与缓存键与可复现构建校验）；
- `collect` 阶段可写/删状态；`transform` / `emit` 阶段只读，写入或删除报 `JS0103`；
- `stateDependencies` 每项为本地键 `key`，或跨宏读取时的 `owner:key`（`owner` 为状态所属宏 id）；声明的键在 `collect` 结束后必须存在，否则读取报 `JS0104`；未声明且不存在的键返回 `undefined`；
- 状态仅存在于单次编译，不跨构建持久化（持久化要靠 artifacts）；每次构建都会执行 `collect` 重建状态；
- 宏读取的状态键可通过 `MacroDefinition.stateDependencies` 声明用于缓存键；未声明不拦截、不警告。

### 6.3 编译期元数据

```ts
/**
 * 编译期跨宏、跨阶段的共享元数据表。
 *
 * @remarks 全局共享元数据；任意阶段可读写，不做权限或阶段限制；
 * 键是全局名，约定使用 `owner/key`（如 `my-macro/routes`），与 `ctx.state` 的本地键区分；
 * 值为任意 JS 值；若元数据影响宏输出，读取方应将其纳入 `cacheKey` 或设置 `cache: false`；
 * 命中文件编译缓存时该文件的宏不执行，因此 `expand()` 中的 `set` 不会发生；
 * 仅存在于单次编译，不跨构建持久化，不自动进入缓存键。
 */
interface MacroMetadataAPI {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  keys(): string[];
  snapshot(): Readonly<Record<string, unknown>>;
}
```

- `ctx.meta` 是**全局共享元数据**：`ctx.meta`、`ProgramContext.meta` 与 `CompileEnv.meta` 指向同一份数据，可在 `onProgramStart`、`expand`、`onProgramEnd`、插件钩子间传递信息；`collect` 阶段写入始终可见，`transform` 阶段写入按源文件输入顺序确定可见性；
- 键不自动命名空间化，约定使用 `owner/key` 前缀（如 `my-macro/routes`）标明归属；`ctx.state` 的键则是宏本地名，不带前缀；
- 任意阶段可读写；但缓存命中会跳过 `expand()`，`expand()` 中的 `set` 只在真正执行时生效。需要在缓存命中后仍可读到的元数据，应在 `collect` 阶段的 `onProgramStart` 写入，或由写入方设置 `cache: false`；
- 读取方若让元数据影响宏输出，必须将其纳入 `cacheKey` 或设置 `cache: false`；
- 值可以是任意 JS 值，但不能依赖它跨构建保留；需要持久化的信息请使用产物或外部存储；
- 与 `ctx.state` 区别：`state` 是**宏内部状态**（宏 id 命名空间、仅 `collect` 可写、要求可序列化）；`meta` 是**全局会话级共享元数据**（键带 `owner/key` 前缀、任意阶段可读写、不要求可序列化）。

### 6.4 产物输出

```ts
/**
 * 宏生成的附属文件，由 Core 在 `emit` 阶段统一提交到配置的输出目录。
 *
 * @remarks 产物写入不需要授权；推荐经 Artifact Store 返回；
 * 经 Artifact Store 的产物内容参与缓存键与可复现构建校验，直接写文件不被跟踪。
 */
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
```

- 产物写入不需要授权；推荐经 Artifact Store 返回；宏直接写文件虽允许，但 Core 不跟踪其路径、内容与清理，也不将其纳入缓存键；
- 经 Artifact Store 返回的产物先写入**虚拟产物区**，由 Core 在 `emit` 阶段统一提交到配置的输出目录；
- 经 Artifact Store 的产物内容参与缓存键与可复现构建校验。

> 该模型使 `routes`、`glob`、`registry` 等 V1.0 内置宏首次具备可实现性。

---

## 7. 每宏选项与构建模式

```ts
/**
 * 每宏选项的静态可分析校验器。
 *
 * @remarks 用于在配置加载阶段校验宏的自定义选项，非法值会报 `JS0016`。
 */
interface OptionsSchema<T> {
  /**
   * 解析并校验配置原始值。
   *
   * @param value 配置中的原始值
   * @returns 解析后的选项值
   * @throws 当值非法时应抛出错误，由配置解析阶段捕获并报 `JS0016`
   */
  parse(value: unknown): T;
  /** 未提供选项时使用的默认值。 */
  default?: T;
  /** 供工具展示的说明文本。 */
  description?: string;
}
```

配置支持命名空间与选项：

```js
export default defineConfig({
  mode: "production",
  macros: {
    html: { html, css },
    sql: { macro: sql, options: { dialect: "postgres" } },
    routes,
  },
});
```

`mode` 默认 `production`，可由 CLI `--mode` 覆盖；`devOnly()` / `prodOnly()` 依据 `ctx.config.mode` 工作。模式参与缓存键（见 [../03-tooling/caching.md](../03-tooling/caching.md)）。

---

## 8. 可扩展求值

```ts
/**
 * 可注册的纯函数求值器，扩展 `ctx.evaluate()` 的能力。
 *
 * @remarks 求值器必须纯、确定、同步、无 I/O。
 * 内置字面量求值器优先级最高；插件求值器按注册顺序尝试。
 * 无法求值时返回 `kind: "unsupported"`，不是错误。
 */
interface PureEvaluator {
  /** 求值器名称，用于诊断。 */
  name: string;
  /**
   * 判断能否处理该节点。
   *
   * @param node 待求值的 AST 节点
   * @returns 是否由本求值器处理
   */
  test(node: ASTNode): boolean;
  /**
   * 执行求值。
   *
   * @param node 待求值的 AST 节点
   * @param ctx 宏上下文，提供诊断信息
   * @returns 求值结果；`kind: "unsupported"` 表示不支持，不是错误
   */
  evaluate(node: ASTNode, ctx: MacroContext): EvalResult;
}
```

- 内置字面量求值器优先级最高；插件求值器按注册顺序尝试；
- 求值器必须纯、确定、同步、无 I/O；纯计算 API 是异步约定中的例外；
- 无法求值时返回 `kind: "unsupported"`（不是错误，见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §6.1）。

---

## 9. 其它扩展钩子

| 钩子 | 作用 |
| --- | --- |
| `MacroDefinition.cacheKey?(ctx, input): Promise<string>` | 追加自定义缓存键分量；Core 对 thenable 才 `await`，可直接返回字符串（ADR-020） |
| `Diagnostic.code` 命名空间 | 核心用 `JS####`，第三方用 `PKG/CODE`（如 `SQL/001`） |
| `NodeBase.metadata?: Record<string, unknown>` | 宏专属注解，Core 不解释但必须可序列化 |

---

## 10. 稳定性与兼容策略

| 级别 | 含义 | 升级规则 |
| --- | --- | --- |
| Core Stable | `call` / `tagged` / AST 基础 API / 诊断码 | 破坏性变更需主版本 + ADR |
| Extensible | 开放联合 + 注册表 + 插件钩子 | 新增成员向后兼容；重命名走废弃期 |
| Experimental | 插件自定义 kind / 自定义节点 | 不承诺跨小版本稳定，须声明 `compat` |

**约束**：

- 插件在当前 Node 进程内以完全权限运行，不设资源限制；不得绕过 Validation 与展开链检查；插件钩子默认可异步，签名写 `Promise<T>`；Core 对 thenable 才 `await`，同步返回值走同步快速路径（ADR-020）；
- 所有扩展点都必须有对应的缓存键贡献与诊断码；
- 插件节点在跨包传递时必须声明 `compat` 范围。

详见 [../05-reference/decisions.md](../05-reference/decisions.md) ADR-010、ADR-011、ADR-013。
