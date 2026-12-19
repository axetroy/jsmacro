# 10 · 编译流程与展开算法（Pipeline）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 编译阶段（11 阶段）

| # | 阶段 | 职责 |
| --- | --- | --- |
| 1 | Load Config | 加载配置、宏包元信息与编译选项 |
| 2 | Parse | 解析 JavaScript 源文件，生成统一 AST |
| 3 | Resolve Modules | 解析模块导入与符号绑定 |
| 4 | Build Macro Registry | 合并官方内置/项目/第三方宏，检查冲突 |
| 5 | Discover Macro Calls | 根据符号身份与调用节点 kind 识别宏 |
| 6 | Execute & Expand | 在当前 Node 进程中执行宏，获得 AST 输出 |
| 7 | Validate AST | 校验返回节点、语法位置、宏导入与作用域 |
| 8 | Re-expand | 对新生成节点中的宏调用按规则继续展开；与阶段 6 在同一迭代循环内完成，单列以强调该语义 |
| 9 | Optimize | 执行安全、可配置的 AST 优化 |
| 10 | Emit | 生成标准 JS 与 Source Map |
| 11 | Downstream | 由用户打包器继续处理产物 |

**阶段编排（冻结）**：

| 阶段 | 覆盖步骤 | 宏可见性 |
| --- | --- | --- |
| `collect` | 1–5 | 全程序 AST 只读；可写共享状态；执行 `phase: "collect"` 宏的 `onProgramStart` |
| `transform` | 6–8 | 逐文件 AST 可写；共享状态只读；执行所有调用点的 `expand()`（缺省阶段） |
| `emit` | 9–11 | 全程序只读；提交 artifacts；执行 `phase: "emit"` 宏的 `onProgramEnd` |

阶段边界由 Core 强制；阶段间通过 `SharedStateAPI`（`collect` 写、后续阶段只读）与 `ctx.meta`（任意阶段可读写）传递信息。阶段模型使 `routes`/`glob`/`registry` 等跨文件宏可实现（见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §6）。

## 2. 确定性展开算法（冻结）

```ts
// 伪代码：用于说明展开算法逻辑，非实际实现代码
async function expandProgram(program: Program, env: CompileEnv): Promise<ExpandResult> {
  const queue = discoverMacroCalls(program, env.registry); // 稳定顺序：源位置序

  while (queue.length > 0) {
    const call = queue.shift()!;

    // 循环检测只看「当前宏身份链」，不使用全局 seen 集合：
    // 同一宏的两个独立调用（甚至菱形依赖）都是合法的。
    if (call.chain.includes(call.macroId)) {
      env.diagnostics.report({
        code: "JS0100", level: "error", message: "检测到循环宏展开",
        file: call.span.sourceId, span: call.span,
        expansionChain: [...call.chain, call.macroId],
      });
      continue;                                             // 保留原节点，继续处理其它调用
    }
    const chain = [...call.chain, call.macroId];

    // 1) 先处理输入中已有的内层宏调用（由内到外）
    //    内层调用继承 chain 作为祖先链，并从队列移除避免重复展开；
    //    任一内层调用失败时，外层调用跳过，原节点保留（不写半成品）。
    for (const inner of discoverIn(call.input, env.registry)) {
      await expandOne({ ...inner, chain }, env, queue);
    }

    // 2) 在当前 Node 进程内执行宏（无 Worker/VM、无限制）
    //    run() 对同步返回值直接返回结果；只有 thenable 才 await（ADR-020）
    const raw = env.runtime.run(call.macro, makeContext(env, call), call.input);
    const output = normalizeOutput(isThenable(raw) ? await raw : raw);

    // 3) 输出校验（含插件 onValidate；内部同样只在 thenable 时 await，完整清单见 §8）
    await validateOutput(output, call, env.diagnostics);

    // 4) 替换 AST 节点（失败时不写回半成品，见 §7）
    replaceNode(call.node, output, env.sourceMap);

    // 5) 新生成节点中的宏调用入队（携带当前 chain 作为祖先链）
    for (const next of discoverIn(output, env.registry)) {
      queue.push({ ...next, chain });
    }
  }

  return { program, diagnostics: env.diagnostics.finish() };
}
```

**顺序契约（冻结，测试固定）**：

1. 同一文件内按**源码位置顺序**发现宏调用；
2. 一个宏的输入中若含内层宏调用，**先展开内层再执行外层**；内层调用继承同一展开链，处理前从队列移除，避免重复展开；任一内层调用失败（`JS0100` / `JS0102` / 校验失败）时，外层调用跳过并保留原节点；
3. 宏生成的新节点**重新进入发现流程**（入队尾部，FIFO），并继承当前展开链；
4. **循环检测基于当前展开链**（`call.chain` 是否包含 `call.macroId`），不是全局内容集合或 `callId`。`callId` 仅用于定位调用点；`chain` 记录从根调用到当前宏的宏 id 序列。命中即报 `JS0100`、保留原节点并继续处理其它调用；
   - 反例（必须不报循环）：同一函数中两次 `optimize(1+2)`；A 两次调用同一个 B（菱形依赖）；
   - 正例（必须报循环）：A 生成 B、B 又生成 A，且调用链回到自身；
5. 异步执行不得改变顺序：同一文件内当前调用完成后才处理下一个队列项，即使不同文件中的多个宏并行等待网络；不同文件在 `transform` 阶段并发执行，诊断在编译结束时按文件路径与源位置稳定排序；
6. 函数值为 `async`，`runtime.run`、`expandOne` 与 `validateOutput` 均返回 Promise；调用宏或插件钩子时先判断返回值是否为 thenable：是才 `await`，普通值同步继续（ADR-020）；
7. 不设超时、深度、调用数、节点数、输出大小等限制；宏死循环或阻塞由宏作者负责；
8. 处理顺序必须写入测试，作为回归基线。详见 [../05-reference/api-types.md](../05-reference/api-types.md) §8 的 `MacroCall.callId` / `chain` 定义。

## 3. 运行限制

JSMacro **不设运行时限制**：不限制超时、展开深度、宏调用数量、AST 节点数、输出大小、内存或并发数。宏在当前 Node 进程内直接运行，可以自由进行 I/O 和网络请求；死循环、阻塞或内存耗尽由宏作者负责。

编译器保留结构性保护：
- 循环展开检测（`JS0100`）
- 输出 AST Validation 与 Hygiene 检查（§8）
- 单个宏抛错/ Promise rejection 的失败恢复（§7）

## 4. AST 替换

- 展开结果通过 Validation 后写回 AST，写回失败时保留原节点（见 §7）；
- JSMacro 不提供任何类型信息：不存在 TypeProvider 或类型结果缓存；
- TypeScript 项目在 transpile 阶段由用户工具完成类型检查；JSMacro 处理的是类型已擦除的 JS（见 [../00-overview/vision.md](../00-overview/vision.md) §1.1）；
- 产物 JS 由下游打包器继续处理。

## 5. 宏导入消除

在 Validate AST 之后、Emit 之前执行（规则详见 [../01-language/macro-import.md](../01-language/macro-import.md) 第 5 节）：

- 纯宏导入 → 移除；
- 仅运行时使用 / 混合使用 `jsmacro` 导出 → 报 `JS0012`；
- 未解析的导出名 → 报 `JS0012`；
- 绝不按名字盲删。

## 6. 优化器边界

V1.0 允许的安全优化（可配置关闭）：

| 优化 | 条件 |
| --- | --- |
| 常量折叠 | 纯字面量、无副作用 |
| 死代码裁剪 | `devOnly`/`prodOnly` 常量条件、不可达分支 |
| 身份消除 | `optimize(1+2)` → `3` 由宏完成，不属通用优化 |

**禁止**：改变求值顺序、复制可能副作用的表达式、内联跨作用域函数。详见 [hygiene-semantics.md](./hygiene-semantics.md)。

## 7. 失败恢复策略（冻结）

| 失败情形 | 处理 | 诊断 |
| --- | --- | --- |
| 宏抛异常 / Promise rejection | 终止该宏，**不写回任何节点**；原始调用节点保持不变，继续处理其它调用 | `JS0102` |
| 输出校验失败 | 保留原始调用节点，不写回 | `JS0300` / `JS0301` / `JS0302` / `JS0500` 等 |
| 循环展开 | 保留原始调用节点，跳过 | `JS0100` |

**原则**：失败时**宁可保留原始宏调用并报诊断，也不写入半成品 AST**。Emit 前的消除验证（`JS0601`）会发现残留调用并**阻止该文件输出**；其它已成功文件可按部分编译策略输出，见 [partial-compilation.md](./partial-compilation.md)。

注意：编译器内部使用 `DiagnosticAPI.report()` 上报可恢复错误；宏作者使用 `DiagnosticAPI.error()`（返回 `never`）终止单次展开。二者契约见 [../05-reference/api-types.md](../05-reference/api-types.md) §3。

## 8. AST Validation 检查清单（唯一真值来源）

展开输出写回前**按顺序**执行第 1–7 项，Emit 前执行第 8 项；任一项失败即按 §7 处理：

| # | 检查 | 错误码 | 定义位置 |
| --- | --- | --- | --- |
| 1 | 输出 kind 与宏 kind 匹配（表达式/语句） | `JS0300` / `JS0301` | [../01-language/call-tagged-declaration.md](../01-language/call-tagged-declaration.md) §6 |
| 2 | 节点 type 属于合法 `NodeType` 集合 | `JS0302` | [../05-reference/api-types.md](../05-reference/api-types.md) §2 |
| 3 | 节点上下文与插入位置匹配 | `JS0300` / `JS0301` | [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) §7 |
| 4 | 标识符引用可解析到预期绑定（ Hygiene ） | `JS0501` | [hygiene-semantics.md](./hygiene-semantics.md) §3 |
| 5 | 副作用输入节点未被复制多次 | `JS0500` | [hygiene-semantics.md](./hygiene-semantics.md) §2 |
| 6 | 未使用不安全转换 | `JS0502` | [hygiene-semantics.md](./hygiene-semantics.md) §4 |
| 7 | origin / span 可用于 Source Map，非全指向文件开头 | `JS0600` | [codegen-sourcemap.md](./codegen-sourcemap.md) §2 |
| 8 | 输出不得残留未展开的宏调用或宏导入（Emit 前最终安全网，阻止该文件输出） | `JS0601` | [codegen-sourcemap.md](./codegen-sourcemap.md) §4 |

第 1–7 项在展开输出写回前执行；第 8 项在 Emit 前执行，作为最终安全网。其它章节提及校验时一律以本清单为准，不得另立检查项。插件的 `onValidate` 只能**追加**检查，不能移除上述检查项。

## 9. 插件钩子映射

`CompilerPlugin.hooks` 与编译阶段的对应关系如下（插件按配置数组顺序执行）：

所有插件钩子可为 `async`，Core 按顺序执行；返回值是 thenable 才 `await`，普通值同步继续（ADR-020）。

| 钩子 | 触发点 | 说明 |
| --- | --- | --- |
| `onConfig` | 阶段 1 之后 | 可改写配置；返回新配置 |
| `onParse` | 阶段 2 | 可替换 AST |
| `onResolve` | 阶段 3 | 返回 `Resolution` 表示拦截，返回 `undefined` 表示放行 |
| `onDiscover` | 阶段 5 | 可补充或抑制宏调用发现 |
| `onExpand` | 阶段 6 执行后、阶段 7 校验前 | 可改写宏输出，改写后仍受 §8 校验 |
| `onValidate` | 阶段 7 Validate AST | 只能追加校验，不能删除核心检查项 |
| `onEmit` | 阶段 10 Emit | 可改写最终产物与 artifacts；阶段 11 为下游打包器 |

插件失败报 `JS0900`，并进入 §7 失败恢复流程。定义见 [../05-reference/api-types.md](../05-reference/api-types.md) §7。

## 10. 产物提交

产物写入没有任何限制。宏可直接写文件，也推荐通过 `MacroArtifact` 返回，由 Core 在 `emit` 阶段从虚拟 Artifact Store 统一提交：

1. 产物路径由宏自行决定；使用 Artifact Store 可获得缓存、清理与可复现校验能力；直接写文件不被 Core 跟踪，不参与缓存键与清理；
2. 经 Artifact Store 的产物内容参与缓存键与可复现构建校验；
3. 提交失败报 `JS0206`，不写入部分产物。
