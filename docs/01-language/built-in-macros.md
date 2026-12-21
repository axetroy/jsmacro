# 09 · 内置宏设计规范（Built-in Macros）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 官方内置宏的详细行为。清单优先级见 [../04-quality/roadmap.md](../04-quality/roadmap.md) §4；本文档给出每个宏的调用形式、展开语义、缓存行为与边界。
>
> **所有内置宏均以 JS 为目标语言**，不依赖类型信息。官方宏包诊断码使用 `JSM/###` 命名空间（见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md) §2）。

---

## 1. 总体原则

| 原则 | 说明 |
| --- | --- |
| 编译期消除 | 宏调用在构建期完全消除，产物中不残留 `import { ... } from "jsmacro"` |
| AST 入参 | 参数以 AST 节点形式传入，默认不求值；需要值时用 `ctx.evaluate()` |
| 可缓存 | 默认 `cache: true`；外部输入可通过 `dependencies` / `stateDependencies` 声明进入缓存键；未声明由宏作者负责（可设 `cache: false`） |
| 异步优先 | 所有内置宏方法签名均按异步设计（`Promise<T>`）；Runtime 对 thenable 才 `await`，普通返回值走同步快速路径（ADR-020）；宏内可直接返回普通值或 Promise |
| 语义保持 | 不改变求值顺序、副作用、异常时机；可复用的表达式绑定为临时变量（表达式位置用 IIFE） |
| 无类型 | 不读取表达式类型，不生成 `.d.ts`；宏调用仅基于 AST 与外部元数据工作 |
| 合法 JS 语法 | 所有内置宏均以普通函数调用或 Tagged Template 调用，不引入新语法 |

**官方内置宏诊断码**：

| 码 | 含义 |
| --- | --- |
| `JSM/001` | 参数/输入非法（错误类型、缺少参数等） |
| `JSM/002` | 模板/SQL 等静态片段解析错误 |
| `JSM/003` | 重复模式键（警告） |
| `JSM/004` | SQL 插值边界违规（注入风险模式） |

---

## 2. V0.1：静态代码生成

### 2.1 `json()`

将编译期已知的 JSON 兼容数据序列化为 JSON 字符串字面量，避免运行时 `JSON.stringify`。

**调用形式：** `json(data)`（`kind: "call"`）

**输入：** `CallMacroInput`，`arguments[0]` 应为可序列化的字面量表达式（对象/数组/字符串/数字/布尔/null）。只接受无 getter、无展开运算符、无方法的纯字面量结构；嵌套属性访问若指向纯字面量，可通过 `ctx.evaluate()` 求值后生成。

**展开示例：**

```js
// 输入
const cfg = json({ api: "https://example.com", timeout: 5000 });

// 输出
const cfg = '{"api":"https://example.com","timeout":5000}';
```

**缓存：** 默认缓存；输入若含非字面量表达式（如变量引用、函数调用），报 `JSM/001` 并保留原调用。

**依赖：** 无。

---

### 2.2 `match()`

将受限的模式匹配表达式编译为标准 `if/else` 分支代码。

**调用形式：** `match(subject, patterns)`（`kind: "call"`）

**输入：** `CallMacroInput`，`arguments[0]` 为被匹配表达式，`arguments[1]` 为对象字面量，键为模式名，值为无参箭头函数。

**展开示例：**

```js
// 输入
const label = match(status, {
  Ready: () => "ready",
  Busy: () => "busy",
  default: () => "unknown",
});

// 输出
const label = (() => {
  const _subject$1 = status;
  if (_subject$1 === "Ready") return "ready";
  if (_subject$1 === "Busy") return "busy";
  return "unknown";
})();
```

**规则：**

- 键 `default` 作为兜底分支，可缺省；无论 `default` 在对象中的位置如何，展开时**始终作为最后分支**；
- 非 `default` 键应为字符串字面量（或标识符名），否则报 `JSM/001`；
- 值应为无参箭头函数，否则报 `JSM/001`；
- `subject` 表达式只求值一次，绑定到临时变量 `_subject$N`；整个展开使用箭头函数 IIFE 保持表达式位置合法；
- 若存在重复键，以源码中**最后一个**定义为准，并产生非致命警告 `JSM/003`；
- 若缺少 `default` 且无分支匹配，运行期抛出 `Error("no match")`。

**缓存：** 默认缓存。

**依赖：** 无。

---

### 2.3 `devOnly()` / `prodOnly()`

根据构建模式裁剪代码块。

**调用形式：** `devOnly(fn)` / `prodOnly(fn)`（`kind: "call"`）

**输入：** `CallMacroInput`，`arguments[0]` 必须是无参箭头函数。

**展开示例（mode = "production"）：**

```js
// 输入
const log = devOnly(() => { console.log("debug"); });

// 输出
const log = undefined;
```

**规则：**

- `devOnly` 在 `mode === "development"` 时展开为 `fn()` 调用，否则替换为 `undefined`；
- `prodOnly` 反之：`mode === "production"` 时展开为 `fn()` 调用，否则替换为 `undefined`；
- 返回值始终是表达式，不删除语句；未使用的值由下游压缩器/优化器处理；
- 若 `arguments[0]` 不是无参箭头函数，报 `JSM/001`；
- 函数体中的自由变量保持原有词法作用域绑定。

**缓存：** 默认缓存。

**依赖：** 读取 `ctx.config.mode`（编译配置），参与缓存键。

---

## 3. V0.2：模板与 DSL

### 3.1 `html` / `css`（Tagged Template）

对 Tagged Template 进行编译期解析与静态检查。

**调用形式：**

```js
html`<section><h1>${title}</h1></section>`
css`.card { color: ${color}; }`
```

`kind: "tagged"`，接收 `TaggedMacroInput` 的 `quasis` 与 `expressions`。文档中不提供运行时函数签名；它们是编译期标签。

**展开示例：**

```js
// 输入
const view = html`<section><h1>${title}</h1></section>`;

// 输出（示例，实际由 html 宏实现决定）
const view = `<section><h1>${title}</h1></section>`;
```

**规则：**

- 静态片段在编译期解析，语法错误报 `JSM/002`；
- 插值节点保持 AST 形式，由宏决定参数化方式（如 HTML 转义、CSS 变量占位）；
- 输出通常为模板字面量或拼接表达式，必须是 `Expression`；
- 宏可自行决定是否对输出做压缩（去除空白、注释等）；
- 不执行任何模板字符串拼接或运行时求值。

**缓存：** 默认缓存。

**依赖：** 无；若宏读取外部模板文件，须在 `dependencies.files` 声明。

---

### 3.2 `sql`（Tagged Template）

对 SQL Tagged Template 进行编译期解析、参数化与插值边界校验。

**调用形式：** `sql\`SELECT id FROM users WHERE id = ${userId}\``（`kind: "tagged"`）

**展开示例：**

```js
// 输入
const q = sql`SELECT id FROM users WHERE id = ${userId}`;

// 输出
const q = { text: "SELECT id FROM users WHERE id = $1", values: [userId] };
```

**规则：**

- 静态 SQL 片段在编译期解析，语法错误报 `JSM/002`；
- 插值位置生成参数化占位符（如 `$1`、`?`），插值表达式收集到 `values` 数组；
- 只允许插值出现在值表达式位置；若插值位于关键字、标识符、表名或列名等语法位置，报 `JSM/004`（基于 SQL 词法/语法位置判定，不需要数据库 schema）；
- 输出为对象字面量 `{ text, values }`，由用户自行交给数据库驱动；
- 方言通过宏配置 `options.dialect` 提供（如 `postgres` / `mysql`），未知方言在配置加载时报 `JS0016`。

**缓存：** 默认缓存。

**依赖：** 无；若宏读取数据库 schema 文件，须在 `dependencies.files` 声明。

---

## 4. V1.0：工程元数据

跨文件宏采用两段式：`onProgramStart` 在 `collect` 阶段扫描并把结果写入 `ctx.state`；调用点的 `expand()` 在 `transform` 阶段读取状态并返回 AST。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6.1。

### 4.1 `routes()`

根据项目文件结构在编译期生成静态路由表。

**调用形式：** `routes(pattern?)`（`kind: "call"`，`phase: "collect"`）

**示例：**

```js
// 输入
const routeTable = routes("src/pages/**/*.jsx");

// 输出（示例）
const routeTable = {
  "/": "./src/pages/index.jsx",
  "/about": "./src/pages/about.jsx",
  "/user/[id]": "./src/pages/user/[id].jsx",
};
```

**规则：**

- 在 `collect` 阶段的 `onProgramStart` 中通过 `ctx.source.listFiles` 扫描文件系统，将结果写入本宏命名空间的共享状态；
- 生成的路由表在 `transform` 阶段作为静态对象内联；
- 扫描结果影响输出时，必须在 `dependencies.files` 声明对应 glob，或设置 `cache: false`；Core 不自动记录读取；
- 调用参数 `pattern` 必须是字符串字面量，否则报 `JSM/001`。

**缓存：** 默认缓存；扫描结果无法用 `dependencies.files` 声明时设置 `cache: false`。

**依赖：** 扫描得到的文件集合按缓存规则声明（`dependencies.files`）或关闭缓存；文件变化使相关文件的文件编译缓存失效。

---

### 4.2 `glob()`

返回匹配 glob 模式的文件路径数组。

**调用形式：** `glob(pattern)`（`kind: "call"`，`phase: "collect"`，两段式同 `routes`）

**输入：** `CallMacroInput`，`arguments[0]` 应为字符串字面量。

**展开示例：**

```js
// 输入
const files = glob("src/components/**/*.jsx");

// 输出
const files = [
  "src/components/Button.jsx",
  "src/components/Input.jsx",
];
```

**规则：**

- 模式必须为字符串字面量，否则报 `JSM/001`；
- 扫描结果排序后作为字符串数组内联；
- 扫描通过 `ctx.source.listFiles` 进行；扫描结果影响输出时，必须在 `dependencies.files` 声明对应 glob，或设置 `cache: false`；
- 依赖声明同 `routes()`。

**缓存：** 默认缓存；扫描结果无法用 `dependencies.files` 声明时设置 `cache: false`。

**依赖：** 同 `routes()`：声明 `dependencies.files`，或设置 `cache: false`。

---

### 4.3 `registry()`

根据项目中特定文件生成模块注册表。

**调用形式：** `registry(options?)`（`kind: "call"`，`phase: "collect"`）

`options` 是**调用参数对象**（不是宏配置 `options`），字段由宏自身用 `JSM/001` 校验。

**示例：**

```js
// 输入
const reg = registry({ pattern: "src/modules/**/*.js", exportName: "default" });

// 输出（默认使用动态 import，兼容 ESM / 打包器）
const reg = {
  auth: () => import("./src/modules/auth.js").then((m) => m.default),
  profile: () => import("./src/modules/profile.js").then((m) => m.default),
};
```

**规则：**

- 扫描范围、导出名等通过调用参数传入，类型错误报 `JSM/001`；
- 默认生成动态 `import()` 映射；若 `options.output === "static"` 可生成静态 import 映射（映射函数返回已加载模块值），由宏实现决定；
- 路径相对调用文件所在目录解析，并归一化为相对路径；
- 扫描通过 `ctx.source` 进行；扫描结果影响输出时，必须在 `dependencies.files` 声明对应 glob，或设置 `cache: false`。

**缓存：** 默认缓存；扫描结果无法用 `dependencies.files` 声明时设置 `cache: false`。

**依赖：** 扫描得到的文件集合按 `routes()` 的规则声明或关闭缓存。

---

## 5. 不应过早投入的宏

| 宏 | 原因 |
| --- | --- |
| `minify()` | 交给成熟压缩器（terser / esbuild / swc） |
| `inline()` / `unroll()` | 需复杂语义分析，收益不确定，易破坏语义 |
| `optimize()` | 定位为用户可扩展的 AST 变换入口，不承诺取代现有优化器 |
| `schema()` / `serialize()` | 原类型驱动宏，JS-only 作用域下无法读取类型信息，已移除 |

---

## 6. 内置宏注册方式

官方宏包以 npm 包形式发布，`package.json#jsmacro` 清单示例：

```json
{
  "name": "@jsmacro/macros",
  "version": "1.0.0",
  "main": "./index.js",
  "jsmacro": {
    "entry": "./index.js",
    "exports": {
      "json": { "kind": "call", "file": "./macros/json.macro.js" },
      "match": { "kind": "call", "file": "./macros/match.macro.js" },
      "devOnly": { "kind": "call", "file": "./macros/devOnly.macro.js" },
      "prodOnly": { "kind": "call", "file": "./macros/prodOnly.macro.js" },
      "html": { "kind": "tagged", "file": "./macros/html.macro.js" },
      "css": { "kind": "tagged", "file": "./macros/css.macro.js" },
      "sql": { "kind": "tagged", "file": "./macros/sql.macro.js" },
      "routes": { "kind": "call", "file": "./macros/routes.macro.js", "phase": "collect" },
      "glob": { "kind": "call", "file": "./macros/glob.macro.js", "phase": "collect" },
      "registry": { "kind": "call", "file": "./macros/registry.macro.js", "phase": "collect" }
    },
    "compat": ">=1.0.0 <2.0.0",
    "diagnosticPrefix": "JSM"
  }
}
```

用户使用时，在配置中导入宏实现：

```js
import { defineConfig } from "jsmacro";
import { json, match, html, sql, routes } from "@jsmacro/macros";

export default defineConfig({
  macros: { json, match, html, sql, routes },
});
```

应用源码仍从 `jsmacro` 导入这些宏：

```js
import { json, match, html, sql, routes } from "jsmacro";
```

---

## 7. 与第三方宏的关系

- 内置宏属于 `@jsmacro/macros` 官方包，与 Core 分离发布；
- 通过 `config.macros` 注册的项目/第三方宏可与内置宏同名覆盖（优先级最高），但产生 `JS0011` 警告；
- 两个非内置第三方宏之间同名冲突一律报 `JS0010`；
- 内置宏与第三方宏共享同一注册、展开、诊断流程，无特殊待遇。
