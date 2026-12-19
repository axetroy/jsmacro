# 28 · 调试器架构与断点支持（Debugger Protocol）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 的**调试器架构**与**断点协议**，支持宏展开的单步调试、调用栈查看、Source Map 回跳等能力，供 IDE 插件和命令行工具集成。

---

## 1. 调试器架构概览

JSMacro 调试器分为三层：

```
┌─────────────────────────────────────┐
│         IDE / CLI 客户端层           │
│  (VS Code 插件 / 浏览器 DevTools / CLI)│
└─────────────────────────────────────┘
                  │ Debug Adapter 协议
┌─────────────────────────────────────┐
│       JSMacro Debug Adapter          │
│  (协议转换：DAP / CDP / 自定义协议)    │
└─────────────────────────────────────┘
                  │ 内部调试 API
┌─────────────────────────────────────┐
│       JSMacro 编译器内核              │
│  (Parser → Expander → Validator → Codegen)│
└─────────────────────────────────────┘
```

### 1.1 调试模式

| 模式 | 说明 | 性能影响 |
| --- | --- | --- |
| 正常模式 | 无调试开销，构建速度最快 | 无 |
| 调试模式 | 记录展开链、保留中间 AST、支持断点 | 约 10-30% 速度下降 |
| 详细调试模式 | 记录每个宏的执行时间、输入输出 AST、内存使用 | 约 50-100% 速度下降 |

启用调试模式：

```js
export default defineConfig({
  debug: {
    enabled: true,
    level: "normal", // 或 "detailed"
    recordExpansionChain: true,
    retainIntermediateAST: true,
  },
});
```

或命令行：

```bash
jsmacro build --config jsmacro.config.js --debug --debug-level detailed
```

---

## 2. 调试协议（Debug Protocol）

JSMacro 调试协议基于 JSON-RPC，可通过以下方式传输：

| 传输方式 | 适用场景 | 示例 |
| --- | --- | --- |
| stdio | CLI 工具、本地 IDE 插件 | `jsmacro --debug-server` |
| WebSocket | 远程调试、Web IDE | `ws://localhost:9229` |
| HTTP | REST 风格调试 API | `http://localhost:9229` |

### 2.1 协议消息格式

所有调试消息均为 JSON-RPC 2.0 格式：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "jsmacro/setBreakpoint",
  "params": {
    "file": "src/app.js",
    "line": 42,
    "column": 15,
    "condition": "macroId === 'my-macro'"
  }
}
```

### 2.2 核心调试方法

| 方法 | 说明 | 参数 |
| --- | --- | --- |
| `jsmacro/setBreakpoint` | 设置宏展开断点 | file, line, column, condition, macroId |
| `jsmacro/clearBreakpoint` | 清除断点 | breakpointId |
| `jsmacro/getBreakpoints` | 获取所有断点 | 无 |
| `jsmacro/startDebug` | 启动调试模式编译 | configFile, entryFile |
| `jsmacro/pause` | 暂停宏展开 | 无 |
| `jsmacro/resume` | 恢复宏展开 | 无 |
| `jsmacro/stepOver` | 单步执行（下一宏调用） | 无 |
| `jsmacro/stepInto` | 单步进入（宏内部） | 无 |
| `jsmacro/stepOut` | 单步退出（当前宏） | 无 |
| `jsmacro/getStack` | 获取宏调用栈 | 无 |
| `jsmacro/getVariables` | 获取当前宏作用域变量 | scopeId |
| `jsmacro/getSourceMap` | 获取 Source Map 映射 | file, line, column |
| `jsmacro/evaluate` | 在当前上下文求值表达式 | expression, scopeId |

### 2.3 调试事件

调试器向客户端推送以下事件：

| 事件 | 说明 | 参数 |
| --- | --- | --- |
| `jsmacro/breakpointHit` | 命中断点 | breakpointId, file, line, column, macroId, inputAST |
| `jsmacro/macroStart` | 宏开始执行 | macroId, inputAST, callId, chain |
| `jsmacro/macroEnd` | 宏执行结束 | macroId, outputAST, callId, duration |
| `jsmacro/macroError` | 宏执行错误 | macroId, error, callId, chain |
| `jsmacro/expansionComplete` | 宏展开链完成 | file, totalMacros, duration |
| `jsmacro/compileStart` | 构建开始 | configFile, entryFiles |
| `jsmacro/compileEnd` | 构建结束 | success, errorCount, warningCount, duration |

---

## 3. 断点模型

### 3.1 宏调用断点

宏调用断点在宏展开前触发，允许检查输入 AST 和上下文：

```json
{
  "type": "macroCall",
  "file": "src/app.js",
  "line": 42,
  "column": 15,
  "macroId": "my-macro",
  "condition": "input.arguments[0].type === 'CallExpression'"
}
```

### 3.2 展开后断点

展开后断点在宏展开后、AST 验证前触发，允许检查输出 AST：

```json
{
  "type": "macroExpanded",
  "file": "src/app.js",
  "line": 42,
  "column": 15,
  "macroId": "my-macro",
  "outputAST": "..."
}
```

### 3.3 条件断点

条件断点仅在满足条件时触发：

| 条件字段 | 说明 | 示例 |
| --- | --- | --- |
| `macroId` | 仅特定宏触发 | `"my-macro"` |
| `inputPattern` | 输入 AST 模式匹配 | `{ type: 'CallExpression' }` |
| `callCount` | 第 N 次调用时触发 | `5` |
| `chainContains` | 展开链包含特定宏 | `["sql", "html"]` |

---

## 4. 调用栈与展开链

### 4.1 宏调用栈

宏调用栈记录当前正在执行的宏调用链：

```
┌─────────────────────────────────────┐
│  宏调用栈                            │
├─────────────────────────────────────┤
│  #0  sql@1.0.0                      │
│      位置: src/app.js:42:15          │
│      输入: SELECT * FROM users ...   │
│  #1  html@1.0.0                      │
│      位置: src/app.js:38:8           │
│      输入: <div>...</div>            │
│  #2  根调用                          │
│      位置: src/app.js:1:1            │
└─────────────────────────────────────┘
```

### 4.2 展开链（Expansion Chain）

展开链记录宏展开的递归关系：

```
宏 A (call)
├── 宏 B (tagged)    ← A 的输入中包含 B
│   └── 宏 C (call)  ← B 的插值中包含 C
│       └── 宏 D     ← C 的输出中生成 D
└── 宏 E (call)      ← A 的另一个输入
```

展开链用于：
- 检测循环展开（A → B → A）；
- 调试时定位宏调用来源。

展开链不进入文件编译缓存键（缓存键组成见 [../03-tooling/caching.md](../03-tooling/caching.md) §2）。

---

## 5. 变量与作用域查看

### 5.1 宏作用域变量

调试器可查看宏执行时的作用域变量：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "jsmacro/getVariables",
  "params": {
    "scopeId": "scope-abc123"
  }
}
```

响应：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "scopeId": "scope-abc123",
    "variables": [
      { "name": "subject", "type": "Identifier", "value": "status" },
      { "name": "patterns", "type": "ObjectExpression", "value": "{ Ready: ..., default: ... }" },
      { "name": "tmp", "type": "Identifier", "value": "_subject$1" }
    ]
  }
}
```

### 5.2 变量类型

| 类型 | 说明 |
| --- | --- |
| `Identifier` | 标识符，值为名称 |
| `Literal` | 字面量，值为实际值 |
| `ObjectExpression` | 对象字面量，值为属性列表 |
| `ArrayExpression` | 数组字面量，值为元素列表 |
| `CallExpression` | 调用表达式，值为 callee 和 arguments |
| `Unknown` | 无法求值，值为求值失败原因 |

---

## 6. Source Map 回跳

### 6.1 生成代码 → 源码

调试器支持从生成的 JS 代码回跳到宏调用源码：

```
生成代码: dist/app.js:10:5  (const _subject$1 = status;)
    ↓ Source Map
源码:   src/app.js:42:15    (match(status, {...}))
    ↓ 宏定义
宏定义: macros/match.macro.js:12:3  (expand 函数)
```

### 6.2 Source Map 映射格式

```ts
interface SourceMapMapping {
  generatedLine: number;   // 生成代码行号
  generatedColumn: number; // 生成代码列号
  sourceFile: string;      // 源文件路径
  originalLine: number;    // 源文件行号
  originalColumn: number;  // 源文件列号
  name?: string;           // 标识符名称（如宏 ID）
  macroId?: string;        // 宏 ID（如适用）
}
```

---

## 7. IDE 集成示例

### 7.1 VS Code 插件

```typescript
// IDE 插件实现示例（IDE 插件自身语言不受 JSMacro 作用域限制）
// vscode-extension.ts
import { DebugSession } from 'vscode-debugadapter';
import { JSMacroDebugAdapter } from '@jsmacro/debug-adapter';

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory('jsmacro', {
      createDebugAdapter(session: DebugSession) {
        return new JSMacroDebugAdapter();
      }
    })
  );
}
```

### 7.2 浏览器 DevTools 集成

```js
// 在浏览器控制台中
jsmacroDebugger.setBreakpoint({
  file: "src/app.js",
  line: 42,
  column: 15,
  macroId: "sql"
});
```

### 7.3 CLI 调试

```bash
# 启动调试模式构建
jsmacro build --config jsmacro.config.js --debug --debug-server

# 在另一个终端连接调试器
jsmacro debug --port 9229

# 设置断点
jsmacro debug --set-breakpoint src/app.js:42:15 --macro-id sql

# 单步执行
jsmacro debug --step-over
jsmacro debug --step-into
jsmacro debug --step-out

# 查看调用栈
jsmacro debug --get-stack

# 查看变量
jsmacro debug --get-variables --scope-id scope-abc123
```

---

## 8. 性能开销

| 调试级别 | 构建速度影响 | 内存开销 | 适用场景 |
| --- | --- | --- | --- |
| 关闭 | 基准 | 最小 | 生产构建 |
| 正常 | +10-30% | +20% | 日常开发 |
| 详细 | +50-100% | +100% | 深度调试 |

**建议**：
- 生产环境：调试模式关闭；
- 开发环境：正常调试模式；
- 调试宏问题：详细调试模式。

---

## 9. 局限性

| 局限 | 说明 | 备注 |
| --- | --- | --- |
| 跨文件宏调用栈 | 跨文件的宏调用栈可能不完整 | 跨文件宏调用通过共享状态关联，非直接调用 |
| 异步宏调用 | 支持 | 返回值是 thenable 时，调试器等待 Promise 完成后再记录 `macroEnd`；同步返回值立即记录 `macroEnd`（ADR-020），调用栈保留 `await` 链 |
| 插件修改的 AST | 插件修改后的 AST 难以追溯到原始宏 | 插件应在 onExpand 后保留原始宏 ID |
| 缓存命中的宏 | 缓存命中的宏不再执行，无断点 | 首次构建后缓存命中的宏跳过调试 |
