# 29 · 核心术语表（Glossary）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> JSMacro 的作用域只有 JavaScript；本表不含任何类型系统术语。

| 术语 | 定义 |
| --- | --- |
| Macro Import | 通过合法 `import` 引入宏；编译器按符号身份与注册信息识别宏 |
| Virtual Export Space | 由核心包、项目配置与宏包共同构成的编译期虚拟导出集合 |
| Macro Registry | 宏唯一身份、导出名、kind、实现入口与元信息的注册表 |
| Macro Identity | 宏身份四元组：`package` + `name` + `version` + `id` |
| Unified JS AST | JSMacro 对底层 JS Parser AST 的稳定抽象，不含类型节点 |
| Parser Adapter | 将具体 JS/JSX Parser 输出转换为 Unified JS AST 的可替换适配层 |
| Transpile-first | TS 用户必须先用 `tsc`/`esbuild`/`swc` 将 TS 转为 JS，再交给 JSMacro |
| Input Convenience API | `ctx.source` / `ctx.state` 等便利读取入口；在 `dependencies` / `stateDependencies` 声明后进入缓存键，不做审计 |
| Async Macro | 宏生命周期方法与插件钩子按异步优先设计；签名写 `Promise<T>`；Core 对 thenable 才 `await`，同步返回值走同步快速路径（ADR-020），可直接返回普通值 |
| Quote | 通过模板与 AST 插值构造 AST 的 API |
| ASTFactory | 以函数调用方式动态构造 AST 节点的 API |
| MacroContext | 宏展开时可访问的 API 集合（AST、Quote、诊断、配置、状态等） |
| Macro Runtime | 在当前 Node 进程内直接加载并执行编译期宏逻辑的环境（无 VM/Worker、无资源限制） |
| Hygiene | 避免宏生成标识符意外捕获或冲突的机制 |
| Expansion Chain | 从根调用到当前宏的宏 id 递归展开链，用于循环检测与诊断 |
| SourceSpan | 源位置：sourceId、起止偏移、行列 |
| NodeOrigin | 节点来源标记：source / quote / synthetic，Source Map 策略基础 |
| Fallback | 宏作者可选提供的降级展开实现；Core 不强制要求，也不因缺少它产生警告或诊断 |
| Macro Phase | 宏执行阶段：`collect` / `transform` / `emit` |
| Static Call | 宏发现阶段（含插件 `onDiscover`）发现、展开前即可确定 `input` 的宏调用（含其 `input` 中的内层调用）；只有静态调用参与 `FileCacheKey` 与读取前 `cache: false` 判定（ADR-022） |
| Shared State | `ctx.state`：当前宏自己的状态；键为宏本地名，自动按宏 id 命名空间化；可序列化；仅 `collect` 阶段可写，`transform`/`emit` 只读 |
| Compile Metadata | `ctx.meta`：全局共享元数据；键约定使用 `owner/key` 前缀；跨宏/跨阶段可见，任意阶段可读写，不持久化；命中文件编译缓存时该文件的 `expand()` 不会执行，其中的写入不会发生 |
| MacroArtifact | 宏生成的附属文件；推荐经 Artifact Store 由 Core 统一提交并纳入文件编译缓存，直接写文件不被跟踪 |
| File Cache Key | 决定单文件编译结果可复用性的缓存键分量集合；`macroExtra`、`stateHash` 与读取前 `cache: false` 判定只统计展开前的静态调用（V1 唯一的缓存层，见 ADR-021、ADR-022） |
