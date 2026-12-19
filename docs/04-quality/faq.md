# 27 · 常见问题（FAQ）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档汇总使用 JSMacro 时最常见的问题与解答。若问题未覆盖，可提交 Issue 或查阅 [../04-quality/diagnostics.md](../04-quality/diagnostics.md) 的错误码表。

---

## 1. 宏不被识别

### Q：`import { myMacro } from "jsmacro"` 报错，说导出不存在

**原因**：宏未在 `jsmacro.config.js` 中注册，或注册时的导出名与导入名不一致。

**检查清单**：
1. `jsmacro.config.js` 的 `macros` 字段中是否包含该宏；
2. 导入名是否与注册名完全一致（大小写敏感）；
3. 宏是否从 `"jsmacro"` 导入，而非从宏包直接导入；
4. 宏包是否已正确安装（`node_modules` 中是否存在）。

### Q：宏被识别了，但展开后代码未变化

**原因**：宏的 `expand()` 返回了原始输入节点，或返回了等价节点。

**排查**：
1. 使用 `jsmacro --expand src/app.js` 查看展开后的中间代码；
2. 检查宏的 `expand()` 返回值是否为预期的 AST 节点；
3. 检查 `ctx.diagnostics.error()` 是否被调用（会终止展开并保留原节点）。

---

## 2. Source Map 问题

### Q：生成的 Source Map 指向错误位置，或所有代码都指向文件第一行

**原因**：宏生成节点的 `origin` 字段未正确设置，或所有节点都映射到了同一个位置。

**排查**：
1. 检查宏返回的 AST 节点是否携带正确的 `span` 和 `origin`；
2. 使用 `ctx.ast.uniqueIdentifier()` 生成的临时变量会自动映射到宏调用位置；
3. 检查是否使用了 `ctx.ast.clone()`（会保留 `span`，但将 `origin` 标记为 `synthetic` 并归属当前宏）；
4. 使用 `jsmacro --expand` 查看中间代码，确认节点结构是否正确。

### Q：TypeScript 项目的 Source Map 无法定位到原始 `.ts` 文件

**原因**：JSMacro 只处理 JS，Source Map 需要由工具链链式合成（TS→JS 的 map + JSMacro 的 JS→JS map）。

**解决**：
1. 确保 transpile 工具（tsc/esbuild/swc）生成了 Source Map；
2. 确保 JSMacro 的 `sourcemap` 配置为 `true`；
3. 检查打包器是否支持 Source Map 链式合成。

---

## 3. 缓存问题

### Q：修改了宏的依赖文件后，缓存未失效

**原因**：依赖文件未在 `dependencies.files` 中声明，或依赖文件的 hash 未变化。

**排查**：
1. 检查宏读取的文件是否在 `dependencies.files` 中声明（共享状态则可在 `stateDependencies` 声明）；
2. 检查依赖文件的内容是否真正发生了变化（hash 变化）；
3. 使用 `jsmacro --no-cache` 临时禁用缓存验证；
4. 使用 `jsmacro --trace-macros` 查看缓存命中情况。

> JSMacro 不审计文件读取；未声明依赖或直接使用 Node `fs` 时，结果正确性由宏作者负责（可设 `cache: false`）。

### Q：宏读取了环境变量，但构建结果在不同环境中不一致

**原因**：环境变量未在 `dependencies.env` 中声明，未参与缓存键。

**解决**：
1. 宏直接通过宿主 `process.env` 读取环境变量，并在 `dependencies.env` 中声明需要的变量名；
2. 环境变量的值会参与缓存键，不同值会导致缓存失效并重新编译；
3. 若依赖未声明的环境变量，请设置 `cache: false` 或自行保证可复现。

### Q：如何禁用某个宏的缓存？

**解决**：
1. 在 `MacroDefinition` 中设置 `cache: false`：若该调用是展开前发现的静态调用，包含它的文件不读取也不写入文件编译缓存；非静态调用规则见下方说明；
2. 或使用 `jsmacro --no-cache` 禁用全局文件编译缓存。

> V1 只有文件编译缓存这一层，没有单宏展开缓存（见 [../03-tooling/caching.md](../03-tooling/caching.md)、ADR-021）。
>
> 宏在展开中生成宏调用或使用 `ctx.invoke()` 时，只有展开前发现的静态调用参与文件缓存键与 `cache: false` 判定；若生成或被调用的宏是缓存敏感调用（`cache: false`、声明 `dependencies` / `stateDependencies` 或实现 `cacheKey()`），该文件不写入文件缓存（ADR-022，见 caching.md §2.1）。

---

## 4. 类型相关

### Q：JSMacro 能否读取 TypeScript 的类型信息？

**答**：不能。JSMacro 的作用域只有 JavaScript，TS 必须先 transpile 为 JS，类型信息在 transpile 阶段被擦除。宏无法读取表达式类型、泛型实参或生成 `.d.ts`。

**替代方案**：在 transpile 之前，使用 TypeScript Transformer / tsc 插件 / esbuild 插件进行类型驱动的代码生成；JSMacro 在 transpile 之后处理生成的 JS。

### Q：如何为宏提供 IDE 类型提示？

**答**：手写 `.d.ts` 声明文件，仅供 IDE 使用，不参与 JSMacro 编译：

```ts
// jsmacro-macros.d.ts
declare module "jsmacro" {
  export function match<T, R>(subject: T, patterns: Record<string, () => R>): R;
}
```

---

## 5. 性能问题

### Q：宏执行太慢，导致构建时间增加

**排查**：
1. 使用 `jsmacro --trace-macros` 查看每个宏的执行耗时；
2. 检查是否有宏在循环中被多次调用；
3. 检查是否有宏读取了大文件或进行了网络请求；
4. 确认未设置 `cache: false`，并正确声明 `dependencies` / `stateDependencies`；
5. 检查宏是否有不必要的阻塞式 I/O 或重复请求。

### Q：生成的代码体积过大

**原因**：宏生成了过多的 AST 节点，或未删除未使用的代码。

**排查**：
1. 检查宏的输出是否包含不必要的节点；
2. 使用打包器（如 esbuild/rollup/webpack）进行 tree-shaking。

---

## 6. 安全问题

### Q：宏可以访问网络或文件系统吗？

**答**：可以。宏以构建进程权限运行，等同于 `devDependency`。JSMacro 不设能力门禁，不拦截文件读取、网络请求或子进程。

**建议**：只安装你信任的宏包。JSMacro 不要求签名、不验签、不审查；供应链安全由锁文件与可信 registry 承担。需要可复现构建时，在 `dependencies` / `stateDependencies` 中声明依赖，或为不确定宏设置 `cache: false`；也可用 CI 双构建 diff 辅助检查。远端宏代码按普通 npm 包获取与信任，不强制验签。

### Q：如何防止恶意宏破坏构建？

**建议**：
1. 锁定宏包版本（`package-lock` / `pnpm-lock`）；
2. 在安装前自行评估并查看宏包源代码；
3. 在 CI 中执行双构建 diff，检查产物是否一致；
4. 使用 `jsmacro --explain-macros` 查看注册的宏列表。

---

## 7. 扩展问题

### Q：宏可以异步执行或发送网络请求吗？

**答**：可以。宏在宿主 Node 进程中运行，直接使用宿主提供的 API（如 `fetch` / `http` / `https`）。宏生命周期方法按异步优先设计，推荐写 `async expand(ctx, input)`；签名写 `Promise<T>`，直接返回普通值也合法，Core 对 thenable 才 `await`，普通值走同步快速路径（ADR-020），避免为每次宏调用条件等待一次 Promise。JSMacro 不提供专用网络 API 或远端响应缓存；若结果依赖网络响应，请设置 `cache: false`，或自行缓存并将结果纳入 `cacheKey`。网络错误由宏自行处理，未捕获时按宏异常报 `JS0102`。

### Q：如何自定义宏调用形态（如 `statement` 宏）？

**答**：实现 `KindHandler` 并通过 `CompilerPlugin.kinds` 注册。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §3。

### Q：如何在宏之间共享数据？

**答**：先分清两种数据。`ctx.state` 是**当前宏自己的状态**：键是宏本地名（如 `routes`），自动以宏 id 命名空间化，值必须可序列化，仅 `collect` 阶段可写，适合要参与 `stateHash` 缓存键的跨阶段状态。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6.2。

### Q：如何在宏之间或后续阶段传递临时元数据？

**答**：使用 `ctx.meta`（`MacroMetadataAPI`），它是**全局共享元数据表**，所有阶段都可读写；`ProgramContext.meta` 与 `CompileEnv.meta` 指向同一数据源。键约定用 `owner/key` 前缀（如 `my-macro/routes`），与 `ctx.state` 的本地键区分。命中文件编译缓存时该文件的宏不执行，其中的 `ctx.meta.set()` 也不会发生；需要缓存命中后仍可读到的元数据应在 `collect` 阶段的 `onProgramStart` 写入；若宏输出依赖这些元数据，应设置 `cache: false` 或通过 `cacheKey` 纳入缓存键。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6.3。

### Q：如何生成附属文件（如 `routes.js`）？

**答**：在 `expand()` 或 `onProgramEnd()` 的返回对象中给出 `artifacts`（`MacroArtifact[]`），由 Core 在 `emit` 阶段统一提交。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6.4。

---

## 8. 错误码速查

| 码 | 常见原因 | 快速修复 |
| --- | --- | --- |
| `JS0010` | 宏导出名冲突 | 检查 `macros` 配置，避免重复注册 |
| `JS0011` | 项目/第三方宏覆盖内置宏 | 确认覆盖意图；否则重命名导出 |
| `JS0012` | 未解析的宏导入名；或将 `jsmacro` 导出用作运行时值 | 检查导入是否从 `"jsmacro"`、宏是否已注册；配置 API 只在配置/宏文件中使用 |
| `JS0013` | 不支持的导入/导出/require 形式 | 改用静态 `import ... from "jsmacro"` 或 `.cjs` 静态解构 `require` |
| `JS0014` | 未注册的宏 kind | 注册对应的 `KindHandler` |
| `JS0015` | kind / 插件名 / 节点类型重复注册 | 检查 `plugins` 与宏包清单 |
| `JS0016` | 宏 options 校验失败 | 检查 `OptionsSchema.parse()` 的输入值 |
| `JS0100` | 循环宏展开 | 检查宏是否生成指向自身或祖先宏的调用 |
| `JS0102` | 宏执行异常或 Promise rejection | 检查宏实现与 async 异常处理 |
| `JS0103` | 共享状态访问违规（非 `collect` 阶段写入或删除） | 将 `set`/`delete` 移到 `collect` 阶段的 `onProgramStart` |
| `JS0104` | 已声明的共享状态键缺失 | 检查 `stateDependencies` 与 `collect` 阶段写入 |
| `JS0110` | 共享状态依赖形成环 | 拆分宏的状态读写关系 |
| `JS0206` | 文件读写或产物提交失败 | 检查输出路径权限与磁盘空间 |
| `JS0300` | `call`/`tagged` 输出不是合法表达式 | 检查宏返回的 AST 节点类型 |
| `JS0301` | `declaration` 输出不是合法语句或调用位置非法 | 返回 `Statement[]`，并只在变量声明初始化位置调用 |
| `JS0302` | 节点类型非法/未注册，或自定义 kind 输出非法 | 注册 `NodeHandler` 或修正输出结构 |
| `JS0500` | 疑似重复求值副作用 | 使用 `ctx.uniqueIdentifier()` 在表达式内（如 IIFE）绑定临时变量 |
| `JS0601` | 输出残留宏调用/宏导入 | 修复失败宏；失败文件不会产出 |
| `JS0701` | 缓存损坏 | 自动重新编译；持续出现时清理缓存 |
| `JS0800` | 宏包版本不兼容 | 检查 `compat` 字段与 Core 版本 |
| `JS0802` | 钻石依赖冲突 | 统一宏包版本或配置 `packageDependencyStrategy` |
| `JS0803` | 宏包循环依赖 | 消除宏包依赖环 |
| `JS0900` | 插件加载/钩子失败或试图绕过核心检查 | 检查 `CompilerPlugin` 的实现和注册 |

官方内置宏的输入/模板诊断使用 `JSM/###`（如 `JSM/001` 参数非法、`JSM/002` 解析错误、`JSM/003` 重复模式键、`JSM/004` SQL 插值边界违规）。
