# 22 · 构建缓存序列化契约（Cache Serialization）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义**文件编译缓存**的序列化格式与损坏恢复机制。V1 只有这一层缓存（见 [../05-reference/decisions.md](../05-reference/decisions.md) ADR-021、ADR-022）；不包含宏展开缓存、宏模块缓存、压缩、容量上限、LRU 淘汰、预热或统计。

---

## 1. 文件缓存键序列化格式

文件缓存键（FileCacheKey，定义见 [caching.md](./caching.md) §2）的序列化必须满足：相同输入产生相同哈希，不同输入产生不同哈希，且结果稳定。

### 1.1 序列化规则（冻结）

| 规则 | 说明 |
| --- | --- |
| 字符串编码 | 所有字符串采用 UTF-8 编码 |
| null/undefined | `null` 序列化为 `null`，`undefined` 被省略 |
| 数组顺序固定 | 数组元素按出现顺序排列，不排序（除非语义要求无序） |
| 对象键固定 | 对象键按字母顺序排序 |
| 键哈希 | 稳定序列化结果经 SHA-256 得到 `keyHash`，用于缓存文件名 |

## 2. 缓存值序列化格式

### 2.1 缓存值结构

```ts
interface FileCacheEntry {
  /** 缓存格式版本，当前为 1。 */
  version: number;
  /** 源文件相对路径，用于排查。 */
  filePath: string;
  /** 输出内容 hash，用于快速比对与损坏检测。 */
  outputHash: string;
  /** 该文件最终输出的 JS 代码。 */
  code: string;
  /** Source Map 文本（可选）。 */
  sourceMap?: string;
  /** 该文件宏展开产生的 artifacts（可选）。 */
  artifacts?: MacroArtifact[];
}
```

`code`、`sourceMap` 与 `artifacts` 的内容都是字符串或纯 JSON 对象，直接使用 JSON 序列化，不需要 `bigint` / `undefined` 等扩展编码。

### 2.2 存储结构

```text
<cacheDir>/
  files/
    <keyHash>.json        // 单个文件的编译缓存
```

- 缓存目录默认 `node_modules/.cache/jsmacro`，可由配置 `cache.dir` 修改；
- 不压缩、不设容量上限、不做 LRU 淘汰；需要清理时由用户删除缓存目录；
- 缓存文件使用 UTF-8 编码的 JSON。

## 3. 版本升级与缓存失效

### 3.1 缓存格式版本

缓存格式版本记录在 `FileCacheEntry.version` 中，当前为 `1`。

**版本升级规则（冻结）**：

- 任何不兼容的格式变更（删除字段、字段含义改变、字段类型改变）必须把 `version` 加 1；
- 读取时 `version` 不匹配则删除该条目并重新编译，报 `JS0701` 警告；
- 仅修改注释或文档不改变版本。

### 3.2 失效来源

| 变更源 | 失效范围 | 检测方式 |
| --- | --- | --- |
| 源文件内容变更 | 该文件 | `sourceHash` 变化 |
| 文件路径变更 | 该文件 | `filePath` 变化 |
| 配置、mode、options、entryOverrides 变更 | 相关文件 | `configHash` 变化 |
| 宏实现、宏模块依赖、宏包版本、插件或锁文件变更 | 使用相关宏的文件 | `registryHash` 变化 |
| 宏定义的 `cache` / `dependencies` / `stateDependencies` / `cacheKey` 声明变更 | 使用相关宏的文件 | `registryHash` 变化（ADR-022） |
| 声明的依赖文件或环境变量变更 | 相关文件 | `dependencies` 分量变化 |
| 声明的共享状态变更 | 相关文件 | 静态调用的 `stateHash` 变化 |
| 宏的 `cacheKey()` 结果变更 | 该文件 | 静态调用的 `macroExtra` 变化 |
| 缓存格式或 Core 行为不兼容变更 | 全部缓存 | `version` 变化 |

## 4. 缓存损坏检测与恢复

### 4.1 损坏检测

读取缓存时执行以下检查：

| 检查项 | 失败处理 |
| --- | --- |
| JSON 解析失败 | 删除缓存条目，重新编译，报 `JS0701` |
| 缺少必需字段 | 删除缓存条目，重新编译，报 `JS0701` |
| `version` 不匹配 | 删除缓存条目，重新编译，报 `JS0701` |
| `outputHash` 与实际内容不匹配 | 删除缓存条目，重新编译，报 `JS0701` |
| 文件读取权限不足 | 跳过该缓存，重新编译，不报错 |

### 4.2 自动修复

缓存损坏时的自动修复流程：

```text
1. 检测到缓存条目损坏
2. 删除损坏的缓存条目
3. 重新编译对应文件
4. 将新结果写入缓存
5. 产出 JS0701 警告：缓存损坏，已重新编译
6. 构建继续正常进行
```

**自动修复原则**：缓存损坏不应阻止构建，应自动降级为重新编译。
