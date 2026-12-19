# 16 · 宏状态与并发模型（Concurrency）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 的**并发编译模型**与**共享状态访问协议**。所有宏与插件都在当前 Node 进程内运行，不依赖 Worker/VM，不设资源限制。

---

## 1. 执行与并发模型

JSMacro 的编译分为三个阶段（见 [pipeline.md](./pipeline.md)），每个阶段的行为如下：

| 阶段 | 模型 | 说明 |
| --- | --- | --- |
| `collect` | 单线程顺序执行（thenable 才 `await`） | 所有 `phase: "collect"` 宏的 `onProgramStart` 按注册顺序执行，共享状态可写 |
| `transform` | 文件级异步调度 | 不同文件的宏展开可以并发进行；单个文件内按源码顺序逐个执行宏调用（thenable 才 `await`） |
| `emit` | 顺序执行（thenable 才 `await`） | 所有 `phase: "emit"` 宏的 `onProgramEnd` 按顺序执行，产物统一提交 |

**并发边界（冻结）**：

- 所有宏都在同一个 Node 进程内执行，不启动 Worker/VM，不进行 AST 序列化；
- `transform` 阶段每个源文件一个独立展开任务，不同文件的异步宏（网络请求、文件 I/O 等）可以重叠等待；每个文件内按源码位置顺序逐个执行宏调用（返回 thenable 才 `await`，ADR-020），AST 写回顺序确定；
- 诊断在编译结束时按文件路径、再按源位置稳定排序，保证并发下的输出顺序确定；
- 不限制网络请求并发数、执行时间、内存等；并发行为由宏作者自行控制（可使用 `Promise.all`、`AbortController` 等）。

**异步宏规则（冻结）**：

- 每个宏的 `expand()` 返回 `Promise<T>` 签名，直接返回普通值也合法；Runtime 对 thenable 才 `await`，普通值走同步快速路径（ADR-020）；
- 不同文件中的多个宏的异步操作可以重叠执行；同一文件内逐个执行，最终 AST 按发现与写回顺序确定；
- 失败时按调用点捕获异常/rejection，不影响其它文件（见 [pipeline.md](./pipeline.md) §7）。

---

## 2. 共享状态访问

`SharedStateAPI` 在并发环境下的访问规则：

> `ctx.meta`（`MacroMetadataAPI`）是全局共享元数据表，键约定使用 `owner/key` 前缀；`ctx.state` 则是宏本地状态，键是本地名并由宏 id 自动命名空间化。`ctx.meta` 任意阶段可读写，不在核心层加锁；多文件并发写入同一键时，Core 按源文件输入顺序确定可见性：`collect` 阶段写入始终可见，`transform` 阶段写入只对同文件及后续输入位置的文件可见，不保证执行完成顺序。命中文件编译缓存时该文件的宏不执行，其中的 `ctx.meta.set()` 也不会发生；需要在缓存命中后仍可读到的元数据应在 `collect` 阶段的 `onProgramStart` 写入；若宏输出依赖这些元数据，应设置 `cache: false` 或通过 `cacheKey` 纳入缓存键。`FileCacheKey` 的计算使用当前文件可见的元数据快照，因此 `cacheKey()` 中的 `ctx.meta.set()` / `delete()` 不影响实际编译的共享元数据。

```ts
interface SharedStateAPI {
  get<T>(key: string, owner?: string): T | undefined;
  set<T>(key: string, value: T): void;       // 仅 collect 阶段可调用，其余报 JS0103
  has(key: string, owner?: string): boolean;
  delete(key: string, owner?: string): boolean; // 仅 collect 阶段可调用，其余报 JS0103
  readonly phase: MacroPhase;
}
```

### 2.1 阶段级访问控制

| 阶段 | `get` | `set` | `has` | 说明 |
| --- | --- | --- | --- | --- |
| `collect` | ✅ 可读 | ✅ 可写/删 | ✅ 可读 | 状态收集阶段，按注册顺序执行 |
| `transform` | ✅ 可读 | ❌ 禁止 | ✅ 可读 | 状态消费阶段，仅读取 |
| `emit` | ✅ 可读 | ❌ 禁止 | ✅ 可读 | 产物生成阶段，仅读取 |

在 `transform` / `emit` 阶段调用 `set` 或 `delete` 会报 `JS0103`（状态写入/删除被拒绝）。

在 `stateDependencies` 中声明的键在 `collect` 结束后必须存在，否则读取时报 `JS0104`；未声明且不存在的键返回 `undefined`。

### 2.2 命名空间隔离

状态键自动以宏 id 命名空间化：

```text
宏 ID: my-app/routes
键: "routes"        → 实际存储键: "my-app/routes:routes"
键: "glob"          → 实际存储键: "my-app/routes:glob"
```

- `state` 的键是**宏本地名**，不需要前缀；Core 自动以宏 id 命名空间化（与 `ctx.meta` 的 `owner/key` 全局键区分）；
- 宏只能写自己的命名空间下的键；
- 跨宏读取需显式指定 `owner` 参数；
- 跨宏写入不可用：`set()` 的 owner 恒为当前宏 id；`collect` 阶段之外调用仍报 `JS0103`。

### 2.3 并发读写一致性

| 场景 | 一致性保证 |
| --- | --- |
| 多个宏并发读取同一状态键 | 读取同一快照，结果一致 |
| 单个宏在 `collect` 写入，`transform` 读取 | 写入完成后可见，`transform` 阶段不再变更 |
| 两个宏在 `collect` 写入同一键 | 后写入者覆盖，顺序由宏注册顺序决定 |
| 宏在 `transform` 尝试 `set` / `delete` | 立即报 `JS0103`，不修改状态 |

---

## 3. 跨构建状态

共享状态仅存在于**单次编译**，不跨构建持久化。若需要跨构建复用，应通过缓存或产物实现：

| 方式 | 适用场景 | 实现 |
| --- | --- | --- |
| 宏产物（Artifact） | 生成静态文件（routes.js 等） | 经 Artifact Store 提交，或宏直接写文件 |
| 文件编译缓存键 | 相同输入复用缓存结果 | 声明 `dependencies` / `stateDependencies` 后进入缓存键 |
| 外部存储 | 跨构建共享复杂状态 | 宏自行读取外部文件/数据库 |

每次构建都会执行 `collect` 阶段重建共享状态；若输入与状态未变更，文件编译缓存可命中（缓存条目复用该文件的 JS、Source Map 与 artifacts）。

---

## 4. 非确定性来源

宏可以使用系统时间、`Math.random()`、网络、子进程等；JSMacro 不做检测或阻止。若这些输入影响展开结果：

- 宏作者应设置 `cache: false`，或自行缓存并把结果纳入 `cacheKey`；
- 可复现构建可由 CI 双构建 diff 检查（见 [../03-tooling/caching.md](../03-tooling/caching.md) §6）。

---

## 5. 与插件模型的关系

插件（见 [plugin-isolation.md](./plugin-isolation.md)）与宏一样在当前 Node 进程内运行，不设超时、内存或权限限制。插件钩子可以为 `async`，Core 按数组顺序逐个执行；返回值是 thenable 才 `await`，普通值同步继续（ADR-020）；插件同步抛错或 Promise rejection 时跳过该钩子并报 `JS0900`。
