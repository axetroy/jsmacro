# 19 · 构建工具集成（Integrations）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 边界原则

Adapter 只负责把**模块与编译请求**交给 Compiler Core：

- 编译语义**不得**散落在各构建插件中；
- 所有 Adapter 复用同一 Core、同一 Macro Registry、同一诊断格式；
- Adapter 仅处理 `load` / `transform` 钩子、缓存接入、HMR 集成等宿主相关事务。

## 2. Vite Adapter

```js
// vite.config.js
import { defineConfig } from "vite";
import jsmacro from "@jsmacro/adapter-vite";

export default defineConfig({
  plugins: [
    jsmacro({
      configFile: "./jsmacro.config.js",
      include: ["**/*.{js,jsx}"],
      hmr: true,
    }),
  ],
});
```

- 通过 `transform` 钩子处理宏展开；输入始终是已 transpile 的 JS；
- 开发模式接入 Vite 模块图，宏配置/依赖变化时触发失效（见 [caching.md](./caching.md)）；
- 生成代码继续交给 Vite 的 esbuild 流程。

## 3. Rollup Adapter

```js
import jsmacro from "@jsmacro/adapter-rollup";

export default {
  plugins: [jsmacro({ configFile: "./jsmacro.config.js" })],
};
```

- `transform` 钩子处理宏；
- `resolveId` / `load` 处理 `jsmacro` 虚拟导出与模块解析（不生成声明文件）；
- 与 Rollup 缓存兼容，输出 Source Map 传递给 Rollup。

## 4. Webpack Adapter

```js
const JSMacroPlugin = require("@jsmacro/adapter-webpack");

module.exports = {
  plugins: [new JSMacroPlugin({ configFile: "./jsmacro.config.js" })],
};
```

- 以 loader + plugin 组合实现：loader 执行展开，plugin 注册虚拟模块与失效；
- 支持 `watch` 模式下按依赖失效；
- 输出 Source Map 接入 Webpack 的 devtool 链。

## 5. CLI

### 5.1 命令参考

| 命令 | 作用 | 主要参数 |
| --- | --- | --- |
| `jsmacro build` | 编译并输出产物 | `--config`、`--outDir`、`--mode`、`--resume`、`--checkpoint`、`--debug`、`--debug-level`、`--debug-server` |
| `jsmacro check` | 仅展开与诊断，不输出产物 | `--config` |
| `jsmacro --explain-macros` | 列出宏注册与识别结果（含身份、来源、绑定） | `--config` |
| `jsmacro --expand [file]` | 输出指定文件宏展开后的中间代码 | `--config` |
| `jsmacro --trace-macros` | 显示宏调用、耗时、展开链、缓存命中 | `--config` |
| `jsmacro --no-cache` | 禁用文件编译缓存以便排查 | `--config` |
| `jsmacro --diagnostics-format` | 切换诊断输出格式 | `codeframe` \| `json` \| `unix` |
| `jsmacro debug` | 连接调试服务（见 [debugger-protocol.md](../04-quality/debugger-protocol.md)） | `--port`、`--set-breakpoint`、`--step-*`、`--get-*` |

### 5.2 退出码

与 [partial-compilation.md](../02-compiler/partial-compilation.md) §5 一致：

| 退出码 | 含义 |
| --- | --- |
| 0 | 编译成功，无错误 |
| 1 | 存在错误级别诊断；成功文件产出，失败文件不产出 |
| 2 | 配置文件错误或缺失 |
| 3 | 宏 Runtime 异常（未捕获）；成功文件产出，失败文件不产出 |
| 4 | 内部错误（Bug） |

### 5.3 使用示例

```bash
# 基础构建
jsmacro build --config jsmacro.config.js --outDir dist

# 仅检查，不产出（适合 CI）
jsmacro check --config jsmacro.config.js

# 查看宏注册结果
jsmacro --explain-macros --config jsmacro.config.js

# 查看单个文件的展开输出
jsmacro --expand src/app.js --config jsmacro.config.js

# 追踪宏执行链
jsmacro --trace-macros --config jsmacro.config.js

# 禁用缓存重新编译
jsmacro build --config jsmacro.config.js --outDir dist --no-cache

# 以 JSON 格式输出诊断（适合 CI 集成）
jsmacro check --config jsmacro.config.js --diagnostics-format json
```

详见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md) 第 3 节。

## 6. Transpile-first 顺序（冻结）

JSMacro 只处理 JavaScript。TypeScript 项目必须先把 TS 转译为 JS，再交给 JSMacro：

```text
.ts / .tsx --tsc / esbuild / swc--> .js + map1 --jsmacro--> .js + map2 --bundler--> bundle
```

- 转译必须保留宏调用（call / tagged template）；泛型类型参数会在转译时被擦除，宏无法读取；
- 类型检查由 `tsc` 在转译阶段完成，JSMacro 不参与；
- Source Map 由工具链链式合成 `map1 + map2`；若无法合成，降级为粗粒度映射并给出诊断；
- Adapter 中 JSMacro 插件必须放在 TS 转译插件**之后**（Vite 可用 `enforce: "post"`，Rollup 靠插件顺序，Webpack 靠 loader 顺序）。

## 7. 编辑器集成（后续）

- 提供语言服务扩展：宏展开预览、虚拟导出跳转、Source Map 回跳；
- V0.1 不要求 IDE 感知宏 token——合法 JS 语法天然兼容现有工具；
- 类型提示由用户自己的 JS/TS 工具链负责，JSMacro 不生成声明文件。
