# 20 · 多入口与代码分割（Multi-Entry）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 在**多入口构建**与**代码分割**场景下的行为，包括宏缓存共享、宏生成代码的边界处理、动态导入支持等。

---

## 1. 多入口构建

多入口构建是指单个构建过程包含多个入口文件（例如页面 A、页面 B、公共库等）。

```
入口 A ──> 宏 M1 ──> 产出 A.js
入口 B ──> 宏 M1 ──> 产出 B.js
入口 C ──> 宏 M2 ──> 产出 C.js
```

### 1.1 文件编译缓存跨入口共享

V1 只提供文件编译缓存（见 [caching.md](./caching.md)、ADR-021），不提供宏展开缓存与宏模块缓存。

| 缓存层 | 跨入口共享 | 说明 |
| --- | --- | --- |
| 文件编译缓存 | 条件共享 | 仅当源文件内容、`configHash`（含匹配到的入口配置）与 `registryHash` 均相同时共享；否则按入口配置分别缓存 |

**共享规则（冻结）**：
- 文件缓存键包含 `filePath`、`sourceHash`、`configHash`、`registryHash`、`dependencies`、`stateHash`、`macroExtra` 与 `version`（见 [caching.md](./caching.md) §2）；
- 同一个源文件在多个入口中被编译时，若文件内容与匹配到的入口配置相同，则缓存命中，不重复展开；
- 缓存命中后直接复用上次的输出 JS、Source Map 与 artifacts，不再执行该文件的宏展开。
- 文件缓存键只统计展开前发现的静态调用；展开中生成调用或 `ctx.invoke()` 的规则见 [caching.md](./caching.md) §2.1（ADR-022）。

### 1.2 入口级宏配置

不同入口可以使用不同的宏配置：

```js
// jsmacro.config.js
export default defineConfig({
  mode: "production",
  macros: {
    // 全局宏
    json: jsonMacro,
    match: matchMacro,
  },
  // 按源文件模式覆盖宏配置（Core 与 Adapter 共同使用）
  entryOverrides: {
    "src/admin/**": {
      macros: { adminMacro: adminMacro },
    },
    "src/public/**": {
      macros: { publicMacro: publicMacro },
    },
  },
});
```

**入口级配置规则**：
- 入口级配置覆盖全局配置的同名宏；
- 入口级配置变更导致相关入口的文件编译缓存失效；
- 未匹配任何入口模式的文件使用全局配置。

---

## 2. 代码分割与宏生成代码

代码分割（Code Splitting）由下游打包器完成；JSMacro 只输出标准 JS 与 Source Map，不生成 chunk。

### 2.1 宏生成代码在代码分割中的边界

| 场景 | 处理方式 |
| --- | --- |
| 宏生成的代码仅在单个入口使用 | 由下游打包器包含在该入口的 chunk 中 |
| 宏生成的代码在多个入口中重复出现 | 由下游打包器按其规则提取公共 chunk |
| 宏生成动态 `import()` | 下游打包器形成独立的动态 chunk，按需加载 |
| 宏生成的产物文件（Artifact） | 不参与代码分割，直接输出到指定路径 |

### 2.2 示例

```text
构建前：
  入口 A: import { json } from "jsmacro" → json({...})
  入口 B: import { json } from "jsmacro" → json({...})

JSMacro 输出（每个文件独立）：
  A.js: 入口 A 的业务代码 + json 展开结果
  B.js: 入口 B 的业务代码 + json 展开结果

下游打包器输出（代码分割后）：
  由打包器决定是否提取公共 chunk 与如何映射 Source Map。
```

**边界规则**：
- 宏生成的代码包含宏调用位置的 Source Map 信息；代码分割后的 Source Map 由下游打包器链式合成；
- JSMacro 不做跨入口公共 chunk 提取或去重，这属于打包器职责。

---

## 3. 动态导入（Dynamic Import）

宏可以在生成的代码中使用 `import()` 进行动态加载：

```js
// 宏定义
export const lazyLoad = defineMacro({
  kind: "call",
  async expand(ctx, input) {
    return ctx.ast.import(ctx.ast.literal("./module.js"));
  },
});
```

### 3.1 动态导入的宏处理规则

| 规则 | 说明 |
| --- | --- |
| 宏生成的 `import()` | 由下游打包器按其规则形成独立的动态 chunk，按需加载 |
| 动态导入的目标模块 | 由下游打包器参与构建图分析并包含在构建产物中 |
| 动态导入的 Source Map | 指向动态导入的调用位置 |
| 宏生成的 `import()` 中的宏调用 | 递归展开，直至不再产生新的宏调用 |

### 3.2 动态导入的缓存

动态导入的模块与静态导入模块使用同一文件编译缓存：

- 动态导入的模块若包含宏调用，其编译结果按文件缓存；
- 多个入口动态导入同一模块且匹配到的配置相同，文件编译缓存命中；
- 动态导入模块的文件缓存键包含模块文件路径（`filePath`）与源文件内容 hash。

---

## 4. 多入口构建的缓存策略

### 4.1 文件缓存键中的入口分量

多入口构建的缓存键包含以下入口相关分量：

| 键分量 | 说明 |
| --- | --- |
| `configHash`（含入口配置） | 该源文件匹配到的入口级宏配置（`entryOverrides`）与全局配置的 hash |
| `registryHash` | 宏实现、依赖闭包、宏包版本、插件与锁文件 hash |

`entryPoint` 只影响打包器的 chunk 划分，不影响单文件编译结果，因此不进入文件编译缓存键。

**缓存命中条件（多入口）**：
- 同一源文件在不同入口中被编译时，若源文件内容、匹配到的入口配置与 `registryHash` 均相同，则文件编译缓存命中；
- 文件缓存键只统计展开前的静态调用；非静态缓存敏感调用使该文件不写入缓存（ADR-022，见 [caching.md](./caching.md) §2.1）；
- 不提供跨入口共享的宏展开缓存（ADR-021）。

### 4.2 增量构建与多入口

| 变更场景 | 受影响范围 |
| --- | --- |
| 单个入口文件变更 | 仅该入口相关文件重新编译 |
| 共享宏模块变更 | 所有使用该宏的入口相关文件重新编译 |
| 入口配置变更 | 该入口下所有文件重新编译 |
| 全局配置变更 | 所有入口所有文件重新编译 |

---

## 5. 构建工具集成示例

### 5.1 Vite 多入口

```js
// vite.config.js
import { defineConfig } from "vite";
import jsmacro from "@jsmacro/adapter-vite";

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: "./src/main.js",
        admin: "./src/admin.js",
        public: "./src/public.js",
      },
    },
  },
  plugins: [
    jsmacro({
      configFile: "./jsmacro.config.js",
      // 多入口下，文件编译缓存按相同文件与配置共享
    }),
  ],
});
```

### 5.2 Rollup 多入口

```js
// rollup.config.js
import jsmacro from "@jsmacro/adapter-rollup";

export default {
  input: {
    main: "./src/main.js",
    admin: "./src/admin.js",
  },
  plugins: [
    jsmacro({
      configFile: "./jsmacro.config.js",
    }),
  ],
};
```

### 5.3 Webpack 多入口

```js
// webpack.config.js
const JSMacroPlugin = require("@jsmacro/adapter-webpack");

module.exports = {
  entry: {
    main: "./src/main.js",
    admin: "./src/admin.js",
  },
  plugins: [
    new JSMacroPlugin({ configFile: "./jsmacro.config.js" }),
  ],
};
```

---

## 6. 限制与已知问题

| 限制 | 说明 | 备注 |
| --- | --- | --- |
| 宏跨入口共享运行时状态 | 仅编译期 `ctx.state` / `ctx.meta` 在单次构建内共享；产物运行时不自带共享状态 | 需跨入口共享时由应用代码或产物文件实现 |
| 动态导入的文件缓存 | 动态导入模块与静态导入共享文件编译缓存 | 首次加载可能有延迟 |
| 代码分割后的 Source Map | 代码分割可能导致 Source Map 映射复杂化 | 建议启用 Source Map 链式合成 |
| 展开中生成调用或 `ctx.invoke()` 缓存敏感宏 | 该文件不写入文件编译缓存 | 避免此类组合或改为静态调用（ADR-022，见 caching.md §2.1） |
