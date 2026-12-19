# 15 · 插件执行与故障域（Plugin Runtime）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 编译器插件（CompilerPlugin）的**执行模型与故障域**。插件与宏同属受信任的构建期代码，在当前 Node 进程内运行，不做安全隔离，也不设资源限制。

---

## 1. 信任与执行模型

插件与 webpack / ESLint / Vite 插件同级：

| 能力 | 是否开放 | 备注 |
| --- | --- | --- |
| 读取/写入文件系统 | 是 | 无限制、无授权 |
| 访问网络 / 子进程 | 是 | 无限制、无授权 |
| 修改进程全局状态 | 是 | 行为由插件作者负责，不推荐依赖共享可变全局 |
| 修改 Core 内部状态 | 否 | 通过公开 Hooks API 交互 |
| 沙箱 / 权限开关 / 资源配额 | 不提供 | 与宏一致，无审查、无配额、无超时 |

> 安全提示：只安装你信任的插件。插件拥有构建进程的全部权限，JSMacro 不进行审查。

---

## 2. 执行模型

- 插件钩子在当前 Node 进程内调用，可直接访问 AST、文件系统、网络等；
- 钩子可以是 `async`，Core 按顺序执行；返回值是 thenable 才 `await`，普通值同步继续（ADR-020）；直接返回普通值或 Promise 均可；
- AST 直接传递，不做深拷贝或快照比对，避免大 AST 的额外开销；
- 插件抛出的异常或 Promise rejection 由 Core 的 `try/catch` 捕获并转为 `JS0900`，随后跳过该钩子继续执行其它插件；
- 不设插件超时、内存、节点操作数量等限制。插件死循环或阻塞会影响构建，由插件作者负责。

### 2.1 钩子约定

| 钩子 | 输入 | 输出 | 说明 |
| --- | --- | --- | --- |
| `onConfig` | JSMacroConfig + CompileEnv | 新的 JSMacroConfig | 按数组顺序执行；thenable 才 `await`（ADR-020） |
| `onParse` | SourceFile + CompileEnv | Program | 可替换 AST |
| `onResolve` | specifier + importer + CompileEnv | Resolution \| undefined | 返回 `undefined` 放行 |
| `onDiscover` | ASTNode + CompileEnv | MacroCallCandidate[] \| undefined | 可补充或抑制发现 |
| `onExpand` | MacroCall + MacroOutputObject + CompileEnv | MacroOutputObject | 结果仍受 Validation 约束 |
| `onValidate` | MacroCall + MacroOutputObject + CompileEnv | void | 只能追加检查，不删核心检查 |
| `onEmit` | Program + MacroArtifact[] + CompileEnv | EmittedFile[] | 可改写最终产物 |

插件通过 `CompilerPlugin.nodes` 注册的自定义节点必须提供 `NodeHandler`（含 `print`），否则 Validation 报 `JS0302`。

---

## 3. 故障域

| 故障类型 | 检测方式 | 恢复策略 | 诊断码 |
| --- | --- | --- | --- |
| 插件抛出同步异常 | try/catch 包裹钩子调用 | 跳过该插件钩子，继续执行其它插件 | `JS0900` |
| 插件 async 钩子抛错或 Promise 被拒绝 | Promise 捕获 | 同上 | `JS0900` |
| 插件返回非法 AST | Validation 阶段检查 | 拒绝写回，保留原节点 | `JS0302` / `JS0300` / `JS0301` |
| 插件死循环 / OOM | 不检测 | 构建可能挂起或崩溃，由插件作者负责 | — |

**原则**：插件抛错时跳过该插件，不拖垮整个构建；不限制插件的行为和资源使用。

---

## 4. 安全边界

JSMacro **不提供**按能力开关的沙箱模式（`allowFileSystem` / `allowNetwork` / 超时 / 内存配额等均不存在）。原因：

- 插件与宏在配置加载或安装阶段即可执行任意代码，运行时拦截对供应链安全提升有限；
- 插件需要与 Core 共享 AST 与钩子协议，同进程执行最简单、最快；
- 需要更强隔离的使用者应在进程或容器层处理，而不是依赖本工具的权限开关。

---

## 5. 插件执行顺序确定性

插件按配置数组顺序执行，顺序确定且可重现：

```js
export default defineConfig({
  plugins: [
    pluginA,   // 第 1 个执行
    pluginB,   // 第 2 个执行，可看到 pluginA 的修改
    pluginC,   // 第 3 个执行
  ],
});
```

**顺序规则（冻结）**：

1. 所有插件的 `onConfig` 按数组顺序逐个执行（返回 thenable 才 `await`，ADR-020）；
2. 同一阶段内的插件钩子按数组顺序逐个执行（返回 thenable 才 `await`，ADR-020），后执行的插件可见前执行插件的返回值/修改；
3. 所有插件的 `onEmit` 按数组顺序逐个执行（返回 thenable 才 `await`，ADR-020）；
4. 插件注册或顺序变更会导致 `registryHash` 变化，触发全部文件编译缓存失效。

---

## 6. 插件与宏的关系

| 维度 | 宏 (Macro) | 插件 (CompilerPlugin) |
| --- | --- | --- |
| 触发时机 | 宏调用节点被发现时 | 编译阶段边界（config/parse/resolve/discover/expand/validate/emit） |
| 作用范围 | 单个宏调用 | 全编译单元或全程序 |
| 能力 | AST 展开、产物生成、任意 Node I/O | 配置改写、AST 转换、宏发现拦截、节点/kinds/evaluator 注册、发射改写 |
| 注册方式 | `macros` 配置 / 宏包 `exports` | `plugins` 配置 / 宏包 `plugin` 入口 |
| 执行环境 | 当前 Node 进程，无限制 | 当前 Node 进程，无限制 |
| 故障处理 | 抛错捕获，按调用点报 `JS0102` | 抛错捕获，跳过该钩子报 `JS0900` |

插件可以拦截宏发现过程（`onDiscover`），动态添加或抑制宏调用；也可以在宏展开后修改输出（`onExpand`），但修改结果仍受 Validation 清单约束。
