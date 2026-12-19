# 21 · 缓存与增量编译（Caching）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> V1 只提供**文件编译缓存**这一层缓存（见 [../05-reference/decisions.md](../05-reference/decisions.md) ADR-021、ADR-022）。宏展开缓存、宏模块缓存推迟到后续版本，确认有真实性能需求后再评估。

## 1. 文件编译缓存（V1 唯一缓存层）

| 缓存层 | 缓存内容 | 键 |
| --- | --- | --- |
| 文件编译缓存 | 单文件展开、校验与代码生成的结果（JS、Source Map、该文件宏展开产生的 artifacts） | 文件缓存键（见 §2） |

**命中行为（冻结）**：

- 命中时跳过该文件的宏展开、校验与代码生成，直接复用缓存的 JS、Source Map 与 artifacts；
- 解析与宏发现仍会执行（例如 `collect` 阶段需要全程序 AST）；
- `collect` / `emit` 阶段的程序钩子（`onProgramStart` / `onProgramEnd`）每次构建都会执行，不受文件缓存影响；
- 静态调用（定义见 §2.1）包含 `cache: false` 的宏时不读取也不写入文件缓存；非静态调用的规则见 §2.1；
- 缓存损坏或格式版本不匹配时删除条目并重新编译，缓存损坏报 `JS0701` 警告。

> 不提供：宏展开缓存、宏模块缓存、压缩、容量上限与 LRU 淘汰、预热命令、统计命令或缓存调试命令。

## 2. 文件缓存键（冻结）

```ts
interface FileCacheKey {
  /** 项目内相对路径；宏可读取 currentFile.path，因此必须计入。 */
  filePath: string;
  /** 源文件内容 hash。 */
  sourceHash: string;
  /** mode、每宏 options、entryOverrides 等相关配置 hash。 */
  configHash: string;
  /** 宏实现内容与本地依赖闭包、宏定义的缓存相关元数据（`cache` / `dependencies` / `stateDependencies` / `cacheKey` 实现）、宏包版本、插件 name/version/实现、锁文件 hash。 */
  registryHash: string;
  /** 宏声明的外部输入。 */
  dependencies: {
    files: Record<string, string>;  // dependencies.files：path → content hash
    env: Record<string, string>;    // dependencies.env：变量名 → 值
  };
  /** 仅静态调用的 `stateDependencies` 声明的共享状态分量 hash。 */
  stateHash?: string;
  /** 仅静态调用的 `cacheKey()` 结果：callId → 字符串分量。 */
  macroExtra?: Record<string, string>;
  /** 缓存格式版本，当前为 1。 */
  version: number;
}
```

序列化必须稳定：键按字母顺序排列，字符串采用 UTF-8 编码，再对序列化结果取 hash。

**依赖闭包与声明规则（冻结）**：

- `registryHash` 中的本地依赖闭包按静态扫描确定：扫描宏模块的 `import` / `require` / `export ... from`，递归解析相对路径模块；通过包名导入的 `node_modules` 依赖由宏包版本与锁文件 hash 覆盖；动态 `import()` / 计算式 `require()` 不可静态分析，若影响结果由宏作者设置 `cache: false` 或自行保证可复现；
- 宏可通过 `MacroDefinition.cacheKey(ctx, input)` 追加该调用的 `macroExtra` 分量；该钩子必须确定且不做 I/O；签名写 `Promise<string>`，可直接返回字符串，Core 对 thenable 才 `await`（ADR-020）；
- 宏可通过 `dependencies.files` / `dependencies.env` 声明读取的文件与环境变量，通过 `stateDependencies` 声明共享状态键；声明后的值进入文件缓存键；未声明不拦截、不警告；
- 宏的 `cache: false` 对静态调用作用于包含其调用的整个文件（不读取也不写入文件缓存）；对非静态调用只禁止写入缓存（见 §2.1）；
- 插件注册或顺序变化使 `registryHash` 变化，全部文件编译缓存失效；
- `mode`、每宏 `options`、`entryOverrides` 变化使 `configHash` 变化，相关文件缓存失效；
- 网络请求不受 JSMacro 管理：若结果依赖网络响应，宏作者应设置 `cache: false`，或自行缓存并将结果纳入 `cacheKey`；
- 产物（artifacts）：该文件宏展开返回的 artifacts 随文件缓存条目一起保存；命中时复用并提交。直接写文件不被 Core 跟踪，不参与缓存。

### 2.1 静态调用、生成调用与 `ctx.invoke()`（冻结，ADR-022）

**静态调用**：宏发现阶段（含插件 `onDiscover`）发现、并在展开前即可确定 `input` 的宏调用，包括递归位于这些调用 `input` 中的内层调用（它们在展开前被发现并按由内到外先展开）。

**非静态调用**：宏展开期间新生成 AST 中的宏调用，以及通过 `ctx.invoke()` 执行的子调用。

**缓存敏感调用**：宏定义设置了 `cache: false`，或声明了 `dependencies` / `stateDependencies`，或实现了 `cacheKey()` 的调用。

规则（冻结）：

- `FileCacheKey` 的 `macroExtra`、`stateHash` 以及读取缓存前的 `cache: false` 判定**只统计静态调用**；读取前不展开，也不推测生成调用。
- 实际展开（缓存未命中）时，Core 记录所有实际执行的调用（静态与非静态）。若任一非静态调用属于缓存敏感调用，Core **不写入**该文件的文件编译缓存；该文件下次仍会重新展开。
- `ctx.invoke()` 不读取也不写入文件编译缓存；被调宏的 `cacheKey()`、`dependencies`、`stateDependencies` 不进入调用方文件的缓存键。若被调宏是缓存敏感调用，调用方文件不写入文件缓存。
- 不提供用 `cacheKey()` 覆盖上述规则的例外；宏作者需要文件缓存时，应避免在展开中生成缓存敏感调用或调用缓存敏感宏。
- `registryHash` 包含宏定义的缓存相关元数据与宏模块内容，修改这些字段或实现会使相关文件缓存失效。
- 非静态调用不产生新错误码；是否写入缓存可通过 `--trace-macros` 观察。

## 3. 缓存正确性

- 文件缓存键必须包含**所有影响该文件编译结果**的输入；
- Core 不把 `ctx.meta` 纳入缓存键；命中文件编译缓存时该文件的宏不会执行，`expand()` 中的 `ctx.meta.set()` 也不会发生。若宏输出依赖 `ctx.meta`，该宏应设置 `cache: false`，或通过 `cacheKey` 把相关元数据纳入文件缓存键；需要在缓存命中后仍可读到的元数据应在 `collect` 阶段写入；
- 宏读文件 → 可在 `dependencies.files` 声明，文件路径与内容 hash 进入缓存键；
- 宏依赖环境变量 → 可在 `dependencies.env` 声明，变量值进入缓存键；
- 宏使用系统时间、随机数、网络或任何未声明输入时，应设置 `cache: false`（或自行缓存并纳入 `cacheKey`）；
- JSMacro 不审计输入、不自动检测未声明依赖、不产生警告；缓存正确性由宏作者通过声明或 `cache: false` 负责；
- 宏在展开中生成宏调用或使用 `ctx.invoke()` 时，按 §2.1 处理：非静态缓存敏感调用使该文件不写入缓存；其依赖不会自动进入调用方文件的缓存键；
- 可复现性由宏作者的依赖声明 / `cache: false` + CI 双构建 diff 辅助守护（见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §5）。

## 4. 增量编译

- V1 目标：**文件级缓存 + 依赖失效**，不做跨文件细粒度增量分析；
- 后续版本根据构建工具提供的模块图，只重新解析/展开受影响文件；
- 失效传播（见 [../02-compiler/dependency-graph.md](../02-compiler/dependency-graph.md)）：
  - 宏模块内容、宏模块依赖、宏包版本、插件或锁文件变化 → `registryHash` 变化 → 使用相关宏的文件缓存失效；
  - 声明的依赖文件（`dependencies.files`）或共享状态（`stateDependencies`）变化 → 相关文件缓存失效；
  - 配置变化 → 相关文件缓存失效。

## 5. 调试与缓存

- `--no-cache` 禁用文件编译缓存（见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md)）；
- 缓存命中信息可经 `--trace-macros` 查看；
- 缓存损坏时自动降级为重新编译，并产出 `JS0701` 警告；
- 缓存目录由用户按工程需要手动清理；不提供压缩、LRU 淘汰、预热或统计命令。

## 6. 可复现性校验

CI 中执行两次相同构建并比对输出 hash：

```bash
jsmacro build --outDir dist-a
jsmacro build --outDir dist-b
diff -r dist-a dist-b   # 必须为空
```

详见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) 第 5 节。
