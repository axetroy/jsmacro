# 18 · 配置规范（Configuration）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 配置文件

项目配置使用 **`jsmacro.config.js`**（也支持 `.mjs`）。`defineConfig()` 提供基本提示；配置对象本身必须是静态可分析的字面量对象。配置文件会导入宏/插件模块，这些模块的顶层代码在配置加载时于当前 Node 进程内执行，属于构建期可信代码（见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §1）。

```js
import { defineConfig } from "jsmacro";
import { match, devOnly, html, sql, routes } from "@jsmacro/macros";
import { myCompilerPlugin } from "./plugins/my-compiler-plugin.js";

export default defineConfig({
  mode: "development",              // devOnly()/prodOnly() 依据此项工作
  plugins: [myCompilerPlugin],      // 可选：自定义 kind/hook/evaluator
  macros: {
    match,
    devOnly,
    html,
    sql: { macro: sql, options: { dialect: "postgres" } }, // 每宏选项
    routes,                         // phase: "collect" 的跨文件宏
  },
  aliases: ["@app/macros"],
  parser: {
    adapter: "@jsmacro/parser-estree",
    plugins: ["jsx"],
  },
  cache: {
    enabled: true,
    dir: "./node_modules/.cache/jsmacro",
  },
  sourcemap: true,
  output: {
    target: "es2022",
  },
  diagnostics: {
    max: 100,
    format: "codeframe",
  },
  packageDependencyStrategy: "fail",
  debug: {
    enabled: false,
    level: "normal",
  },
});
```

> JSMacro 只处理 JavaScript。TypeScript 项目必须先 transpile（见 [../00-overview/vision.md](../00-overview/vision.md) §1.1）。配置中不存在 `types` / `preserveTypeScript` 等类型相关字段，也不存在 `runtime` 限制配置：宏在当前 Node 进程中运行，不设超时、内存、并发等限制。

## 2. 完整 Schema（冻结）

```ts
/**
 * 项目配置根类型。
 *
 * @remarks 配置必须是静态可分析的 `defineConfig({ ... })` 字面量对象。
 */
interface JSMacroConfig {
  /**
   * 宏注册表；可嵌套为命名空间，并可附带每宏选项。缺省为 `{}`。
   *
   * @example `{ html: { html, css }, sql: { macro: sql, options: { dialect: "pg" } } }`
   */
  macros?: MacrosConfig;

  /**
   * 编译器插件列表。
   *
   * @remarks 与构建工具插件、Parser 语法插件区分；按数组顺序注册。
   */
  plugins?: CompilerPlugin[];

  /**
   * 构建模式。
   *
   * @remarks 默认 `"production"`，可由 CLI `--mode` 覆盖；
   * `devOnly()` / `prodOnly()` 读取 `ctx.config.mode`。参与缓存键。
   */
  mode?: "development" | "production" | (string & {});

  /** 除 `"jsmacro"` 外额外纳入宏解析的 specifier。 */
  aliases?: string[];

  /** Parser 适配器配置。 */
  parser?: {
    /** 适配器包名，默认 `"@jsmacro/parser-estree"`。 */
    adapter?: string;
    /** 仅 JS 语法插件，如 `"jsx"`；不支持 TS 插件。 */
    plugins?: string[];
  };

  /**
   * 文件编译缓存设置（V1 唯一缓存层，见 [caching.md](./caching.md)）。
   *
   * @remarks 不提供压缩、容量上限、LRU 淘汰、预热或统计配置（ADR-021）。
   */
  cache?: {
    /** 是否启用，默认 `true`。 */
    enabled?: boolean;
    /** 缓存目录，默认 `node_modules/.cache/jsmacro`。 */
    dir?: string;
  };

  /** 是否输出 Source Map，默认 `true`。 */
  sourcemap?: boolean;

  /** 输出设置。 */
  output?: {
    /** 目标语法版本，默认 `"es2022"`。 */
    target?: string;
  };

  /** 诊断设置。 */
  diagnostics?: {
    /** 单文件诊断上限，默认 `100`。 */
    max?: number;
    /** 输出格式，默认 `"codeframe"`。 */
    format?: "codeframe" | "json" | "unix";
  };

  /** 按源文件路径 glob 覆盖宏配置。 */
  entryOverrides?: Record<string, {
    macros?: MacrosConfig;
  }>;

  /** 宏包钻石依赖处理策略，默认 `"fail"`；见 [package-dependency.md](./package-dependency.md)。 */
  packageDependencyStrategy?: "fail" | "highest" | "isolate";

  /** 调试器设置；见 [../04-quality/debugger-protocol.md](../04-quality/debugger-protocol.md)。 */
  debug?: {
    /** 是否启用调试模式，默认 `false`。 */
    enabled?: boolean;
    /** 调试级别，默认 `"normal"`。 */
    level?: "normal" | "detailed";
    /** 是否记录展开链，默认 `true`。 */
    recordExpansionChain?: boolean;
    /** 是否保留中间 AST，默认 `false`。 */
    retainIntermediateAST?: boolean;
  };
}
```

公共类型 `MacrosConfig`、`CompilerPlugin` 定义于 [../05-reference/api-types.md](../05-reference/api-types.md) §7。

## 3. 默认值汇总

| 配置项 | 默认值 |
| --- | --- |
| `macros` | `{}` |
| `mode` | `"production"` |
| `plugins` | `[]` |
| `parser.adapter` | `"@jsmacro/parser-estree"` |
| `cache.enabled` | `true` |
| `sourcemap` | `true` |
| `output.target` | `"es2022"` |
| `diagnostics.max` | `100` |
| `packageDependencyStrategy` | `"fail"` |
| `debug.enabled` | `false` |

## 4. 配置解析规则

- 配置对象必须是**静态可分析**的字面量对象；被导入的宏/插件模块是构建期可信代码。
- 配置中的宏导入指向 `.macro.js` 模块或宏包入口；这些模块只在编译期加载，并在当前 Node 进程内直接执行。
- 配置解析阶段完成宏冲突检测（见 [../01-language/macro-import.md](../01-language/macro-import.md) 第 3 节）。
- 配置自身 hash 参与文件编译缓存键（见 [caching.md](./caching.md)）。
- 宏以构建进程权限运行，不存在能力授权、审计或强制签名校验步骤；外部输入依赖声明只影响缓存与可复现性（见 [caching.md](./caching.md)）。
- `plugins` 中的编译器插件按数组顺序注册 kind、node、evaluator 与钩子；同名重复报 `JS0015`（见 [../00-overview/extensibility.md](../00-overview/extensibility.md)）。此处的 `plugins` **不是**构建工具插件。
- `macros` 支持嵌套命名空间与 `{ macro, options }` 形式；`options` 由宏的 `OptionsSchema.parse()` 校验，非法值报 `JS0016`。
- `mode` 参与缓存键；`devOnly()` / `prodOnly()` 读取 `ctx.config.mode`。
- `entryOverrides` 按源文件路径 glob 匹配，匹配到的入口配置覆盖全局 `macros`（同名宏覆盖），并参与对应文件编译缓存键；详见 [multi-entry.md](./multi-entry.md)。
- `packageDependencyStrategy` 控制钻石依赖处理：`fail`（默认）/ `highest` / `isolate`；详见 [package-dependency.md](./package-dependency.md)。
- `debug` 仅在调试模式生效，不影响生产产物；详见 [../04-quality/debugger-protocol.md](../04-quality/debugger-protocol.md)。

## 5. 运行时依赖边界

- 最终应用**不依赖**宏 Runtime；宏代码只在编译期加载执行；
- Core、Runtime、Adapter 均为开发/构建依赖（`devDependencies`）；
- 宏导入编译后被消除；生成代码只依赖标准 JS 或用户显式使用的运行时库。

详见 [package-spec.md](./package-spec.md) 第 4 节。
