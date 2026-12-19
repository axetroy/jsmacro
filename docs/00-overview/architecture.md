# 02 · 总体架构（Architecture）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 模块职责

| 模块 | 职责 |
| --- | --- |
| Parser Adapter | 解析 JavaScript（可选 JSX），输出统一 AST；首版复用成熟 ESTree 生态解析器 |
| Unified AST | 为宏提供稳定的 JS 节点模型、源位置、注释、语法上下文 |
| Module Resolver | 解析 import、包入口、别名、宏包元信息与配置 |
| Macro Registry | 合并官方内置/项目/第三方宏，检测冲突并提供宏身份 |
| Macro Discovery | 根据符号身份与调用节点 kind 识别宏调用 |
| Macro Expander | 绑定输入、执行宏、替换 AST、递归处理新宏调用 |
| Macro Runtime | 在当前 Node 进程内直接加载并执行宏代码（无 VM/Worker、无资源限制），提供执行上下文与可观测性 |
| Optimizer | 执行安全、可配置的 AST 优化；不替代成熟压缩器 |
| Code Generator | 输出标准 JS 与 Source Map |
| CompilerPlugin | 通过 hooks 扩展编译阶段，并注册 kind / evaluator |
| Phase Orchestrator | 强制 `collect` → `transform` → `emit` 阶段边界 |
| Shared State Store | 编译期、可序列化的跨宏/跨阶段状态 |
| Artifact Store | 虚拟产物区，由 Core 在 `emit` 阶段统一提交 |
| Adapters / CLI | 接入 Vite、Rollup、Webpack 并提供命令行 |
| Node Registry | 管理内置节点与插件通过 `CompilerPlugin.nodes` 注册的自定义节点打印/校验器 |

> 不存在 TypeProvider、TypeInfo 或任何类型服务模块。

## 2. 数据流

```mermaid
flowchart TD
    TX[TS/TSX 源码 - 可选] --> T[外部 transpiler]
    T --> S[JavaScript 源码]
    S --> P[Parser Adapter]
    P --> A[Unified JS AST]
    C[Config + 宏包元信息] --> MR[Module Resolver]
    A --> MR
    MR --> REG[Macro Registry]
    REG --> DISC[Macro Discovery]
    DISC --> RT[Macro Runtime]
    RT --> EXP[AST Expansion]
    EXP --> VAL[AST Validation]
    VAL --> OPT[Optimize / Transform]
    OPT --> CG[Code Generator]
    CG --> OUT[标准 JS + Source Map]
    OUT --> DOWN[下游打包器]
```

## 3. Parser 策略（已冻结）

**目标**：完整覆盖项目实际使用的 JavaScript 语法，不处理 TypeScript。

**冻结决策（ADR-004，见 [../05-reference/decisions.md](../05-reference/decisions.md)）**：

- 核心定义 `ParserAdapter` 契约与统一 AST；统一 AST 使用与 ESTree 对齐的稳定节点名与字段，但**任何 Parser 的内部对象/扩展字段都不得直接暴露为宏 API**；
- 默认适配器基于 ESTree 生态解析器，启用 JSX 插件；输出经 Adapter 转换为 JSMacro Node；
- 具体 Parser 可替换；项目可通过配置指定 Adapter 实现。

### 3.1 语法支持矩阵（V1.0 基线）

| 语法 | 支持状态 | 说明 |
| --- | --- | --- |
| ES2020 表达式与语句 | 必须 | 基线 |
| ES2022（class fields、top-level await 等） | 必须 | 随默认 Parser 版本 |
| JSX / TSX 转译后的 JSX | 必须 | 由 JSX 插件解析；TSX 需先 transpile |
| `import` / `export` / 动态 `import()` | 必须 | 模块解析所需 |
| 装饰器 | 不支持 | 属于 TS / 实验语法，须在 transpile 阶段处理 |
| TypeScript 类型注解 / interface / `as` / `satisfies` / 泛型 | 不支持 | TS 须先 transpile；类型信息会被擦除 |
| 实验性语法（pipeline 等） | 默认不支持 | 需显式指定 Parser 插件并标记为不稳定 |
| `.mjs` / `.cjs` | 必须 | 按模块语义解析 |

宏不查询 Parser 能力标志，直接使用宿主 Node API 与统一 AST；Parser 支持矩阵由 Adapter 实现决定。

## 4. 架构取舍

### 4.1 JS-only 边界

早期方案让 Core 同时识别 TS 语法并提供类型服务。评估后放弃：

- TS 节点种类、`type` 上下文与泛型实参会显著增大 AST 与 Validation 复杂度；
- `schema<T>()` 这类显式泛型实参的宏，在 transpile-first 路径下会被擦除，无法可靠支持；
- 类型驱动宏的价值可以通过工程元数据/静态结构生成部分替代，且可留给外部工具。

最终方案：Core 只处理 JS，零 TS 依赖；TS 用户先 transpile。这使核心、Parser、配置与诊断都显著简化。

### 4.2 统一宏系统 vs 单一表面语法

全部强制函数调用会丢失 Tagged Template 的静态片段与插值边界。最终方案：统一发生在**注册、执行、诊断、代码生成**四层，表面语法保留 `call` 与 `tagged` 各自最合适的形式。

### 4.3 优化器边界

Core 只提供**安全、可证明语义等价**的 AST 优化（常量折叠、死代码裁剪等有限集合）。`minify()`、深度内联、循环展开不属于 Core 职责。

## 5. 下游协作边界

JSMacro **不做类型检查与打包**：

- TS 项目在 transpile 阶段由 `tsc` 完成类型检查；JSMacro 处理的是类型已擦除的 JS；
- 输出 JS 由打包器继续处理；
- Source Map 由工具链链式合成：TS→JS 由 transpiler 生成，JSMacro 生成 JS→JS；
- Adapter 只把模块与编译请求交给 Core，编译语义不得散落在各构建插件中。

详见 [../03-tooling/integrations.md](../03-tooling/integrations.md)。
