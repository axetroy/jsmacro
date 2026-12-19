# 04 · 宏导入模型（Macro Import）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 统一导入体验

用户始终从 `jsmacro` 导入宏，写法是合法 JavaScript（TS 项目先 transpile，见 [vision.md §1.1](../00-overview/vision.md#11-typescript-用户路径)）：

```js
import { optimize, html, match } from "jsmacro";

const result = optimize(1 + 2 * 3);
const view = html`<section><h1>Hello</h1></section>`;
const label = match(status, { Ready: () => "ready", default: () => "unknown" });
```

JSMacro 不要求原生 Parser、IDE、Linter 或 Formatter 认识任何新的宏 token。宏语义来自**编译器解析导入后得到的符号绑定与宏注册元信息**。

## 2. 虚拟导出空间（Virtual Export Space）

用户宏**不真正修改** `node_modules/jsmacro` 的 npm 包导出。编译器在编译期合并出虚拟导出集合：

| 来源 | 提供内容 |
| --- | --- |
| 核心包 | `defineMacro`、`defineConfig` 等**编译期基础 API**（不存在运行时导出） |
| 项目配置 | `jsmacro.config.js` 中注册的本地宏 |
| 第三方宏包 | 包元信息声明的宏入口与导出名 |
| 官方内置宏 | `@jsmacro/macros` 声明的基础宏（如 `json`、`match`、`devOnly`） |

```js
// jsmacro.config.js
import { defineConfig } from "jsmacro";
import { optimize } from "./macros/optimize.macro.js";

export default defineConfig({
  macros: { optimize },
});
```

```js
// 应用代码
import { optimize } from "jsmacro";
const value = optimize(1 + 2 * 3);
```

配置解析后，`optimize` 被解析为注册宏而非运行时函数。展开完成后，对应导入绑定从运行时代码中移除；若同一导入还包含真实运行时导出，则按实际引用拆分处理（见第 5 节）。

### 2.1 模块解析算法（ADR-001 冻结）

编译器对 `import ... from "jsmacro"` 使用如下确定性流程：

1. **识别 specifier**：仅精确匹配 `"jsmacro"`（以及配置中声明的别名，如 `"@app/macros"`）的导入进入宏解析路径；其它 specifier 按普通模块处理。
2. **读取虚拟导出表**：由 Macro Registry 提供 `exportName → MacroIdentity` 的只读映射。
3. **绑定符号**：为每个 import specifier 建立 `LocalBinding { localName, exportName, macroId }`。`import * as m` 的属性访问经同一映射解析。
4. **识别调用**：在 AST 中，仅当调用 callee / tag 能追溯到上述 `LocalBinding`，且该引用未被局部声明或参数遮蔽时，才视为宏调用。
5. **消除**：展开后按实际引用重写 import 语句（第 5 节）。

**CommonJS 支持**：在 `.cjs` 文件中，静态形式 `const { optimize, match } = require("jsmacro")` 走同一绑定流程；解构必须为简单标识符，动态 require 或计算属性报 `JS0013`。`jsmacro` 不提供运行时导出，所有导出仅在编译期存在。

JSMacro 不生成任何声明文件：`jsmacro` 的虚拟导出只存在于编译期，由配置与注册表决定执行。项目若使用 TypeScript，TS 类型检查在 transpile 阶段由用户工具完成（见 [../00-overview/vision.md](../00-overview/vision.md) §1.1）。

### 2.2 其它导入/导出形式（冻结）

§2.1 的绑定流程只覆盖静态 `import ... from`。其余形式按下列规则处理，避免产出引用了不存在运行时导出的坏代码：

| 形式 | 处理 | 诊断 |
| --- | --- | --- |
| `export { optimize } from "jsmacro"` | 不支持 | `JS0013` |
| `export * from "jsmacro"` | 不支持 | `JS0013` |
| `export * as ns from "jsmacro"` | 不支持 | `JS0013` |
| `import("jsmacro")` | 不支持 | `JS0013` |
| 动态 `require("jsmacro")` / 非简单解构 `require` | 不支持 | `JS0013` |
| `const { optimize } = require("jsmacro")`（`.cjs` 静态解构） | 支持，走同一绑定流程 | — |

替代方案：需再导出宏时，应在项目中显式注册一个包装宏，再导出该包装宏，而不是转发 `jsmacro` 的虚拟导出：

```js
// macros/wrapper.macro.js
export const myMacro = defineMacro({
  id: "my-app/wrapper",
  kind: "call",
  async expand(ctx, input) { return ctx.invoke("my-app/original", input); },
});
```

### 2.3 命名空间与宏选项（冻结）

配置的 `macros` 支持嵌套命名空间与每宏选项（类型 `MacrosConfig` 见 [../05-reference/api-types.md](../05-reference/api-types.md) §7）：

```js
macros: {
  html: { html, css },                                   // 分组，导出名 html / css
  sql: { macro: sql, options: { dialect: "postgres" } },  // 带选项
}
```

用户源码仍从 `jsmacro` 导入最终可见名称：

```js
import { html, css, sql } from "jsmacro";
```

解析规则：

1. 展平 `MacrosConfig` 得到 `(exportName, MacroIdentity, options)` 三元组；同一导出名被不同身份占用报 `JS0010`。
2. 对当前层的每个条目按键值形态判定：
   - 值为宏定义（`defineMacro()` 的返回值，含 `expand`）：键即导出名；
   - 值为注册对象：仅含 `macro` 与可选的 `options` 两个键，且 `macro` 是宏定义：键即导出名，`options` 为该宏选项；
   - 值为其它对象：视为分组对象，递归展平；分组键不进入导出名，最内层叶键为导出名。
3. `macro` 与 `options` 在分组对象中是保留键，不应用作导出名；顶层的 `macros: { macro: myMacro }` 仍按第 2 条第一项判为导出名 `macro`。
4. `options` 在配置加载时由宏的 `OptionsSchema.parse()` 校验，非法值报 `JS0016`；结果写入只读 `ctx.config`，运行时不可修改；
5. `options` 参与文件编译缓存键的 `configHash`（见 [../03-tooling/caching.md](../03-tooling/caching.md) §2）；
6. 宏通过 `ctx.invoke()` 调用其它宏时沿用同一注册表（见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §5）。

## 3. 宏身份与冲突

**宏身份**由四元组唯一确定：

```ts
/**
 * 宏的唯一身份标识，由四元组确定。
 *
 * @remarks 用于宏注册、冲突检测、缓存键与诊断定位。
 * 同一导出名被不同 MacroIdentity 注册时报 `JS0010`。
 */
interface MacroIdentity {
  /** 来源包名：核心包为 "@jsmacro/core"，官方内置宏为 "@jsmacro/macros"；项目本地宏为项目 `package.json#name`（缺失时为 "<project>"）。 */
  package: string;
  /** 宏的导出名，即用户在源码中从 "jsmacro" 导入的名称。 */
  name: string;
  /** 宏包的语义化版本；项目本地宏为项目 `package.json#version`（缺失时为 "0.0.0"）。 */
  version: string;
  /**
   * 注册表内唯一 ID。
   *
   * @remarks 缺省为 `${package}/${name}`；可手动指定以区分不同版本或来源。
   */
  id: string;
}
```

冲突规则（**强制，不得以加载顺序静默覆盖**）：

- 同一导出名被两个不同 `MacroIdentity` 注册时，配置解析阶段报错 `JS0010`。
- 支持显式别名与命名空间分组：`macros: { opt: optimize }`、`macros: { html: htmlMacro }`；用户源码仍从 `jsmacro` 导入最终可见名称。
- 普通运行时函数即使同名，也**不能仅凭名称**被误判为宏（必须由第 2.1 节的绑定流程确认）。
- 官方内置宏位于 `@jsmacro/macros`；通过 `config.macros` 注册的项目/第三方宏与其同名时可显式覆盖，但必须给出 `JS0011` 警告；两个非内置第三方宏包之间冲突一律报 `JS0010`。

## 4. 导入绑定追踪

编译器必须为每个导入绑定维护用途：

```ts
/**
 * 导入绑定的用途追踪，用于导入消除决策。
 *
 * @remarks 编译器必须为每个导入绑定维护用途，确保消除动作不会误删
 * 仍被运行时代码使用的绑定。
 */
interface ImportBinding {
  /** 本地绑定名。 */
  localName: string;
  /** 被导入的导出名。 */
  exportName: string;
  /** 导入来源："jsmacro" 或别名。 */
  source: "jsmacro" | string;
  /** 若解析为宏，对应的宏 ID。 */
  macroId?: string;
  /** 被真实运行时代码引用的次数。 */
  runtimeUsage: number;
  /** 被宏调用消费的次数。 */
  macroUsage: number;
  /** 绑定的源位置。 */
  span: SourceSpan;
}
```

## 5. 导入消除规则（冻结）

`jsmacro` 只有编译期导出，不存在运行时导出，因此应用源码中任何对 `jsmacro` 的运行时引用都是错误：

| 情况 | 处理 |
| --- | --- |
| 纯宏导入（`macroUsage > 0 && runtimeUsage === 0`） | 整条导入语句移除 |
| 仅运行时使用（`runtimeUsage > 0 && macroUsage === 0`） | 报 `JS0012`（`jsmacro` 无运行时导出） |
| 混合使用（两者都 > 0） | 报 `JS0012`（宏不能被当作运行时值使用；配置/宏文件除外） |
| 未解析的导出名 | 报 `JS0012` 宏解析诊断 |
| `import * as ns` | 宏属性访问在展开后被重写；纯宏 namespace 导入后移除整条；若存在运行时属性访问则报 `JS0012` |

**注意**：不能仅凭名字消除导入。消除动作发生在 AST Validation 阶段之后，确保所有用途统计完整。`defineConfig` / `defineMacro` 只在配置文件和宏模块中作为编译期 API 使用。

### 5.1 宏生成节点中的导入（冻结）

宏可以在输出 AST 中生成 `import` 声明，必须遵循：

1. 生成节点的 `origin` 必须为 `{ kind: "synthetic", macroId }`，并携带有效 `span`；
2. 若生成的是 `import ... from "jsmacro"`，必须走 §2.1 同一套虚拟导出解析，建立新的 `ImportBinding` 后再参与用途统计；
3. 绑定表必须在**导入消除之前**完成注册，否则消除算法可能误删生成导入；
4. 生成导入引入的宏调用由 Expander 重新发现并展开（携带当前展开链，见 [../02-compiler/pipeline.md](../02-compiler/pipeline.md) §2）；
5. 宏**不得**生成指向自身且输入不变的 `jsmacro` 导入——那会构成循环，由 `JS0100` 阻断；
6. 纯运行时模块导入可正常生成，但必须计入文件编译缓存键（见 [../03-tooling/caching.md](../03-tooling/caching.md) §2）。

## 6. 示例：导入消除

```js
// 输入
import { optimize, defineConfig } from "jsmacro";
const n = optimize(1 + 2);
const cfg = defineConfig({ macros: {} });
```

```js
// 诊断：JS0012 —— defineConfig 是编译期 API，不能出现在应用源码的运行时值位置
// 若把 defineConfig 移到 jsmacro.config.js，则应用源码只保留：
import { optimize } from "jsmacro";
const n = optimize(1 + 2);

// 输出
const n = 3;
```
