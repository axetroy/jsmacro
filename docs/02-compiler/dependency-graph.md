# 14 · 构建依赖图与增量传播（Dependency Graph）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本文档定义 JSMacro 的**宏依赖图构建**与**失效传播机制**，是增量编译的架构基础。

---

## 1. 宏依赖图（Dependency Graph）

JSMacro 在编译期构建一张有向依赖图，节点为宏调用或宏模块，边为依赖关系：

```text
源文件 A ──uses──> 宏 M1 ──depends──> 宏 M2 ──depends──> 宏 M3
   │                                    │
   └──uses──────────────────────────────┴──> 宏 M4
```

依赖关系分为四类：

| 依赖类型 | 含义 | 触发失效条件 |
| --- | --- | --- |
| `uses` | 源文件使用某宏 | 宏实现变更 → 源文件需重新展开 |
| `depends` | 宏 A 读取宏 B 输出的共享状态 | 宏 B 状态变更 → 宏 A 需重新执行 |
| `reads` | 宏在 `dependencies.files` 中声明的读取文件 | 被读取文件变更 → 相关文件的文件编译缓存失效 |
| `imports` | 宏模块 import 的本地模块（静态扫描依赖闭包，见 caching.md §2） | 被导入模块变更 → `registryHash` 变化 → 使用该宏的文件缓存失效 |

---

## 2. 依赖图构建算法（冻结）

```ts
function buildDependencyGraph(program: Program, registry: MacroRegistry): DependencyGraph {
  const nodes = new Map<string, DepNode>();
  const edges = new Set<DepEdge>();

  // 边方向（冻结）：from = 依赖者，to = 被依赖者。
  // 例：源文件 → 宏 表示源文件使用该宏；宏 → 依赖文件 表示宏依赖该文件。
  for (const file of program.sourceFiles) {
    const fileNode = getOrCreateNode(nodes, `file:${file.path}`);
    fileNode.kind = "file";
    fileNode.file = file.path;

    const calls = discoverMacroCalls(file.ast, registry);
    for (const call of calls) {
      const macroNode = getOrCreateNode(nodes, `macro:${call.macroId}`);
      macroNode.kind = "macro";
      macroNode.macroId = call.macroId;

      // 1. 源文件 → 宏（uses）
      edges.add({ from: fileNode.id, to: macroNode.id, type: "uses" });
    }
  }

  // 2. 扫描所有宏模块，发现文件与共享状态依赖
  for (const macroDef of registry.allDefinitions()) {
    const node = getOrCreateNode(nodes, `macro:${macroDef.id}`);
    node.kind = "macro";
    node.macroId = macroDef.id;

    // 2.1 宏读取的声明文件（reads 边）
    for (const depFile of macroDef.dependencies?.files ?? []) {
      const depNode = getOrCreateNode(nodes, `file:${depFile}`);
      depNode.kind = "file";
      edges.add({ from: node.id, to: depNode.id, type: "reads" });
    }

    // 2.2 宏模块静态 import 的本地模块（imports 边，扫描规则见 caching.md §2）
    for (const importFile of macroDef.moduleImports ?? []) {
      const depNode = getOrCreateNode(nodes, `file:${importFile}`);
      depNode.kind = "file";
      edges.add({ from: node.id, to: depNode.id, type: "imports" });
    }

    // 2.3 宏模块 → 读取的共享状态（depends 边）
    for (const stateRef of macroDef.stateDependencies ?? []) {
      const stateNode = getOrCreateNode(nodes, `state:${stateRef}`);
      stateNode.kind = "state";
      edges.add({ from: node.id, to: stateNode.id, type: "depends" });
    }
  }

  return { nodes, edges };
}
```

**冻结规则**：
- 依赖图在配置解析完成后、首次编译前构建一次；
- 后续增量编译时，仅对变更的文件/宏模块进行局部图更新；
- 依赖图中的环形依赖（例如宏状态依赖闭环）在构建阶段检测并报 `JS0110`。

---

## 3. 失效传播规则（冻结）

| 变更源 | 传播路径 | 失效范围 |
| --- | --- | --- |
| 宏模块文件内容变更 | 宏模块节点 → 所有 `uses` 该宏的源文件节点 | 受影响源文件的完整编译缓存失效 |
| 宏声明读取的文件变更（`dependencies.files`） | 文件节点 → 所有 `reads` 该文件的宏节点 → 使用该宏的源文件节点 | 相关源文件的文件编译缓存失效 |
| 宏包元数据变更（exports 增加/删除宏） | 宏包节点 → 所有引用该宏包的源文件节点 | `registryHash` 变化，相关文件的文件编译缓存失效 |
| 共享状态键写入 | 状态节点 → 所有 `depends` 该状态的宏节点 → 受影响的源文件 | 相关文件编译缓存失效 |
| 配置变化（含 Parser Adapter） | 配置节点 → 全部源文件节点 | 全量文件编译缓存失效 |

**失效传播算法（冻结）**：

```ts
function invalidate(change: ChangeEvent, graph: DependencyGraph): Set<string> {
  const invalidated = new Set<string>();
  const queue = [change.targetNodeId];

  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    if (invalidated.has(nodeId)) continue;
    invalidated.add(nodeId);

    // 边方向为 依赖者 → 被依赖者，因此从变更的被依赖者反向查找依赖者
    for (const edge of graph.edges) {
      if (edge.to === nodeId && !invalidated.has(edge.from)) {
        queue.push(edge.from);
      }
    }
  }

  return invalidated;
}
```

失效传播不设节点上限：遍历完整相关依赖图，不对节点数设限。

---

## 4. 共享状态失效协议

共享状态（`SharedStateAPI`）在 `collect` 阶段写入、`transform` / `emit` 阶段读取。失效规则：

| 操作 | 失效影响 |
| --- | --- |
| 宏 A 在 `collect` 写入状态键 `K` | 所有在 `transform` / `emit` 读取 `K` 的宏需重新执行 |
| 状态键 `K` 被覆盖写入 | 下游所有 `depends: K` 的宏所影响的文件编译缓存失效 |
| 状态键 `K` 被删除 | `stateDependencies` 中声明了 `K` 的宏报 `JS0104`（状态键缺失）；未声明 `K` 的宏读取时得到 `undefined` |
| `collect` 阶段外写入/删除状态 | 拒绝并报 `JS0103` |

状态键的命名空间自动以宏 id 前缀，防止跨宏冲突。宏通过 `MacroDefinition.stateDependencies` 声明读取的键。

---

## 5. 与缓存层的集成

失效传播结果作用于 V1 唯一的缓存层——文件编译缓存（见 [caching.md](../03-tooling/caching.md)）：

| 缓存层 | 失效粒度 | 传播触发器 |
| --- | --- | --- |
| 文件编译缓存 | 单源文件 | 源文件 hash 变化 / 配置变化 / `registryHash` 变化 / 依赖关系变化 / `entryOverrides` 匹配变化 |

失效传播完成后，被标记失效的缓存条目在下次构建时自动重新计算，不需要手动清理。文件编译缓存键与读取前 `cache: false` 判定只统计展开前发现的静态调用；展开中生成调用与 `ctx.invoke()` 按 [caching.md](../03-tooling/caching.md) §2.1 处理（ADR-022）。
