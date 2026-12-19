# 13 · 宏执行与信任模型（Runtime）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 信任与执行模型（冻结）

**宏 = 受信任的构建期代码，等同于 `devDependency` 或 webpack / ESLint 插件。** JSMacro 不设能力门禁、不进行安全审查、不限制宏可以做什么：

- 宏在当前 **Node 进程内直接加载和执行**，不使用 Worker、VM 或子进程隔离；
- AST 与上下文对象直接传递，不做结构化克隆或序列化，避免大 AST 的传输损耗；
- 宏拥有构建进程的完整权限，可以读取/写入文件、访问环境变量、访问网络、运行子进程、调用 Node API；
- 不设超时、内存、调用次数、展开深度、节点数、输出大小、并发数等运行时限制；
- 不拦截、不审计、不审查宏的行为；宏要做什么由宏作者负责；
- 宏抛出的异常或 Promise rejection 仍由编译器按调用点捕获并转为诊断，避免单个宏错误直接破坏其它文件（见 §3）。

这与 webpack 插件、ESLint 插件、Vite 插件和 npm `postinstall` 的模型一致：只安装你信任的宏包，宏的副作用、性能和行为由作者负责。若宏进入死循环、阻塞事件循环或耗尽内存，构建可能挂起或崩溃，这是宏作者的责任。

## 2. 外部输入与缓存（可选声明）

JSMacro 不审计外部输入，也不因为未声明而阻止执行或发出审查性警告。`dependencies`、`stateDependencies` 只是**缓存正确性的可选声明**：

| 外部输入 | 处理 |
| --- | --- |
| 项目文件读取 | 可直接使用 Node `fs`，也可使用 `ctx.source.readFile/listFiles` 便利 API；在 `dependencies.files` 声明则文件 hash 进入缓存键 |
| 环境变量 | 直接读取宿主 `process.env`（不提供 `ctx.env`）；在 `dependencies.env` 声明则值进入缓存键 |
| 共享状态 | 通过 `ctx.state.get` 读取；在 `stateDependencies` 声明则值 hash 进入文件缓存键的 `stateHash` |
| 网络请求 | 直接使用宿主 Node `fetch` / `http` / `https` 等 API；JSMacro 不提供专用网络请求 API，也不提供远端响应缓存 |
| 系统时间 / 随机数 / 网络 / 子进程 | 允许；若影响展开结果，宏作者应设置 `cache: false`，或自行缓存并将结果纳入 `cacheKey` |
| 写文件 / 产物 | 允许；推荐通过 Artifact Store 返回，也可以直接写文件；直接写文件不被 Core 跟踪 |

> 未声明的外部输入不会触发任何拦截或警告；如果宏结果依赖它却仍开启缓存，缓存可能返回旧结果，由宏作者负责。需要可复现构建时，声明依赖或设置 `cache: false`。

## 3. 宏执行失败处理

编译器在调用宏的位置使用 `try/catch` 和 Promise rejection 捕获（返回值是 thenable 才 `await`，同步返回值走同步快速路径，见 ADR-020）：

- 宏抛异常或 Promise rejection：终止该宏，**不写回半成品节点**；原始调用节点保留，继续处理其它调用，报 `JS0102`；
- 宏生成非法 AST：保留原始调用节点，按 Validation 清单处理（见 [pipeline.md](./pipeline.md) §7/§8）；
- 循环展开：按宏身份链检测并报 `JS0100`；
- 单个文件失败：按部分编译策略不输出该文件，其它成功文件可输出（见 [partial-compilation.md](./partial-compilation.md)）。

不设超时和资源上限，因此宏死循环或长时间阻塞不在编译器保护范围内。

## 4. 失败与诊断

失败时诊断包含宏调用位置、宏身份与过滤后的调用链：

```text
JS0102 [error] 宏 optimize 执行失败: TypeError: ...
  at app.js:5:14  (原始调用位置)
  macro  : my-macros/optimize@1.0.0
  source : ./macros/optimize.macro.js:12:3
  hint   : 检查宏实现或捕获异常后自行降级
```

宏内部的网络或 API 错误由宏自行捕获与处理；未捕获时按宏异常报 `JS0102`。

## 5. 可复现构建

- 目标：相同输入 + 相同配置 + 相同代码与依赖快照 = 相同输出；
- 外部输入不禁止、不审计；宏作者通过 `dependencies` / `stateDependencies` 声明影响结果的输入，或设置 `cache: false`；
- 网络响应缓存由宏作者自行实现（如需要）；JSMacro 不提供远端响应缓存；
- CI 可执行两次构建并比对产物 hash（见 [../03-tooling/caching.md](../03-tooling/caching.md) §6），差异即失败。

## 6. 可观测

- Runtime 记录每次宏执行的宏 ID、耗时、输出 hash 与缓存命中情况，供 `--trace-macros` 使用；
- 是否可缓存由宏定义与声明决定；不做输入审查。

## 7. 宏模块加载

`.macro.js` 作为普通 JS 模块由 Runtime 在当前 Node 进程内直接加载，由 Node 自身的模块缓存管理；加载错误作为宏加载诊断上报。宏模块内容与本地依赖闭包进入文件编译缓存的 `registryHash`（见 [../03-tooling/caching.md](../03-tooling/caching.md) §2）。JSMacro 不编译 TypeScript，宏作者也不应使用 TS 编写宏模块。

## 8. 远端宏代码

远端宏代码与本地宏包按同一信任模型处理：下载/安装后作为普通 npm 模块或本地文件加载执行，**不强制签名或验签**。是否锁定版本、审查来源、使用私有 registry 由用户自行决定。宏执行时请求远端数据可直接使用宿主 Node 网络 API。
