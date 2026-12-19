# 05 · 宏定义与注册（defineMacro）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 宏实现

宏作者使用 JS 编写宏，统一通过 `defineMacro()` 注册：

```js
import { defineMacro } from "jsmacro";

export const optimize = defineMacro({
  id: "my-macros/optimize",
  kind: "call",
  async expand(ctx, input) {
    return ctx.optimize(input.arguments[0]);
  },
});
```

- 宏生命周期方法按异步优先设计（推荐 `async expand`）；签名写 `Promise<T>`，实现直接返回普通值或 Promise 均可；Core 对 thenable 才 `await`，同步返回值走同步快速路径（ADR-020）；
- 宏文件使用 `.macro.js` 后缀，便于工具链区分编译期与运行时代码；
- 宏模块是普通 JS 模块，由 Runtime 在编译期直接加载；
- 宏模块**只在编译期加载**，绝不进入运行时 bundle；配置加载与宏展开都在当前 Node 进程内直接执行，不做 VM/Worker 隔离、不设资源限制。

## 2. 完整类型定义（冻结）

```ts
/** Core 内置的三种调用形态。 */
type KnownMacroKind = "call" | "tagged" | "declaration";

/**
 * 宏调用形态；开放联合允许插件注册自定义 kind。
 *
 * @remarks 未注册的 kind 报 `JS0014`。
 */
type MacroKind = KnownMacroKind | (string & {});

/** 宏执行阶段，顺序固定为 collect → transform → emit。 */
type MacroPhase = "collect" | "transform" | "emit";

/**
 * 一个宏的完整定义，由 `defineMacro()` 接收并返回。
 *
 * @typeParam K - 调用形态，决定 `input` 的具体形状。
 * @typeParam O - 每宏选项的解析结果类型。
 */
interface MacroDefinition<K extends MacroKind = MacroKind, O = unknown> {
  /**
   * 注册表内唯一 id。
   *
   * @remarks 缺省为 `${package}/${name}`；同一导出名被不同身份占用时报 `JS0010`。
   */
  id?: string;

  /**
   * 调用形态。
   *
   * @remarks 自定义 kind 必须先提供 `KindHandler` 并注册，否则报 `JS0014`。
   */
  kind: K;

  /**
   * 宏读取的外部文件与环境变量（可选文件缓存键声明）。
   *
   * @remarks 对静态调用，声明后的输入参与文件编译缓存键；非静态调用不进入键（ADR-022）；JSMacro 不审计、不拦截未声明的输入，
   * 未声明但影响结果的输入由宏作者通过 `cache: false` 自行处理。
   */
  dependencies?: MacroDependencies;

  /**
   * 宏读取的共享状态键声明（可选）。
   *
   * @remarks 每项为当前宏的本地键 `key`；读取其它宏的状态时写 `owner:key`（`owner` 为状态所属宏 id）。
   * 对静态调用，声明后的键值 hash 参与文件缓存键的 `stateHash`；非静态调用不进入键（ADR-022）；声明的键在 `collect` 结束后必须存在，否则读取时报 `JS0104`；未声明的不拦截、不警告。
   */
  stateDependencies?: string[];

  /**
   * 是否允许包含该宏调用的文件使用文件编译缓存，默认 `true`。
   *
   * @remarks 设为 `false` 时：若该调用是展开前发现的静态调用，包含它的文件不读取也不写入文件编译缓存；
   * 若它是展开中生成的非静态调用或 `ctx.invoke()` 的目标，该文件不写入文件缓存（ADR-022，见 caching.md §2.1）。
   */
  cache?: boolean;

  /**
   * 宏的程序阶段，默认 `"transform"`。
   *
   * @remarks
   * - `phase: "collect"`：调用 `onProgramStart`（`collect` 阶段）；
   * - `phase: "emit"`：调用 `onProgramEnd`（`emit` 阶段）；
   * - 默认 `phase: "transform"`：两个程序钩子都不调用；
   * - 调用点的 `expand()` 始终在 `transform` 阶段执行并返回 AST，读取 `collect` 状态。
   */
  phase?: MacroPhase;

  /** 每宏选项的静态可分析校验器；非法选项报 `JS0016`。 */
  options?: OptionsSchema<O>;

  /** 共享状态初值；必须可序列化。 */
  state?: Record<string, unknown>;

  /**
   * 追加文件缓存键分量。
   *
   * @remarks 实现必须确定且不做 I/O；签名写 `Promise<string>`，可直接返回字符串；Core 对 thenable 才 `await`，普通值同步继续（ADR-020）。
   * 只对展开前的静态调用纳入文件缓存键的 `macroExtra`；非静态调用不进入键，且其为缓存敏感调用时文件不写入缓存（ADR-022，见 caching.md §2.1）。
   */
  cacheKey?(ctx: MacroContext, input: MacroInputOf<K>): Promise<string>;

  /** `phase: "collect"` 时在 collect 阶段调用；签名写 Promise，Core 对 thenable 才 await（ADR-020）。 */
  onProgramStart?(ctx: ProgramContext): Promise<void>;
  /** `phase: "emit"` 时在 emit 阶段结束前调用；签名写 Promise，可返回产物，也可不返回。 */
  onProgramEnd?(ctx: ProgramContext): Promise<void | MacroOutputObject>;

  /**
   * 异步展开入口；Core 对 thenable 才 `await`，同步返回值走同步快速路径（ADR-020）。
   *
   * @returns `ASTNode` / `ASTNode[]` / `MacroOutputObject`（或直接返回普通值）；输出须符合该 kind 的位置约束。
   */
  expand(ctx: MacroContext, input: MacroInputOf<K>): Promise<MacroOutput>;

  /**
   * 宏作者可选提供的降级实现；Core 不强制要求，也不因缺少它产生警告或诊断。
   */
  fallback?: (ctx: MacroContext, input: MacroInputOf<K>) => Promise<MacroOutput>;
}

/** 宏的外部输入声明，用于可选缓存键与可复现性声明。 */
interface MacroDependencies {
  /** 相对项目根目录的只读文件路径（支持 glob）；宏包清单中的路径相对宏包根目录。 */
  files?: string[];
  /** 读取的环境变量名；其值参与缓存键。 */
  env?: string[];
}

/**
 * 宏展开的返回形式。
 *
 * @remarks 裸 `ASTNode` / `ASTNode[]` 等价于 `{ ast }`，保持向后兼容。
 */
type MacroOutput = ASTNode | ASTNode[] | MacroOutputObject;
```

`MacroInputOf<K>` 通过 [call-tagged-declaration.md](./call-tagged-declaration.md) 的 `MacroInputMap` 声明合并扩展；`OptionsSchema`、`ProgramContext`、`MacroOutputObject` 定义于 [../05-reference/api-types.md](../05-reference/api-types.md)。

> **异步约定**：宏生命周期方法与插件钩子的签名统一写 `Promise<T>`，在 JS 中直接返回普通值也可以正常展开。Runtime 先判断返回值是否为 thenable：是才 `await`，普通值走同步快速路径直接继续（ADR-020）；推荐写法是 `async expand(...)`。开放类型、Kind 注册表与插件协议见 [../00-overview/extensibility.md](../00-overview/extensibility.md)。
>
> **缓存资格（ADR-022）**：`cache`、`dependencies`、`stateDependencies` 与 `cacheKey()` 只对展开前发现的静态调用参与文件缓存键与读取前判定；展开中生成或通过 `ctx.invoke()` 执行的调用是非静态调用，若其为缓存敏感调用（`cache: false`、声明 `dependencies` / `stateDependencies` 或实现 `cacheKey()`），Core 不写入该文件的文件缓存（见 [../03-tooling/caching.md](../03-tooling/caching.md) §2.1）。

### 2.1 自定义 kind

第三方宏包若需新调用形态：

1. 用 `declare module "jsmacro"` 扩展 `MacroInputMap` 与对应输出校验映射；
2. 提供 `KindHandler`，通过配置的 `plugins` 注册（见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §3/§4）；
3. 未注册的 kind 报 `JS0014`，重复注册报 `JS0015`；
4. 插件定义的节点/类型须声明 `compat`；实验性扩展不承诺跨小版本稳定；
5. 宏之间组合使用 `ctx.invoke()`，不得直接调用另一个宏的 `expand()`。

## 3. 注册来源

| 扩展方式 | 注册机制 | 适用场景 |
| --- | --- | --- |
| 项目级扩展 | `jsmacro.config.js` 中注册本地宏 | 项目内部的 optimize、route、env 等定制宏 |
| 宏包扩展 | npm 包通过 package 元信息声明宏入口 | 共享宏库、团队规范、第三方生态 |
| 官方内置宏 | 官方宏包 `@jsmacro/macros` 提供少量基础宏 | 统一 API、AST 构造、诊断、基础能力 |

注册优先级：**项目配置 > 第三方宏包 > 官方内置宏**；冲突处理见 [macro-import.md](./macro-import.md) 第 3 节。

## 4. 推荐宏包结构

```text
my-macros/
├── package.json           # 含 "jsmacro" 清单字段
├── index.js               # 宏包入口 / 元信息（仅编译期）
└── macros/
    ├── optimize.macro.js
    └── inline.macro.js
```

普通运行时入口与宏入口应分离。清单必须明确：宏入口、导出名、kind、版本兼容范围与依赖声明。详见 [../03-tooling/package-spec.md](../03-tooling/package-spec.md)。

## 5. 信任与外部输入（冻结）

JSMacro **不设能力门禁**：宏以构建进程权限运行，`ctx` 始终提供全部 API，用户无需配置任何权限。

- 宏不做能力限制或能力声明；没有 `capabilities` 字段。
- `fallback` 是宏作者可选提供的降级路径；Core 不强制要求，也不因缺少它产生警告或诊断；
- 宏可以自由读取文件/环境变量、访问网络、写产物；直接使用宿主 Node API（`fs`、`fetch`、`http`、`process.env` 等），也可选用 `ctx.source` 便利 API。JSMacro 不提供环境变量或网络请求专用 API。`dependencies` / `stateDependencies` 只是**可选缓存键声明**：声明后对应输入进入缓存键；未声明不拦截、不警告，由宏作者通过 `cache: false` 或自行保证可复现（见 [runtime-security.md](../02-compiler/runtime-security.md) §2）；
- 可复现构建由宏作者声明依赖/关闭缓存，并可由 CI 双构建 diff 辅助检查（见 [runtime-security.md](../02-compiler/runtime-security.md) §5）；
- 信任模型：宏 = 受信任的构建期代码，等同于 `devDependency` / webpack / ESLint 插件（见 [runtime-security.md](../02-compiler/runtime-security.md) §1）；
- JSMacro 不提供任何类型信息，宏仅基于 AST 结构与外部元数据工作（见 [../00-overview/vision.md](../00-overview/vision.md) §1.1）。

## 6. 宏作者约定（强制）

| 约定 | 理由 |
| --- | --- |
| 外部输入（文件/环境/共享状态）在 `dependencies` / `stateDependencies` 声明；网络等其它输入关闭缓存 | 声明后进入缓存键；未声明不拦截、不警告，结果正确性由宏作者负责 |
| 返回的 AST 节点必须结构合法 | 由 AST Validation 校验（见 [ast-quote-context.md](./ast-quote-context.md)） |
| 对可能求值的参数使用临时绑定 | 防止重复求值（见 [../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md)） |
| 自定义 kind 必须注册 `KindHandler` | 否则 `JS0014`，并声明 `compat`（见 [../00-overview/extensibility.md](../00-overview/extensibility.md)） |
| 组合其它宏必须用 `ctx.invoke()` | 保证展开链与 Validation 检查不被绕过 |
| 共享状态值必须可序列化 | 参与缓存键与可复现构建校验 |
| 产物推荐经 Artifact Store 返回 | 便于缓存与清理；直接写文件同样允许，但 Core 不跟踪其内容，不参与缓存键与清理 |
| 生成宏调用或使用 `ctx.invoke()` 时注意缓存资格 | 展开中生成或调用的缓存敏感宏使该文件不写入文件缓存（ADR-022，见 caching.md §2.1） |
| 第三方诊断码使用 `PKG/CODE` 命名空间 | 避免与核心 `JS####` 冲突（见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md)） |
