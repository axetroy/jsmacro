# 31 · 决策记录与 RFC 冻结（ADR）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档记录影响架构的关键决策。原 v1.0 草案 §17.2 的 6 项开放问题已全部定稿；后续评审依次移除权限模块（ADR-012）与 TypeScript 作用域（ADR-013），调整为进程内无限制执行与宿主 API（ADR-015/016/017），并增加编译期共享元数据 `ctx.meta`（ADR-018）；一致性与状态/元数据边界评审明确命名约定与缓存语义（ADR-019）；异步性能评审保持异步优先并增加同步快速路径（ADR-020）；缓存评审将 V1 缓存精简为文件编译缓存一层（ADR-021）。
> 后续变更须新增 ADR 并提升次版本号；破坏性变更提升主版本号。最新 ADR-022 明确文件缓存键只统计静态调用，并禁止非静态缓存敏感调用写入文件缓存。ADR-023 明确缓存键计算不得产生共享状态副作用，且 `ctx.uniqueIdentifier()` 的计数器按编译单元全局单调。

## 1. 决策索引

| ADR | 主题 | 状态 | 冻结的草案开放项 |
| --- | --- | --- | --- |
| [ADR-001](#adr-001虚拟导出与模块解析) | 虚拟导出与模块解析 | Accepted | §17.2-1 |
| [ADR-002](#adr-002仅-javascript-的独立-core) | 仅 JavaScript 的独立 Core | Accepted（经 ADR-013 修订） | 早期架构取舍 |
| [ADR-003](#adr-003宏调用形态与输入) | 宏调用形态与输入 | Accepted | §17.2-4 |
| [ADR-004](#adr-004-parser-adapter-与语法支持矩阵) | Parser Adapter 与语法矩阵 | Accepted（经 ADR-013/017 修订） | §17.2-2 |
| [ADR-005](#adr-005-quote-插值规则) | Quote 插值规则 | Accepted | §17.2-3 |
| [ADR-007](#adr-007宏包清单版本与缓存依赖) | 宏包清单、版本与缓存依赖 | Accepted（经 ADR-012/015/017 修订） | §17.2-5 |
| [ADR-008](#adr-008-循环检测与失败恢复) | 循环检测与失败恢复 | Accepted | 发布前评审 |
| [ADR-009](#adr-009-公共类型单一真值来源) | 公共类型单一真值来源 | Accepted | 发布前评审 |
| [ADR-010](#adr-010-开放扩展协议) | 开放扩展协议 | Accepted | 扩展性评审 |
| [ADR-011](#adr-011-三阶段共享状态与产物) | 三阶段、共享状态与产物 | Accepted | 扩展性评审 |
| [ADR-012](#adr-012-默认信任与能力开放) | 默认信任与能力开放 | Accepted（经 ADR-015/016/017 修订） | 权限模型评审 |
| [ADR-013](#adr-013-仅-javascript-作用域) | 仅 JavaScript 作用域 | Accepted | 作用域评审 |
| [ADR-014](#adr-014异步宏) | 异步宏 | Accepted（经 ADR-015/016 修订） | 异步评审 |
| [ADR-015](#adr-015进程内执行无资源限制与不审查) | 进程内执行、无资源限制与不审查 | Accepted（经 ADR-016 修订） | 进程内执行评审 |
| [ADR-016](#adr-016宿主-api-与移除-remoteapi) | 宿主 API 与移除 RemoteAPI | Accepted（经 ADR-017 修订） | 宿主 API 评审 |
| [ADR-017](#adr-017移除-envapi-parsercapabilities-与能力标签) | 移除 EnvAPI、ParserCapabilities 与能力标签 | Accepted | 能力与便利 API 评审 |
| [ADR-018](#adr-018macrocontext-增加编译期元数据-ctxmeta) | MacroContext 增加编译期元数据 `ctx.meta` | Accepted（经 ADR-019 修订） | 元数据评审 |
| [ADR-019](#adr-019一致性与状态元数据边界修订) | 一致性与状态/元数据边界修订 | Accepted | 一致性评审 |
| [ADR-020](#adr-020异步优先与同步快速路径) | 异步优先与同步快速路径 | Accepted | 异步性能评审 |
| [ADR-021](#adr-021缓存精简为文件编译缓存) | 缓存精简为文件编译缓存 | Accepted（经 ADR-022 补充） | 缓存评审 |
| [ADR-022](#adr-022文件缓存键只覆盖静态调用) | 文件缓存键只覆盖静态调用 | Accepted | 缓存键循环评审 |
| [ADR-023](#adr-023缓存键计算隔离与全局唯一标识符计数器) | 缓存键计算隔离与全局唯一标识符计数器 | Accepted | 并发与缓存一致性评审 |

> 原 ADR-006（TypeProvider 快照协议）随 ADR-013 整体移除，不再适用。

## 2. §17.2 开放项 → ADR 映射

| # | 原开放问题 | 冻结结论 | ADR |
| --- | --- | --- | --- |
| 1 | 虚拟导出与运行时 `jsmacro` 包的模块解析和声明文件机制 | 精确 specifier 匹配 + 注册表映射建立绑定；不生成声明文件；注册表决定执行 | ADR-001 |
| 2 | Parser Adapter 首选实现、语法支持矩阵 | 默认 ESTree 生态解析器（JS + JSX）；仅 JS 语法；TS/TSX/泛型/装饰器不支持 | ADR-004 |
| 3 | Quote 插值在表达式/语句/声明/模板上下文的精确规则 | 四类独立 Parser 入口与节点检查，错误码 JS0400–JS0402 | ADR-005 |
| 4 | `call`/`tagged`/`declaration` 完整输入/输出定义 | `MacroInputMap` + `MacroInputOf<K>` 冻结；输出位置校验 JS0300/JS0301 | ADR-003 |
| 5 | 宏包清单、版本兼容与缓存依赖清单格式 | `package.json#jsmacro` 清单冻结；不强制签名/验签；依赖可选声明进入缓存键 | ADR-007（经 ADR-015/017 修订） |
| 6 | TypeProvider 与宏展开之间的快照协议 | **随 ADR-013 移除**：JSMacro 不提供类型信息 | ADR-013 |

---

## ADR-001：虚拟导出与模块解析

- **状态**：Accepted（经 ADR-013 修订：移除声明文件生成）
- **背景**：用户从 `jsmacro` 导入的宏并非该 npm 包的真实运行时导出；需确定性解析且不误判同名普通函数。
- **决策**：
  1. 仅精确匹配 `"jsmacro"` 与配置 `aliases` 的 specifier 进入宏解析路径；
  2. 注册表提供 `exportName → MacroIdentity` 映射，为每个 specifier 建立 `LocalBinding`；
  3. 宏调用必须能追溯到该绑定；
  4. 不生成任何声明文件；注册表是宏身份的唯一真值来源；
  5. 仅静态 `import ... from` 与 `.cjs` 静态解构 `const { x } = require("jsmacro")` 进入宏路径；`export ... from`、`export *`、`import()`、动态 `require` 报 `JS0013`；
  6. 宏生成的 `import` 必须以 `synthetic` origin 注册进绑定表后再消除；
  7. `jsmacro` 无运行时导出，应用源码把其导出用作运行时值报 `JS0012`；局部遮蔽的绑定不视为宏调用。
- **后果**：合法语法零侵入；同名运行时函数安全。详见 [../01-language/macro-import.md](../01-language/macro-import.md)。

## ADR-002：仅 JavaScript 的独立 Core

- **状态**：Accepted（经 ADR-013 修订）
- **背景**：早期考虑让 JSMacro 直接承担 TS 解析与类型服务，会使 Core 承担过多复杂度；后续评审决定完全移除 TypeScript 作用域。
- **决策**：Core 只处理 JavaScript（可选 JSX）；零 TypeScript 依赖；TS 用户必须先 transpile。
- **后果**：核心、Parser、配置与诊断显著简化；放弃类型驱动宏与泛型实参。详见 [../00-overview/architecture.md](../00-overview/architecture.md)。

## ADR-003：宏调用形态与输入

- **状态**：Accepted（经 ADR-013 修订：移除 typeArguments）
- **背景**：强制统一为函数调用会丢失 Tagged Template 的静态片段与插值边界。
- **决策**：
  - 统一 `expand(ctx, input)` 入口，保留 `call` / `tagged`，`declaration` 自 V1.0 加入；
  - 冻结 `CallMacroInput`（callee / arguments）、`TaggedMacroInput`（tag / quasis / expressions）、`DeclarationMacroInput`（declaration / name / initializer）及 `MacroInputOf<K>`；
  - 输出位置校验：表达式宏须返回 `Expression`（JS0300），声明宏须返回 `Statement[]`（JS0301）。
- **后果**：不同任务保留最合适语法；四层统一。详见 [../01-language/call-tagged-declaration.md](../01-language/call-tagged-declaration.md)。

## ADR-004：Parser Adapter 与语法支持矩阵

- **状态**：Accepted（经 ADR-013/017 修订）
- **背景**：手写完整 ECMAScript Parser 不现实；需冻结首选实现与支持矩阵。
- **决策**：
  - 默认适配器基于 ESTree 生态解析器，启用 JSX 插件；
  - Parser 内部节点不得直接暴露为宏 API；不向宏暴露能力标志（经 ADR-017）；
  - 支持矩阵：ES2020/ES2022/JSX/模块语法必须；TS 类型/TSX/泛型/`as`/`satisfies`/装饰器/实验语法不支持。
- **后果**：覆盖项目实际 JS 语法；Parser 可替换。详见 [../00-overview/architecture.md](../00-overview/architecture.md) §3。

## ADR-005：Quote 插值规则

- **状态**：Accepted
- **背景**：Quote 插值若打印成字符串再解析会丢失 AST 身份与源位置。
- **决策**：
  - 插值必须插入 AST 节点，静态语法由 Parser 解析；
  - 提供 `quote` / `quote.statement` / `quote.declaration` / `quote.program` 四类入口；
  - 表达式/语句/声明槽分别要求 `Expression` / `Statement` / `Declaration`，违规 JS0400/JS0401/JS0402；
  - 动态复杂构造改用 `ASTFactory`。
- **后果**：模板构造安全且可调试。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §5。

## ADR-007：宏包清单、版本与缓存依赖

- **状态**：Accepted（经 ADR-012/015/017/021 修订：移除权限检查、签名、输入审计与能力标签；依赖声明用于文件编译缓存键）
- **背景**：宏包需要统一的元信息格式以支持注册、版本兼容与可复现缓存。
- **决策**：
  - `package.json#jsmacro` 清单：`entry`、`exports`、`compat`、`dependencies` 等；不包含能力标签或强制签名文件；
  - 不声明 `capabilities`，宏能力不做限制；
  - 不要求 `signature.json`，不进行验签；宏包按普通 npm 包信任模型处理；
  - `dependencies.files` / `dependencies.env` 是可选缓存键声明；未声明不拦截、不警告，由宏作者通过 `cache: false` 或 CI 双构建负责。
- **后果**：第三方生态与普通 npm 包一致，无额外签名与审查门槛。详见 [../03-tooling/package-spec.md](../03-tooling/package-spec.md)。

## ADR-008：循环检测与失败恢复

- **状态**：Accepted
- **背景**：初版用全局内容集合检测循环，会误判两次相同调用与菱形依赖；也未定义失败后的节点处理。
- **决策**：
  - 循环检测基于**当前宏身份链**（`call.chain` 含 `call.macroId` 才报错），不使用 `callId`；
  - 失败恢复原则：**保留原始调用节点并报诊断，不写回半成品**；
  - 编译器内部用 `DiagnosticAPI.report()`，宏作者用 `DiagnosticAPI.error()`（返回 `never`）。
- **后果**：合法重复调用不再被误报；Emit 前 JS0601 是安全网。详见 [../02-compiler/pipeline.md](../02-compiler/pipeline.md) §2、§7。

## ADR-009：公共类型单一真值来源

- **状态**：Accepted（经 ADR-013 修订：移除类型服务类型）
- **背景**：多章各自声明 `MacroConfig` / `JSMacroConfig`，`DiagnosticAPI`、`SourceAPI`、`EvalResult`、`ScopeRef` 被引用却无定义。
- **决策**：新增 [api-types.md](./api-types.md) 作为公共类型唯一真值来源；配置类型统一为 `JSMacroConfig`；`DiagnosticAPI.error()` 返回 `never`；`evaluate()` 规则与 `EvalResult` 冻结。
- **后果**：API 可静态检查。

## ADR-010：开放扩展协议

- **状态**：Accepted（经 ADR-012/013/017 修订：移除能力注册表、能力标签与类型扩展点）
- **背景**：初版把宏形态、AST 节点类型等设计成封闭联合，第三方无法扩展；编译器除 Parser 外无扩展点。
- **决策**：
  - 开放联合 + `MacroInputMap` 声明合并 + `KindHandler` 注册表 + `CompilerPlugin.hooks`；
  - 开放类型不跳过运行时校验：未注册 kind 报 `JS0014`，重复注册报 `JS0015`；
  - 不提供能力标签（经 ADR-017 移除）；
  - 新增 `ctx.invoke()` 作为宏组合的唯一合法路径；
  - 配置支持命名空间、每宏 `options`、`mode`、可扩展求值器 `PureEvaluator`；
  - 第三方诊断码使用 `PREFIX/CODE`。
- **后果**：宏作者可在不修改 Core 的前提下定义新形态；运行时校验与 `compat` 兜底。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md)。

## ADR-011：三阶段、共享状态与产物

- **状态**：Accepted（经 ADR-012/013 修订：移除类型声明产出）
- **背景**：路线图承诺 `routes`/`glob`/`registry`，但初版架构只有单文件展开，没有跨文件信息交换。
- **决策**：
  - `collect` → `transform` → `emit` 三阶段，阶段边界由 Core 强制；
  - `SharedStateAPI` 传递可序列化状态，键按宏 id 命名空间化；
  - `MacroArtifact` 与虚拟 Artifact Store，由 Core 在 `emit` 阶段统一提交；产物写入不设门禁；
  - `MacroOutput` 扩展为 `{ ast, artifacts }`，向后兼容裸 AST。
- **后果**：`routes`/`glob`/`registry` 首次具备可实现性。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6。

## ADR-012：默认信任与能力开放

- **状态**：Accepted（经 ADR-015/016/017 修订：移除输入审计、强制签名、运行时隔离/限制、远端 API 与能力标签）
- **背景**：`permissions` + `requires` 双重门禁比 JS 生态惯例更严格，给使用者带来门槛；且宏包在 `install` 阶段即可执行任意代码，运行时能力拦截对安全提升有限。
- **决策**：
  - 删除 `config.permissions`、`MacroDefinition.requires`、`CapabilityHandler` 及错误码 `JS0200`/`JS0203`/`JS0204`/`JS0205`；
  - 宏与插件以构建进程权限运行；能力不做限制，也不声明 `capabilities`（经 ADR-017）；
  - 不审计外部输入/共享状态读取；`dependencies` / `stateDependencies` 仅作为可选缓存键声明，未声明由宏声明 `cache: false` 与 CI 双构建负责（经 ADR-015）；
  - 供应链安全由锁文件与可信 registry 承担，不强制签名、不验签（经 ADR-015）；
  - 宏与插件在当前 Node 进程内直接执行，不使用 VM/Worker，不设资源限制（经 ADR-015）。
- **后果**：用户零配置；安全责任转移到"只信任你安装的宏包"与 CI 可复现校验。详见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md)。

## ADR-013：仅 JavaScript 作用域

- **状态**：Accepted（取代所有 TS/类型相关条款）
- **背景**：同时支持 JS/TS 使 Core 承担 TS 节点、`type` 上下文、泛型实参、类型服务与 `.d.ts` 生成的复杂度；而 TS 项目本就已有 transpile 步骤。
- **决策**：
  - JSMacro 的作用域**只有 JavaScript**（可选 JSX）；不解析、不生成 TypeScript；
  - TS 用户必须先由 `tsc`/`esbuild`/`swc` 转译为 JS，JSMacro 在 transpile 之后运行；
  - 删除 TypeProvider、TypeInfo、TypeSnapshot、`typeArguments`、`TypeNode`、`preserveTypeScript`、`import type` 处理与所有类型相关错误码；
  - 删除类型驱动宏（`schema<T>()` / `serialize<T>()`）及 `jsmacro typegen`；V0.3 阶段整体移除；
  - 类型检查由用户 TS 流程在 transpile 阶段完成；Source Map 由工具链链式合成；
  - `config` 文件改为 `.js` / `.mjs`；宏模块改为 `.macro.js`。
- **后果**：核心、Parser、配置、缓存与诊断显著简化；代价是放弃显式泛型实参类型与类型驱动生成。详见 [../00-overview/vision.md](../00-overview/vision.md) §1.1、[../00-overview/architecture.md](../00-overview/architecture.md) §4.1。

---

## ADR-014：异步宏

- **状态**：Accepted（经 ADR-015/016/020 修订：移除输入审计、超时/并发限制、强制验签与远端专用 API，增加同步快速路径）
- **背景**：部分宏需要读取文件、访问网络或执行其它异步 I/O。Callback 风格只是隐藏异步，组合、错误处理与顺序更难保证。
- **决策**：
  - 宏生命周期方法（`expand`、`fallback`、`onProgramStart`、`onProgramEnd`、`cacheKey`）、`ctx.invoke()` 与插件钩子按异步优先设计，签名写 `Promise<T>`；
  - Core 先判断返回值是否为 thenable：是才 `await`，普通值直接同步继续（ADR-020）；运行期直接返回普通值或 Promise 均可；推荐 `async expand`；
  - 纯计算 API（`ASTFactory`、`Quote`、`ctx.evaluate`、`ctx.uniqueIdentifier`、`ctx.optimize`、`PureEvaluator`）保持同步；
  - 宏直接使用宿主 Node API（如 `fetch` / `http` / `fs`）执行异步 I/O；JSMacro 不提供专用网络请求 API 或远端响应缓存（ADR-016）；
  - 不设全局并发、超时或资源限制，由宏作者自行控制（ADR-015）；
  - 远端宏代码按普通 npm 包获取与信任，不强制签名/验签；宏在 `expand()` 中可直接使用宿主网络 API（ADR-015/016/017）。
- **后果**：管线、Runtime、插件钩子与缓存改为异步；直接返回普通值由同步快速路径处理（ADR-020）；不采用 callback 主接口。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §6.2、[../02-compiler/pipeline.md](../02-compiler/pipeline.md)、[../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §8。

## ADR-015：进程内执行、无资源限制与不审查

- **状态**：Accepted（经 ADR-016 修订：移除远端专用 API 与 `JS0105`）
- **背景**：使用 Worker/VM 会在宏与 Core 之间引入 AST/值的序列化与结构化克隆开销；webpack / ESLint 等插件的惯例是不做沙箱、不做审查，由作者对插件行为负责。
- **决策**：
  - 宏与插件在当前 Node 进程内直接加载执行，不使用 Worker、VM 或子进程隔离；
  - 取消所有运行时限制：无超时、内存、调用数、展开深度、节点数、输出大小、并发、状态键数限制；无 `RuntimeLimits`、`BudgetCounter` 与配置中的 `runtime` 字段；
  - 取消能力门禁、输入审计、审查与强制签名/验签；宏可以自由进行 I/O、网络请求、子进程等任意 Node 操作；
  - 删除错误码 `JS0101`、`JS0702`、`JS0703`、`JS0801`；`JS0102` 仅表示宏执行异常或 Promise rejection；
  - 保留循环展开检测（`JS0100`）、AST Validation、Hygiene、状态阶段规则（`JS0103`/`JS0104`/`JS0110`）、宏异常捕获（`JS0102`）、插件异常捕获（`JS0900`）与版本/依赖冲突检查（`JS0800`/`JS0802`/`JS0803`）；
  - `dependencies`、`stateDependencies` 仅作为可选缓存键声明；未声明不阻止执行、不自动禁用缓存、不产生警告；宏作者可通过 `cache: false` 关闭缓存；
  - 宏死循环、阻塞、内存耗尽或安全问题由宏作者负责；用户只应安装并运行信任的宏包。
- **后果**：消除跨线程/跨上下文序列化开销，宏可以直接使用完整 Node 生态；安全与可靠性责任归属宏作者与使用者。详见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md)、[../02-compiler/plugin-isolation.md](../02-compiler/plugin-isolation.md)、[../02-compiler/concurrency.md](../02-compiler/concurrency.md)。

## ADR-016：宿主 API 与移除 RemoteAPI

- **状态**：Accepted（经 ADR-017 修订：同步移除 `ctx.env`）
- **背景**：宏在宿主 Node 进程中运行，可以直接使用宿主提供的 `fetch` / `http` / `https` / `fs` / `child_process` 等方法。`ctx.remote.fetch()` 这类 RemoteAPI 只是对宿主能力的重复封装，还引入额外的缓存与错误码语义。
- **决策**：
  - 移除 `ctx.remote`、`RemoteAPI`、`RemoteFetchOptions`、`RemoteResponse`；宏直接使用宿主 Node API；
  - 移除 `dependencies.remote` 与远端响应缓存（缓存层、序列化格式与目录）；
  - 移除错误码 `JS0105`；宏内部的网络失败属于宏异常，未捕获时按 `JS0102` 处理，宏可自行捕获与降级；
  - 异步宏设计保持不变；结果依赖网络响应的宏应设置 `cache: false`，或自行缓存并把结果纳入 `cacheKey` / `macroExtra`；
  - `ctx.source` / `ctx.state` 仍作为可选便利 API 保留；`ctx.env` 经 ADR-017 移除。
- **后果**：减少 API 面积与维护成本；不提供内置远端缓存，网络数据的可复现性由宏作者负责。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §6.2、[../05-reference/api-types.md](../05-reference/api-types.md) §4、[../03-tooling/caching.md](../03-tooling/caching.md)。

## ADR-017：移除 EnvAPI、ParserCapabilities 与能力标签

- **状态**：Accepted
- **背景**：宏在宿主 Node 进程中运行，环境变量可直接通过 `process.env` 读取；宏能力不做限制，也不需要能力标签或 Parser 能力查询。
- **决策**：
  - 移除 `ctx.env` 与 `EnvAPI`；直接使用宿主 `process.env`；`dependencies.env` 仍可作为可选缓存键声明；
  - 移除 `ctx.capabilities` 与 `ParserCapabilities`；Parser 支持矩阵由 Adapter 实现决定，宏不查询能力标志；
  - 移除 `MacroCapability`、`MacroDefinition.capabilities` 与宏包清单中的 `jsmacro.capabilities`；
  - `ctx.source` / `ctx.state` 等不涉及能力限制的便利 API 保留。
- **后果**：API 与清单进一步精简；宏的所有行为直接由宿主能力决定，不做能力声明或检测。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §3、[../01-language/define-macro.md](../01-language/define-macro.md) §2、[../03-tooling/package-spec.md](../03-tooling/package-spec.md) §1。

## ADR-018：MacroContext 增加编译期元数据 `ctx.meta`

- **状态**：Accepted（经 ADR-019 修订：明确命名约定与缓存语义）
- **背景**：宏之间或后续阶段需要传递轻量上下文信息（如扫描结果、约定标记、生成的路径表等）。`ctx.state` 按宏 id 命名空间化、仅 `collect` 阶段可写且要求可序列化，不适合所有临时共享场景。
- **决策**：
  - `MacroContext`、`ProgramContext` 与 `CompileEnv` 增加 `meta: MacroMetadataAPI`，分别通过 `ctx.meta` / `programCtx.meta` / `env.meta` 访问同一数据源；
  - 元数据跨宏、跨文件、跨阶段可见，任意阶段可读写，不做权限或阶段限制；
  - 键不自动命名空间化，约定使用 `owner/key` 形式（经 ADR-019 明确）避免冲突；
  - 值可以是任意 JS 值；若元数据影响宏输出，读取方应将其纳入 `cacheKey` 或设置 `cache: false`；
  - 元数据仅存在于单次编译内存中，不跨构建持久化，不自动进入缓存键或磁盘缓存；
  - `SharedStateAPI` 的命名空间化、阶段写入限制与可序列化要求保持不变。
- **后果**：宏之间多了一种轻量的会话级信息传递方式；安全性、持久化与缓存一致性仍由宏作者负责。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §3、[../05-reference/api-types.md](../05-reference/api-types.md) §7、[../00-overview/extensibility.md](../00-overview/extensibility.md) §6.3。

## ADR-019：一致性与状态/元数据边界修订

- **状态**：Accepted
- **背景**：全新评审发现四处未随 ADR-015/017 更新的描述，以及 `ctx.state` 与 `ctx.meta` 边界、缓存语义、依赖图边类型、展开与并发细节需要明确。
- **决策**：
  - 清理能力标签残留（DESIGN、extensibility、宏包清单描述）与求值器“步骤超限”描述；`EvalResult.failed` 仅表示结果不可序列化；
  - 诊断可包含宏调用栈信息，统一 diagnostics / runtime-security / partial-compilation 的说法；补全 Validation 清单与部分编译边界；
  - 用命名区分两种共享数据：`ctx.state` 是宏内部状态，键为宏本地名（如 `routes`），自动以宏 id 命名空间化；`ctx.meta` 是全局共享元数据，键约定使用 `owner/key` 前缀（如 `my-macro/routes`）；
  - 元数据缓存语义：命中缓存时该文件的 `expand()` 不执行（V1 为文件编译缓存，见 ADR-021），其中的 `ctx.meta.set()` 不会发生；需要在缓存命中后仍可读到的元数据应在 `collect` / `onProgramStart` 写入；宏输出若依赖这些元数据，应设置 `cache: false` 或通过 `cacheKey` 纳入缓存键；
  - Core 默认不把 `span` / `comments` / `origin` 作为独立的缓存键分量；宏若读取这些字段且结果受非文件输入影响，由宏作者通过 `cacheKey` 或 `cache: false` 负责；
  - 依赖图拆分为 `reads`（`dependencies.files`）与 `imports`（模块静态 import 闭包）两类边；
  - `JS0104` 仅在 `stateDependencies` 中声明的键缺失时触发；未声明且不存在的键返回 `undefined`；
  - `phase` 与程序钩子的对应关系：`collect` 调用 `onProgramStart`，`emit` 调用 `onProgramEnd`，默认 `transform` 两者都不调用；`onProgramEnd` 可不返回产物；
  - 展开顺序：内层调用展开后从队列移除，避免重复展开；任一内层调用失败时外层调用跳过并保留原节点；不同文件在 `transform` 阶段并发执行，诊断最终按文件路径与源位置排序；
  - `ctx.invoke()` 校验 `input.kind` 与目标宏定义匹配，共享调用方的 `currentFile` 与 `meta`，不读取文件编译缓存；
  - `Diagnostic` 可包含宏调用栈；`ProgramContext.config` / `CompileEnv.config` 类型统一为 `Readonly<JSMacroConfig>`。
- **后果**：文档与 ADR 一致；`state` 与 `meta` 的用途、命名与缓存责任更清晰。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §3、[../00-overview/extensibility.md](../00-overview/extensibility.md) §6、[../03-tooling/caching.md](../03-tooling/caching.md) §3、[../02-compiler/dependency-graph.md](../02-compiler/dependency-graph.md) §1。

## ADR-020：异步优先与同步快速路径

- **状态**：Accepted
- **背景**：宏生命周期、`ctx.invoke()` 与插件钩子需要支持异步 I/O，因此按异步优先设计。若 Core 对每个返回值都无条件 `await`，纯同步宏也会为每次调用支付一次微任务调度；callback 风格虽可避开 Promise，但会破坏组合、错误处理与顺序语义，因此不采用 callback 作为主接口。
- **决策**：
  - 公开接口保持不变：宏生命周期方法、`ctx.invoke()` 与插件钩子签名写 `Promise<T>`，实现可直接返回普通值或 Promise；
  - Core 在调用点先判断返回值是否为 thenable（`typeof value?.then === "function"`）：是 thenable 才 `await`；普通值直接同步继续执行，不为该次宏/钩子调用产生微任务等待；
  - `ctx.invoke()` 对宏作者仍返回 Promise，调用方按 Promise 使用；快速路径只作用于 Core 侧调用宏生命周期方法、`cacheKey`、插件钩子以及 `invoke()` 内部执行被调宏的位置；
  - 错误处理一致：同步抛出、读取 `then` 属性时抛错与异步 rejection 都在调用点捕获，宏报 `JS0102`，插件钩子报 `JS0900`；
  - 宏展开顺序、Validation、循环检测、失败恢复与诊断顺序不因快速路径改变；
  - 编译入口（如 `expandProgram`）仍返回 Promise，与现有异步管线兼容；管线自身的异步边界仍可能产生微任务，本决策不承诺整条管线零微任务；
  - 不采用 callback 作为宏或插件的主接口。
- **后果**：纯同步宏的每次调用不再无条件 `await` 返回值，减少逐宏的微任务调度；异步宏行为不变；宏作者写法不变（推荐 `async expand`，同步宏可直接 `return`）。缓存键计算中的 `cacheKey` 同样遵循快速路径（见 [../03-tooling/caching.md](../03-tooling/caching.md) §2）。详见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §6.2、[../02-compiler/pipeline.md](../02-compiler/pipeline.md) §2、[../05-reference/api-types.md](../05-reference/api-types.md) §7。

## ADR-021：缓存精简为文件编译缓存

- **状态**：Accepted
- **背景**：原设计包含宏模块缓存、宏展开缓存、文件编译缓存三层，并附带压缩、LRU 淘汰、预热、统计与复杂的缓存键序列化。宏模块加载已由 Node 模块缓存负责；文件级缓存已能覆盖大多数增量构建收益；对任意可信宏默认按宏展开结果缓存，容易因未声明输入产生难以排查的旧结果。
- **决策**：
  - V1 只保留**文件编译缓存**一层，缓存单文件的 JS、Source Map 与该文件宏展开产生的 artifacts；
  - **宏展开缓存推迟到后续版本**，确认有真实性能需求后再评估；
  - **移除宏模块缓存层**，宏模块由 Node 自身模块缓存管理，其内容与本地依赖闭包进入文件缓存键的 `registryHash`；
  - 移除压缩（gzip/zstd）、容量上限与 LRU 淘汰、`warm` 预热命令、`cache stats` 统计命令、`--cache-stats` / `--cache-debug` / `--cache-clear` 开关与 `cache.compression` 配置；缓存目录由用户手动清理；
  - 缓存键精简为 `FileCacheKey`：`filePath`、`sourceHash`、`configHash`、`registryHash`、`dependencies`（files/env）、`stateHash`、`macroExtra`、`version`；
  - 缓存值为纯 JSON（`FileCacheEntry`），包含 `version`、`filePath`、`outputHash`、`code`、`sourceMap`、`artifacts`，不再需要 `bigint` / `undefined` 扩展编码；
  - 缓存格式版本改为单一整数 `version`，任何不兼容变更加 1，不匹配则删除条目、重新编译并报 `JS0701`；
  - 保留 `dependencies`、`stateDependencies` 与 `cacheKey()`，统一作为**文件编译缓存键**的可选声明；`cache: false` 对静态调用使包含该宏调用的文件不读取也不写入文件缓存（静态/非静态调用范围由 ADR-022 补充）；
  - `MacroDefinition` 的 `stateDependencies` 与 `cacheKey()` 语义不变，但作用范围从“宏展开缓存”改为“文件编译缓存”；移除 `KindHandler.inputKey()`（仅用于宏展开缓存）；
  - 命中文件编译缓存时跳过该文件的展开、校验与代码生成，解析与宏发现仍执行；`collect` / `emit` 程序钩子每次构建都会执行；
  - 命中缓存时该文件的 `expand()` 不执行，`ctx.meta` 的写入不会发生；依赖 `ctx.meta` 输出的宏应设置 `cache: false` 或通过 `cacheKey` 纳入缓存键。
- **后果**：缓存实现、测试与文档显著简化；V1 的增量构建收益来自文件级复用；宏级展开复用留待后续版本按需设计。本 ADR 取代此前关于宏模块缓存、宏展开缓存、压缩/LRU/预热/统计的设计；ADR-007/014/016/018/019/020 中涉及“展开缓存”的描述按本 ADR 修订为文件编译缓存。详见 [../03-tooling/caching.md](../03-tooling/caching.md)、[../03-tooling/cache-serialization.md](../03-tooling/cache-serialization.md)、[../02-compiler/dependency-graph.md](../02-compiler/dependency-graph.md) §5。

## ADR-022：文件缓存键只覆盖静态调用

- **状态**：Accepted（补充 ADR-021）
- **背景**：ADR-021 的 `FileCacheKey` 把文件中所有宏调用的 `cacheKey()`、`stateDependencies` 与 `cache: false` 纳入缓存键和资格判断。但宏可以在展开时生成新的宏调用，或通过 `ctx.invoke()` 调用其它宏；这些调用的 `input`、`callId`、`cacheKey()`、`stateDependencies` 与 `cache: false` 在判断缓存命中前尚不存在。先展开再判定会失去缓存收益，按展开前信息判定又可能漏掉生成调用的依赖或 `cache: false` 并返回旧结果，形成循环依赖；`ctx.invoke()` 目标宏的依赖也没有进入调用方文件键。
- **决策**：
  - 区分**静态调用**（宏发现阶段，含插件 `onDiscover`，且在展开前即可确定 `input` 的调用，包括递归位于其 `input` 中的内层调用）与**非静态调用**（展开期间生成的调用与 `ctx.invoke()` 执行的子调用）；
  - `FileCacheKey` 的 `macroExtra`、`stateHash` 及读取缓存前的 `cache: false` 判定只统计静态调用；读取前不展开、不推测生成调用；
  - 实际展开（缓存未命中）时记录所有实际执行的调用。若任一非静态调用是**缓存敏感调用**（`cache: false`，或声明 `dependencies` / `stateDependencies`，或实现 `cacheKey()`），Core 不写入该文件的文件编译缓存；不提供 `cacheKey()` 覆盖例外；
  - `ctx.invoke()` 不读取也不写入文件编译缓存；被调宏的 `cacheKey()`、`dependencies`、`stateDependencies` 不进入调用方文件缓存键；目标宏为缓存敏感调用时调用方文件不写入缓存；
  - `registryHash` 包含宏定义的缓存相关元数据（`cache`、`dependencies`、`stateDependencies`、`cacheKey` 实现）与宏模块内容，相关字段或实现变更使文件缓存失效；
  - 不新增错误码；是否写入缓存可通过 `--trace-macros` 观察。
- **后果**：消除文件缓存键的循环依赖与缓存陈旧风险。代价是展开中生成或通过 `ctx.invoke()` 调用缓存敏感宏的文件不参与文件缓存；需要缓存时应避免这种组合，或改为静态调用。详见 [../03-tooling/caching.md](../03-tooling/caching.md) §2.1。

## ADR-023：缓存键计算隔离与全局唯一标识符计数器

- **状态**：Accepted（补充 ADR-020、ADR-022）
- **背景**：`Expander` 在文件编译缓存未命中前需要先计算 `FileCacheKey`。`MacroDefinition.cacheKey()` 可以读取 `ctx.meta` 并调用 `ctx.uniqueIdentifier()`。此前 `cacheKey()` 使用与实际展开相同的全局 `MetadataStore` 与 `UniqueIdGenerator`，因此缓存键计算可能写入共享元数据，也可能消耗唯一标识符计数器；在多文件并发时，这些副作用的顺序与是否命中缓存有关，导致缓存键与最终输出不稳定。同时，`UniqueIdGenerator` 原先按文件创建，计数器未按编译单元全局单调，不符合 Hygiene 文档的“编译单元内单调”描述。
- **决策**：
  - `ctx.meta` 的全局语义保持不变，但 `cacheKey()` 计算使用当前元数据表的快照；缓存键计算期间的 `ctx.meta.set()` / `delete()` 不影响实际编译共享元数据；
  - `ctx.uniqueIdentifier()` 的计数器按编译单元全局单调：Core 为每次 `compile()` 创建一个 `UniqueIdGenerator`，所有文件与所有宏调用共享该计数器；
  - 缓存键计算使用独立的计数器副本，避免消耗或改变实际展开的计数器状态；
  - `ctx.meta` 在 `transform` 阶段的并发写入仍由宏作者按 `owner/key` 约定自行协调；Core 不在核心层加锁。
- **后果**：缓存键计算成为无共享副作用的只读过程，多文件并发与缓存命中/未命中下的输出更稳定；唯一标识符生成符合 Hygiene 文档。详见 [../02-compiler/concurrency.md](../02-compiler/concurrency.md)、[../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md) §3。

## 3. 评审修正记录

| 批次 | 修正 | 对应章节 |
| --- | --- | --- |
| 发布前评审 | 修正表格、冻结 §17.2 开放项、补全接口与算法、新增测试策略 | 全文档 |
| 扩展性评审 | 开放类型、Kind 注册表、CompilerPlugin、`ctx.invoke`、三阶段/状态/产物 | extensibility.md；ADR-010/011 |
| 权限模型评审 | 移除权限模块，改为默认信任 + 输入审计缓存标记（输入审计经 ADR-015 移除） | runtime-security.md；ADR-012 |
| 作用域评审 | 仅 JavaScript；删除全部类型服务与 TS 语法支持 | vision.md、architecture.md、api-types.md；ADR-013 |
| 一致性评审（冻结前） | 统一共享状态只在 `collect` 可写并拆分错误码；`declaration` 宏改用合法 JS 语法；循环检测改用宏 id 链；移除插件沙箱保留故障域隔离；补齐配置字段/AST 节点/NodeHandler/EnvAPI；失败文件不输出；清理 TS 遗留与示例 | 全部子文档 |
| 异步与远端评审 | 宏生命周期/插件钩子/`ctx.invoke` 异步优先，签名写 `Promise<T>` 且允许普通值；新增 `ctx.remote.fetch`、远端依赖声明与响应缓存（超时/并发限制与验签经 ADR-015 移除，远端 API 与缓存经 ADR-016 移除） | 全部相关子文档；ADR-014 |
| 进程内执行评审 | 移除 VM/Worker 与全部资源限制、输入审计、审查与强制签名；删除 `JS0101`/`JS0702`/`JS0703`/`JS0801` 及 `runtime.*`、`BudgetCounter`、`RuntimeLimits` 等配置/类型；保留循环检测、Validation、状态规则与异常捕获 | 全部子文档；ADR-015 |
| 宿主 API 评审 | 移除 `ctx.remote`、`RemoteAPI`/`RemoteResponse`/`RemoteFetchOptions`、`dependencies.remote`、远端响应缓存与 `JS0105`；宏直接使用宿主 Node API | ast-quote-context.md、api-types.md、caching.md、cache-serialization.md、runtime-security.md、diagnostics.md；ADR-016 |
| 能力与便利 API 评审 | 移除 `ctx.env`/`EnvAPI`、`ctx.capabilities`/`ParserCapabilities`、`MacroCapability`/`MacroDefinition.capabilities` 与包清单 `capabilities`；宏直接使用 `process.env` 等宿主 API | ast-quote-context.md、define-macro.md、api-types.md、extensibility.md、package-spec.md、glossary.md；ADR-017 |
| 元数据评审 | `MacroContext` / `ProgramContext` / `CompileEnv` 增加 `meta: MacroMetadataAPI`（`ctx.meta` / `env.meta`），单次编译跨宏/跨阶段共享，任意阶段可读写，不持久化 | ast-quote-context.md、api-types.md、extensibility.md、faq.md、glossary.md；ADR-018 |
| 一致性与状态/元数据边界评审 | 清理能力标签与求值步骤限制残留；统一诊断堆栈说法；修复 Validation 表格与部分编译边界；命名区分 `state`（宏内部本地键）与 `meta`（全局 `owner/key`）；规定元数据缓存命中语义与 `span`/`comments` 缓存责任；依赖图拆分 `reads`/`imports`；明确 `phase` 钩子、内层失败、并发诊断排序、`ctx.invoke` 与 `JS0104` 触发条件 | DESIGN.md、extensibility.md、ast-quote-context.md、api-types.md、diagnostics.md、pipeline.md、partial-compilation.md、concurrency.md、define-macro.md、caching.md、cache-serialization.md、dependency-graph.md、faq.md、glossary.md；ADR-019 |
| 异步性能评审 | 保持异步优先与 `Promise<T>` 签名；Core 在调用点判断 thenable，普通返回值走同步快速路径；拒绝 callback 主接口；错误处理、顺序与诊断不变 | DESIGN.md、ast-quote-context.md、define-macro.md、built-in-macros.md、pipeline.md、concurrency.md、extensibility.md、api-types.md、faq.md、glossary.md；ADR-020 |
| 缓存评审 | V1 只保留文件编译缓存；推迟宏展开缓存；移除宏模块缓存层、压缩、LRU、预热、统计与缓存调试命令；缓存键精简为 `FileCacheKey`，缓存值改为纯 JSON `FileCacheEntry`；`cache: false` 作用于整个文件；移除 `KindHandler.inputKey()` | caching.md、cache-serialization.md、dependency-graph.md、config.md、integrations.md、multi-entry.md、partial-compilation.md、plugin-isolation.md、runtime-security.md、package-spec.md、define-macro.md、ast-quote-context.md、api-types.md、extensibility.md、concurrency.md、glossary.md、faq.md、diagnostics.md、DESIGN.md；ADR-021 |
| 缓存键循环评审 | 文件缓存键只统计展开前的静态调用；非静态缓存敏感调用（生成调用或 `ctx.invoke` 目标）使文件不写入缓存；`ctx.invoke` 目标依赖不进入调用方缓存键；`registryHash` 纳入宏定义缓存相关元数据 | caching.md、cache-serialization.md、define-macro.md、ast-quote-context.md、extensibility.md、multi-entry.md、glossary.md、faq.md、DESIGN.md；ADR-022 |

## 4. 变更规则

1. 新增/修改架构决策须新增 ADR、更新本索引，并提升次版本号。
2. 破坏性契约变更（宏 API、配置 schema、错误码语义）提升主版本号，并在 ADR 中说明迁移路径。
3. 纯文档澄清不改变版本号，但须更新对应章节。
4. 错误码一旦发布不得复用或改变语义；废弃错误码仅能标记为 deprecated。
