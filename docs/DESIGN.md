# JSMacro 技术设计白皮书

> **状态：Final（规范冻结） · 版本：1.0.0 · 基线：独立 Compiler Core（仅 JavaScript）+ Macro Import**
>
> 本文件是 JSMacro 设计的**总览与导航**。完整规范按主题拆分到本目录下的子目录中；所有子规范共享 1.0.0 版本基线。
> JSMacro 的作用域**只有 JavaScript**：TypeScript 必须先由外部工具转译为 JS，再交给 JSMacro 处理。

---

## 项目定位

### JSMacro 是什么

JSMacro 是面向 **JavaScript** 的**编译期元编程基础设施**。它让开发者能够在构建阶段执行用户自定义的宏逻辑，转换 AST，最终输出**标准 JavaScript**——目标环境不需要安装任何 JSMacro Runtime。

### 它不是什么

- 不是新的 JavaScript 方言，也不引入 `foo!(...)` 等新语法；
- 不是 Babel 插件或 SWC 插件，开发者无需编写传统编译器插件；
- 不是 TypeScript 类型检查器，也不提供类型信息或 `.d.ts` 生成；
- 不是压缩器或打包器，不与 Terser、esbuild 等工具竞争。

### 主要用来做什么

JSMacro 适用于在构建期进行**代码生成、语言扩展与静态代码转换**，典型场景包括：

| 用途场景 | 示例宏 | 编译期价值 |
| --- | --- | --- |
| 静态代码生成 | `json()`、`match()`、`devOnly()` | 编译期生成静态 JSON 数据、模式匹配转标准分支、按环境裁剪代码 |
| 模板与 DSL | `html`、`css`、`sql`（Tagged Template） | 编译模板并静态检查、SQL 参数化查询与插值边界校验 |
| 工程元数据 | `routes()`、`glob()`、`registry()` | 按文件结构生成静态路由表、模块映射与注册表 |
| 语言扩展 | 自定义宏 | 用户自定义 AST 转换，扩展 JavaScript 表达能力，无需修改 JS 引擎 |

### 核心判断

JSMacro 的价值不是重复实现压缩器或与 Babel 插件竞争，而是提供**用户可定义、可组合、可发布**的编译期代码生成与语言扩展能力。路线为先验证静态代码生成，再扩展模板 DSL，最后发展工程元数据驱动生成。

本版本冻结的设计基线：

- **仅 JavaScript**：Core 只解析和生成 JS（可选 JSX）；不识别任何 TypeScript 语法。
- **Transpile-first**：TS 用户先用 `tsc` / `esbuild` / `swc` 把 `.ts` / `.tsx` 转译为 JS，再交给 JSMacro；宏调用必须在转译后仍然存在。
- **统一导入体验**：所有宏从 `jsmacro` 虚拟导出空间导入，由配置与宏包元信息注册。
- **宏用 JS 编写**：统一经 `defineMacro()` 注册，只在编译期加载执行；宏生命周期方法异步优先，签名写 `Promise<T>`，Core 对 thenable 才 `await`，同步返回值走同步快速路径（ADR-020）。
- **使用宿主 API**：宏在宿主 Node 进程中运行，直接使用宿主网络/文件/子进程等 API；不提供专用网络请求 API 或远端响应缓存。远端宏代码按普通 npm 包信任，不强制签名或验签。
- **不提供类型信息**：没有 TypeProvider、没有 `.d.ts` 生成；宏只基于 AST 结构与外部元数据工作。
- **默认信任与无限制**：宏与插件在当前 Node 进程内以完整权限直接运行，无 VM/Worker、无能力门禁、无资源限制、无审计与审查；行为与可靠性由宏作者负责，可复现性由宏作者声明或 CI 辅助守护。

---

## 核心决策快照

| 主题 | 冻结决策 |
| --- | --- |
| 语言作用域 | **仅 JavaScript**（可选 JSX）；不处理 TypeScript |
| TypeScript 路径 | 先由外部工具 transpile 为 JS，再进入 JSMacro；顺序不可颠倒 |
| 源代码语法 | 合法 JS 语法；不引入 `foo!(...)` 等新语法 |
| 导入体验 | 统一从 `jsmacro` 导入；编译器通过配置与宏包元信息建立虚拟扩展导出 |
| 宏识别 | 依据模块解析、导入绑定与宏注册表识别，**不按函数名猜测** |
| 宏定义 | 宏作者用 JS 编写；统一经 `defineMacro()` 注册 |
| 调用形态 | 统一注册/展开接口，支持 `call`、`tagged`、`declaration` |
| AST | 宏通过稳定的 JS AST 抽象与 Factory 操作节点，不以文本替换为主 |
| 类型 | **无类型服务**：Core 不读取、不生成、不承诺任何类型信息 |
| 编译器 | 独立 Compiler Core，零 TypeScript 依赖 |
| 信任模型 | 宏与插件 = 受信任的构建期代码；无权限配置、无能力门禁、无审查、不强制签名 |
| 执行 | 当前 Node 进程内直接加载执行（无 VM/Worker、无资源限制）；异步宏与宿主 API；宏代码不进入产物 |
| 输出 | 标准 JS + Source Map；宏调用与宏导入被正确消除 |
| 扩展性 | 开放类型 + Kind 注册表 + NodeHandler + CompilerPlugin |
| 缓存 | V1 唯一文件编译缓存；缓存键与读取前 `cache: false` 判定只覆盖展开前发现的静态调用，非静态缓存敏感调用使文件不写入缓存（ADR-022） |

关键取舍：早期方案曾考虑让 JSMacro 直接处理 TS 节点并通过 TypeProvider 读取类型。最终选择 JS-only，代价是放弃类型驱动宏与泛型实参能力，换来更小的核心、零 TS 依赖与更简单的工具链集成。另一个取舍是统一宏系统而非强制单一表面语法——表达式适合 `call`，HTML/CSS/SQL 等 DSL 适合 `tagged`，二者共享注册、执行、诊断与输出流程。

---

## 架构一览

```mermaid
flowchart TD
    TS[TypeScript 源码 - 可选] --> TX[外部 transpiler: tsc / esbuild / swc]
    TX --> S[JavaScript 源码]
    S --> P[Parser Adapter]
    P --> AST[Unified JS AST]
    AST --> R[Module Resolver]
    C[Config + 宏包元信息] --> REG[Macro Registry]
    R --> REG
    REG --> D[Macro Discovery]
    D --> RT[Macro Runtime]
    RT --> E[AST Expansion]
    E --> V[AST Validation]
    V --> O[Optimize / Transform]
    O --> G[Code Generator]
    G --> OUT[标准 JS + Source Map]
    OUT --> DC[下游打包器]
```

模块职责详见 [00-overview/architecture.md](./00-overview/architecture.md)。

---

## 文档导航

### 00 · 总览

| 文档 | 内容 |
| --- | --- |
| [00-overview/vision.md](./00-overview/vision.md) | 项目定位、要解决的问题、非目标、设计原则 |
| [00-overview/architecture.md](./00-overview/architecture.md) | 模块职责、数据流、Parser 策略、JS-only 边界 |
| [00-overview/extensibility.md](./00-overview/extensibility.md) | 开放扩展协议：开放类型、注册表、插件钩子、宏组合、阶段/状态/产物 |

### 01 · 语言与宏 API

| 文档 | 内容 |
| --- | --- |
| [01-language/macro-import.md](./01-language/macro-import.md) | 虚拟导出空间、模块解析、宏身份与冲突、导入消除 |
| [01-language/define-macro.md](./01-language/define-macro.md) | `defineMacro()`、`MacroDefinition`、宏文件约定 |
| [01-language/call-tagged-declaration.md](./01-language/call-tagged-declaration.md) | 三类宏的语义、输入/输出契约 |
| [01-language/ast-quote-context.md](./01-language/ast-quote-context.md) | 统一 AST、Factory、Quote 插值规则、MacroContext |
| [01-language/end-to-end-example.md](./01-language/end-to-end-example.md) | 从写宏到展开输出的完整走通示例 |
| [01-language/built-in-macros.md](./01-language/built-in-macros.md) | 官方内置宏详细设计：json/match/devOnly/html/css/sql/routes/glob/registry |

### 02 · 编译器内核

| 文档 | 内容 |
| --- | --- |
| [02-compiler/pipeline.md](./02-compiler/pipeline.md) | 编译阶段、确定性展开算法（含伪代码）、循环检测与失败恢复 |
| [02-compiler/hygiene-semantics.md](./02-compiler/hygiene-semantics.md) | 语义保持、防止重复求值、Hygiene 规则 |
| [02-compiler/codegen-sourcemap.md](./02-compiler/codegen-sourcemap.md) | 代码生成规范、Source Map 映射策略 |
| [02-compiler/runtime-security.md](./02-compiler/runtime-security.md) | 信任模型、进程内无限制执行、可选缓存依赖声明、可复现构建 |
| [02-compiler/dependency-graph.md](./02-compiler/dependency-graph.md) | 构建依赖图与增量传播机制 |
| [02-compiler/plugin-isolation.md](./02-compiler/plugin-isolation.md) | 插件执行与故障域模型（同进程、无隔离、无限制） |
| [02-compiler/concurrency.md](./02-compiler/concurrency.md) | 宏状态与并发编译模型 |
| [02-compiler/partial-compilation.md](./02-compiler/partial-compilation.md) | 部分编译与容错边界 |

### 03 · 工程与工具

| 文档 | 内容 |
| --- | --- |
| [03-tooling/config.md](./03-tooling/config.md) | `jsmacro.config.js` 完整 schema、`defineConfig` |
| [03-tooling/integrations.md](./03-tooling/integrations.md) | Vite / Rollup / Webpack Adapter、CLI、transpile-first 顺序 |
| [03-tooling/multi-entry.md](./03-tooling/multi-entry.md) | 多入口构建与代码分割 |
| [03-tooling/caching.md](./03-tooling/caching.md) | 文件编译缓存、缓存键规范、增量编译 |
| [03-tooling/cache-serialization.md](./03-tooling/cache-serialization.md) | 文件编译缓存序列化契约与损坏恢复 |
| [03-tooling/package-spec.md](./03-tooling/package-spec.md) | 宏包清单、monorepo 布局、运行时依赖边界 |
| [03-tooling/package-dependency.md](./03-tooling/package-dependency.md) | 宏包版本解析与钻石依赖 |

### 04 · 质量与交付

| 文档 | 内容 |
| --- | --- |
| [04-quality/diagnostics.md](./04-quality/diagnostics.md) | 诊断格式、错误码体系、调试开关、测试策略 |
| [04-quality/roadmap.md](./04-quality/roadmap.md) | MVP、版本路线图、验收标准、风险登记册 |
| [04-quality/faq.md](./04-quality/faq.md) | 常见问题（FAQ）与快速排查 |
| [04-quality/debugger-protocol.md](./04-quality/debugger-protocol.md) | 调试器架构与断点支持 |

### 05 · 参考

| 文档 | 内容 |
| --- | --- |
| [05-reference/glossary.md](./05-reference/glossary.md) | 核心术语表 |
| [05-reference/api-types.md](./05-reference/api-types.md) | 公共类型唯一真值来源 |
| [05-reference/decisions.md](./05-reference/decisions.md) | 决策记录（ADR）与 RFC 冻结清单 |

---

## 规范版本与产品阶段

规范版本 **1.0.0** 描述完整目标形态；产品按 V0.1 → V1.0 分阶段交付：

| 产品阶段 | 本规范中该阶段交付的范围 |
| --- | --- |
| V0.1 核心闭环 | [vision.md](./00-overview/vision.md)、[architecture.md](./00-overview/architecture.md)（Core 部分）、[macro-import.md](./01-language/macro-import.md)、[define-macro.md](./01-language/define-macro.md)（`call`）、[call-tagged-declaration.md](./01-language/call-tagged-declaration.md)（`call`）、[ast-quote-context.md](./01-language/ast-quote-context.md)、[built-in-macros.md](./01-language/built-in-macros.md)（json/match/devOnly/prodOnly）、[pipeline.md](./02-compiler/pipeline.md)、[hygiene-semantics.md](./02-compiler/hygiene-semantics.md)、[codegen-sourcemap.md](./02-compiler/codegen-sourcemap.md)、[runtime-security.md](./02-compiler/runtime-security.md)、[dependency-graph.md](./02-compiler/dependency-graph.md)（依赖图与失效传播）、[plugin-isolation.md](./02-compiler/plugin-isolation.md)（插件执行与故障域）、[config.md](./03-tooling/config.md)（核心子集）、[diagnostics.md](./04-quality/diagnostics.md)、[roadmap.md](./04-quality/roadmap.md) |
| V0.2 模板与 DSL | [call-tagged-declaration.md](./01-language/call-tagged-declaration.md) 的 `tagged` 部分 + [built-in-macros.md](./01-language/built-in-macros.md)（html/css/sql）+ [roadmap.md](./04-quality/roadmap.md) 的 html/css/sql 内置宏 |
| V1.0 生态化 | [package-spec.md](./03-tooling/package-spec.md)、[integrations.md](./03-tooling/integrations.md)、[caching.md](./03-tooling/caching.md)、[cache-serialization.md](./03-tooling/cache-serialization.md)（文件编译缓存序列化）、[multi-entry.md](./03-tooling/multi-entry.md)（多入口构建）、[package-dependency.md](./03-tooling/package-dependency.md)（宏包版本解析）、[concurrency.md](./02-compiler/concurrency.md)（并发模型）、[partial-compilation.md](./02-compiler/partial-compilation.md)（部分编译）、[debugger-protocol.md](./04-quality/debugger-protocol.md)（调试器协议）、[decisions.md](./05-reference/decisions.md) 全部冻结项、`declaration` 宏，以及 [extensibility.md](./00-overview/extensibility.md) 的 V1.0 部分；[built-in-macros.md](./01-language/built-in-macros.md)（routes/glob/registry） |

跨阶段参考文档：[api-types.md](./05-reference/api-types.md)、[glossary.md](./05-reference/glossary.md)、[end-to-end-example.md](./01-language/end-to-end-example.md)。

---

## 版本

| 版本 | 状态 | 说明 |
| --- | --- | --- |
| 1.0.0 | Final | 拆分章节、冻结 RFC 开放项、补全接口与算法；后续评审依次移除权限模块（ADR-012）与 TypeScript 作用域（ADR-013）；冻结前一致性评审统一了共享状态模型、错误码、`declaration` 合法语法、插件信任模型、配置 schema 与失败恢复规则；异步与远端评审改为异步优先并新增 `ctx.remote.fetch`（ADR-014）；进程内执行评审移除 VM/Worker、资源限制、输入审计与强制签名（ADR-015）；宿主 API 评审移除 `ctx.remote`、远端响应缓存与 `JS0105`（ADR-016）；能力与便利 API 评审移除 `ctx.env`、`ctx.capabilities` 与能力标签（ADR-017）；元数据评审增加 `ctx.meta` 编译期共享元数据（ADR-018）；一致性与状态/元数据边界评审清理能力标签与求值步骤限制残留、拆分 `reads` 依赖边、明确 `state` 本地键与 `meta` 全局键命名及元数据缓存语义（ADR-019）；异步性能评审保持异步优先，Core 对同步返回值走同步快速路径（ADR-020）；缓存评审将 V1 缓存精简为文件编译缓存一层，推迟宏展开缓存并移除宏模块缓存与压缩/LRU/预热/统计等附加功能（ADR-021）；缓存键循环评审将文件缓存键限定为展开前发现的静态调用，非静态缓存敏感调用不写入文件缓存（ADR-022） |

自 1.0.0 起规范进入冻结状态。后续变更须以 ADR 形式记录并提升次版本号；破坏性变更提升主版本号。
