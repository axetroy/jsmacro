# JSMacro

面向 **JavaScript** 的编译期宏平台。宏在构建期展开为标准 JS，产物不依赖任何 JSMacro Runtime；TypeScript 项目必须先 transpile 再交给 JSMacro（见 `docs/00-overview/vision.md`）。

本仓库是按冻结规范（`docs/`，v1.0.0）实现的 TypeScript monorepo，包含完整工程化：构建、类型检查、Lint、格式化、测试、CI 与示例项目。

## 包结构

| 包                                               | 职责                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@jsmacro/core`                                  | 编译语义唯一真值来源：统一 AST、Factory/Quote、Resolver、Registry、Expander、Validation、Optimizer、Codegen/Source Map、Cache、插件、三阶段状态与元数据、诊断 |
| `@jsmacro/runtime`                               | 当前 Node 进程内的宏加载与执行（无 VM / Worker / 资源限制）                                                                                                   |
| `@jsmacro/parser-estree`                         | 默认 ESTree Parser Adapter（JS + 可选 JSX）                                                                                                                   |
| `@jsmacro/macros`                                | 官方内置宏：`json` / `match` / `devOnly` / `prodOnly` / `html` / `css` / `sql` / `routes` / `glob` / `registry`                                               |
| `jsmacro`                                        | CLI + 编译期 API（`defineMacro` / `defineConfig`）入口                                                                                                        |
| `@jsmacro/adapter-vite` / `-rollup` / `-webpack` | 构建工具 Adapter，仅宿主集成                                                                                                                                  |
| `examples/basic`                                 | 可运行示例                                                                                                                                                    |

## 快速开始

```bash
pnpm install
pnpm run check          # typecheck + lint + format + test + build
pnpm --filter example-basic build
```

示例产物位于 `examples/basic/dist/src/app.js`，包含 Source Map。

### 写一个宏

```js
// macros/optimize.macro.js
import { defineMacro } from "jsmacro";

export const optimize = defineMacro({
  id: "my-app/optimize",
  kind: "call",
  async expand(ctx, input) {
    const result = ctx.evaluate(input.arguments[0]);
    return result.kind === "value" ? ctx.ast.literal(result.value) : input.arguments[0];
  },
});
```

### 注册并使用

```js
// jsmacro.config.js
import { defineConfig } from "jsmacro";
import { json, match } from "@jsmacro/macros";
import { optimize } from "./macros/optimize.macro.js";

export default defineConfig({
  mode: "production",
  macros: { optimize, json, match },
  sourcemap: true,
});
```

```js
// src/app.js —— 合法 JavaScript，IDE / Linter / Formatter 原生支持
import { optimize, json, match } from "jsmacro";

const total = optimize(10 * 20 + 30);
const config = json({ api: "https://example.com", timeout: 5000 });
const label = match(status, { Ready: () => "ready", default: () => "unknown" });
```

编译后 `jsmacro` 导入被完全消除，输出只剩标准 JS。

## CLI

```bash
jsmacro build --config jsmacro.config.js --outDir dist
jsmacro check --config jsmacro.config.js
jsmacro --explain-macros --config jsmacro.config.js
jsmacro --expand src/app.js --config jsmacro.config.js
jsmacro --trace-macros --config jsmacro.config.js
jsmacro build --config jsmacro.config.js --no-cache
jsmacro check --config jsmacro.config.js --diagnostics-format json
jsmacro build --config jsmacro.config.js --macro-packages @scope/ui

# 调试：启动调试服务器（等待调试器控制）并连接
jsmacro build --config jsmacro.config.js --debug --debug-server --debug-port 9229
jsmacro debug --port 9229 --set-breakpoint src/app.js:3:15 --macro-id optimize
jsmacro debug --port 9229 --step-over
jsmacro debug --port 9229 --get-stack
jsmacro debug --port 9229 --get-variables --scope-id scope-1
jsmacro debug --port 9229 --evaluate "macroId"
jsmacro debug --port 9229 --get-source-map src/app.js:1:0
jsmacro debug --port 9229 --resume
```

退出码：`0` 成功；`1` 存在错误诊断（成功文件仍产出）；`2` 配置 / 调试连接错误；`3` Runtime 未捕获异常；`4` 内部错误。

调试协议为 JSON-RPC 2.0，可通过 HTTP POST `/`、SSE `/events`、WebSocket（`ws://127.0.0.1:9229`）与 stdio（`attachStdioProtocol`）传输；`--debug-level detailed` 记录执行时间、输入输出 AST 与内存占用。

## 核心契约实现情况

- **AST**：ESTree 对齐的统一节点（`span` / `context` / `origin` / `comments`），无 TypeScript 节点。
- **宏识别**：仅按 `jsmacro`（及 `aliases`）的导入绑定与符号身份识别；同名普通函数不会被误判；局部遮蔽生效。
- **展开顺序**：源码序 → 内层优先 → FIFO 重新入队；循环检测基于宏 id 链（`JS0100`），重复调用与菱形依赖不误报。
- **失败恢复**：宏异常 / 校验失败 / 循环均保留原节点并报诊断，失败文件不产出（`JS0601` 安全网）。
- **异步**：所有生命周期与插件钩子签名按异步设计，Core 仅对 thenable `await`（ADR-020）。
- **阶段**：`collect`（`onProgramStart`）→ `transform`（`expand`）→ `emit`（`onProgramEnd` / artifacts），`ctx.state` 仅 collect 可写，`ctx.meta` 全阶段共享。
- **扩展**：`CompilerPlugin` 的 kinds / nodes / evaluators / hooks 全部接线；`ctx.invoke()` 复用同一执行与校验路径。
- **缓存**：单层文件编译缓存，SHA-256 稳定键；`stateHash` 与 `macroExtra` 仅统计静态调用的 `stateDependencies` 与 `cacheKey()`，`dependencies` 仅来自静态调用使用的宏；非静态缓存敏感调用不写缓存；损坏自动降级并报 `JS0701`。
- **依赖图与失效**：`buildDependencyGraph()` 构建 `uses` / `depends` / `reads` / `imports` 边，`invalidate()` 反向传播失效；共享状态依赖环报 `JS0110`；`scanLocalModuleClosure()` 静态扫描宏模块本地依赖闭包并计入 `registryHash`。
- **并发**：`transform` 阶段按文件并发调度（`Promise.all` + 每文件独立的诊断作用域与 `AsyncLocalStorage` 上下文），结果 / 产物 / 诊断顺序保持确定。
- **多入口**：`entryOverrides` 按源文件 glob 合并并覆盖同名宏，匹配到的入口配置进入该文件 `configHash`，只使其自身文件缓存失效。
- **插件隔离**：`onConfig` / `onParse` / `onResolve` / `onDiscover` / `onExpand` / `onValidate` / `onEmit` 统一经 `invokeHook()` 容错，同步抛错或 Promise rejection 报 `JS0900` 并跳过该钩子。
- **追踪**：`--trace-macros` 输出每次宏执行的宏 ID、位置、耗时、输出 AST hash、是否非静态调用，以及文件级缓存命中。
- **宏包**：`package.json#jsmacro` 清单加载（`loadMacroPackage()`），含 `compat` 校验（`JS0800`）、导出宏、kind 与插件入口。
- **宏包依赖**：`resolveMacroPackages()` 构建宏包依赖图并按拓扑顺序注册；支持循环依赖（`JS0803`）、钻石依赖检测（`JS0802`）、`fail` / `highest` / `isolate` 策略、锁文件版本校验（`JS0800`），以及隔离模式下按声明依赖解析跨宏包 `ctx.invoke()`。
- **调试器**：`DebugController` 支持调用 / 展开后断点、条件断点、`macroId` / `inputPattern` / `callCount` / `chainContains` 过滤、单步（over / into / out）、调用栈、作用域变量、表达式求值、Source Map 回跳与完整事件流；`DebugProtocol` 提供 JSON-RPC 2.0 调试协议与 HTTP / WebSocket / SSE / stdio 传输。
- **诊断**：`JS####` 错误码表、codeframe / json / unix 三种格式、展开链与修复提示。
- **Source Map**：v3 VLQ，按 `origin` 映射（source 保留原位、synthetic 映射回宏调用位置）。

## 测试

`tests/` 覆盖：展开流水线与导入消除、循环/异常/校验诊断、内置宏、AST Factory / Quote / evaluate、插件钩子与故障隔离、共享状态、缓存命中与损坏恢复、声明宏、`ctx.invoke()`、Hygiene 重复求值、调试器协议与传输、宏包依赖与钻石依赖策略、依赖图与 `JS0110`、`entryOverrides`、文件级并发、宏级追踪与静态缓存键。CI 在 Node 20/22 上运行完整门禁。

## 与规范文档的关系

`docs/` 是冻结的规范基线，本 README 只描述实现入口。若行为与规范冲突，以 `docs/05-reference/api-types.md` 和 `docs/DESIGN.md` 为准。
