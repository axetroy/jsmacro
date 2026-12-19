# 24 · 宏包版本解析与钻石依赖（Package Dependency）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 宏包之间的**版本解析**与**钻石依赖处理**机制，确保多宏包共存时的版本兼容与构建确定性。

---

## 1. 宏包版本声明

宏包在 `package.json` 中声明与 JSMacro Core 的兼容范围：

```json
{
  "name": "@scope/my-macros",
  "version": "1.2.0",
  "jsmacro": {
    "compat": ">=1.0.0 <2.0.0",
    "entry": "./index.js"
  }
}
```

### 1.1 `compat` 字段

| 字段 | 含义 | 示例 |
| --- | --- | --- |
| `compat` | 兼容的 JSMacro Core 版本范围（semver） | `">=1.0.0 <2.0.0"` |

**版本匹配规则（冻结）**：
- 使用 semver 范围匹配；
- 当前 Core 版本不在兼容范围内时，报 `JS0800` 并阻止该宏包注册；
- 预发布版本（如 `1.0.0-beta.1`）默认不匹配 `>=1.0.0`，需显式包含；
- 空 `compat` 字段表示兼容所有版本，不推荐用于生产环境。

---

## 2. 宏包间依赖关系

宏包可以声明对其他宏包的依赖，用于宏包间的代码复用与扩展：

```json
{
  "name": "@scope/ui-macros",
  "version": "2.0.0",
  "jsmacro": {
    "compat": ">=1.0.0 <2.0.0",
    "entry": "./index.js",
    "dependencies": {
      "macros": ["@scope/base-macros@^1.0.0"]
    }
  }
}
```

### 2.1 宏包依赖字段

| 字段 | 含义 |
| --- | --- |
| `jsmacro.dependencies.macros` | 依赖的其他宏包及其版本范围 |
| `jsmacro.dependencies.files` | 依赖的本地文件（进入缓存键） |
| `jsmacro.dependencies.env` | 依赖的环境变量（进入缓存键） |

### 2.2 宏包依赖解析

宏包依赖在构建开始时解析：

1. 读取所有宏包的 `package.json#jsmacro.compat` 与 `dependencies.macros`；
2. 构建宏包依赖图；
3. 检查版本冲突；
4. 如果无冲突，按拓扑顺序注册宏包；
5. 如果有冲突，报 `JS0800` 并列出冲突详情。

---

## 3. 钻石依赖处理（Diamond Dependency）

钻石依赖是指：宏包 A 和宏包 B 都依赖宏包 C 的不同版本，而主项目同时依赖 A 和 B。

```
主项目
├── 宏包 A (@scope/a@1.0.0)
│   └── 依赖 宏包 C (@scope/c@1.0.0)
└── 宏包 B (@scope/b@2.0.0)
    └── 依赖 宏包 C (@scope/c@2.0.0)
```

### 3.1 钻石依赖检测

JSMacro 在构建开始时检测钻石依赖：

```ts
function detectDiamondDependency(packages: MacroPackage[]): DiamondConflict[] {
  const conflicts = [];
  const packageVersions = new Map<string, Set<string>>();

  // 收集每个宏包被不同已安装版本依赖的情况；
  // dep 的实际安装版本由 Node 模块解析与锁文件确定，不是直接比较 semver 范围字符串
  for (const pkg of packages) {
    for (const dep of pkg.jsmacro.dependencies?.macros ?? []) {
      const { name: depName, version: depVersion } = resolveInstalledDep(dep);
      if (!packageVersions.has(depName)) {
        packageVersions.set(depName, new Set());
      }
      packageVersions.get(depName)!.add(depVersion);
    }
  }

  // 发现同一宏包有多个版本被依赖
  for (const [name, versions] of packageVersions) {
    if (versions.size > 1) {
      conflicts.push({ name, versions: Array.from(versions) });
    }
  }

  return conflicts;
}
```

检测以实际安装版本为准：semver 范围重叠但解析到同一版本时不构成钻石依赖。

### 3.2 钻石依赖解决策略

| 策略 | 行为 | 适用场景 |
| --- | --- | --- |
| `fail`（默认） | 检测到钻石依赖时报 `JS0802`，阻止构建 | 生产环境，要求严格版本一致 |
| `highest` | 使用最高版本，其他版本的宏包可能行为异常 | 开发环境，可容忍轻微不一致 |
| `isolate` | 为不同版本的宏包创建隔离的注册空间 | 宏包之间无交互，可安全并存 |

**配置示例（jsmacro.config.js）**：

```js
export default defineConfig({
  macros: { ... },
  packageDependencyStrategy: "fail", // 或 "highest" / "isolate"
});
```

### 3.3 隔离模式（isolate）

在 `isolate` 模式下：

- 同一宏包的不同版本被视为不同的宏包身份；
- 宏包 A 依赖的 C@1.0 和宏包 B 依赖的 C@2.0 分别注册；
- 宏包 A 调用 C@1.0 的宏，宏包 B 调用 C@2.0 的宏，互不影响；
- 如果宏包 A 和宏包 B 都导出同名宏到 `jsmacro` 虚拟导出空间，报 `JS0010`（导出名冲突）。

---

## 4. 宏包版本锁定

为确保构建可复现，建议在项目中锁定宏包版本：

```json
{
  "dependencies": {
    "@scope/my-macros": "1.2.0"
  }
}
```

**锁定规则（冻结）**：
- 项目锁文件（`package-lock.json` / `pnpm-lock.yaml` / `yarn.lock`）中记录宏包精确版本；
- 构建时检查安装的宏包版本是否与锁文件一致；
- 不一致时报 `JS0800`，拒绝构建；
- 宏包的 `compat` 字段必须与当前 JSMacro Core 版本兼容。

---

## 5. 宏包间宏调用

宏包之间可以通过虚拟导出空间相互调用：

```js
// 宏包 A (@scope/base-macros)
export const baseMacro = defineMacro({
  id: "base-macros/base",
  kind: "call",
  async expand(ctx, input) { ... }
});

// 宏包 B (@scope/ui-macros)，依赖 @scope/base-macros
export const uiMacro = defineMacro({
  id: "ui-macros/ui",
  kind: "call",
  async expand(ctx, input) {
    // 通过 ctx.invoke 异步调用基础宏
    return ctx.invoke("base-macros/base", input);
  },
});
```

**跨宏包调用规则**：
1. 被调用的宏必须在注册表中存在；
2. 调用方宏包必须在 `dependencies.macros` 中声明对被调用宏包的依赖；
3. 调用通过 `ctx.invoke()` 进行，继承展开链与 Validation 检查；
4. 跨宏包调用时，被调用宏的实现与本地依赖闭包进入 `registryHash`，影响使用该宏的文件编译缓存。

---

## 6. 版本冲突诊断

| 码 | 含义 | 快速修复 |
| --- | --- | --- |
| `JS0800` | 宏包版本不兼容 | 检查 `compat` 字段与 Core 版本，或升级/降级宏包 |
| `JS0802` | 钻石依赖冲突 | 配置 `packageDependencyStrategy`，或统一宏包版本 |
| `JS0803` | 宏包循环依赖 | 检查宏包间依赖图，消除循环 |

**JS0802 示例**：
```text
JS0802 [error] 钻石依赖冲突：宏包 @scope/c
  版本 1.0.0 被 @scope/a@1.0.0 依赖
  版本 2.0.0 被 @scope/b@2.0.0 依赖
  建议：统一 @scope/c 版本，或配置 packageDependencyStrategy: "isolate"
```
