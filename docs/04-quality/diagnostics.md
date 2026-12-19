# 25 · 诊断、调试与测试（Diagnostics & Testing）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 诊断格式（冻结）

每条诊断包含：

```ts
/**
 * 单条编译诊断，由宏系统在各阶段产出。
 *
 * @remarks 宏执行异常会被转换为编译诊断，附带宏调用位置与展开链；诊断可包含宏调用栈信息，便于定位问题。
 * 核心错误码固定为 `JS####`；第三方宏包/插件必须使用 `PREFIX/CODE` 形式（如 `SQL/001`）。
 */
interface Diagnostic {
  /**
   * 错误码，如 `JS0010`、`SQL/001`。
   *
   * @remarks 新增错误码须在诊断错误码表中登记并保持稳定，避免破坏下游工具匹配。
   */
  code: string;

  /** 诊断级别。 */
  level: "error" | "warning" | "info";

  /** 人类可读的消息文本。 */
  message: string;

  /** 诊断相关的源文件路径。 */
  file: string;

  /** 宏调用位置（源码中的调用点）。 */
  span: SourceSpan;

  /** 宏定义位置（可选，用于定位宏实现源码）。 */
  macroSpan?: SourceSpan;

  /** 从根调用到当前的展开链，用于诊断递归宏展开问题。 */
  expansionChain?: string[];

  /** 给用户的修复建议文本。 */
  hint?: string;
}
```

要求：

- 宏执行异常转换为编译诊断，附带宏调用位置与展开链；诊断可包含宏调用栈信息，便于定位问题；
- 输出格式可配置：`codeframe` / `json` / `unix`；
- 单文件诊断数上限 `diagnostics.max`（默认 100）。

## 2. 错误码表（冻结）

| 码 | 含义 | 来源 |
| --- | --- | --- |
| JS0010 | 宏导出名冲突 | Macro Registry |
| JS0011 | 项目/第三方宏覆盖内置宏（警告） | Macro Registry |
| JS0012 | 未解析的宏导入名，或应用源码把 `jsmacro` 导出用作运行时值 | Module Resolver |
| JS0013 | 不支持的 `jsmacro` 导入/导出/require 形式 | Module Resolver |
| JS0014 | 未注册的宏 kind | Registry |
| JS0015 | kind / 插件名 / 节点类型重复注册 | Registry |
| JS0016 | 宏 options 校验失败 | Config |
| JS0017 | 源文件解析失败（语法错误或 TypeScript 未先 transpile） | Parser Adapter |
| JS0100 | 检测到循环宏展开 | Expander |
| JS0102 | 宏执行异常或 Promise rejection | Runtime |
| JS0103 | 共享状态访问违规（非 `collect` 阶段写入或删除） | Runtime / Shared State |
| JS0104 | 已声明的共享状态键缺失（`stateDependencies` 中声明但未写入） | Shared State |
| JS0110 | 共享状态依赖形成环 | Dependency Graph |
| JS0206 | 文件读写失败或产物提交失败 | Artifact Store / FS |
| JS0300 | `call` / `tagged` 输出不是合法表达式 | AST Validation |
| JS0301 | `declaration` 输出不是合法语句，或宏调用不在允许位置 | AST Validation |
| JS0302 | 节点 type 非法/未注册，或自定义 kind 输出校验失败 | AST Validation |
| JS0400 | Quote 表达式槽插值类型错误 | Quote |
| JS0401 | Quote 语句槽插值类型错误 | Quote |
| JS0402 | Quote 声明槽插值类型错误 | Quote |
| JS0500 | 疑似重复求值副作用表达式 | Hygiene 检查 |
| JS0501 | 生成节点存在未绑定标识符 | Hygiene 检查 |
| JS0502 | 不安全转换被拒绝 | Hygiene 检查 |
| JS0600 | Source Map 映射到文件开头反模式 | Codegen |
| JS0601 | 输出残留宏调用 / 宏导入（阻止该文件输出） | Codegen |
| JS0701 | 缓存损坏，已重新编译（警告） | Cache |
| JS0800 | 宏包版本不兼容 | Package Spec |
| JS0802 | 钻石依赖冲突 | Package Dependency |
| JS0803 | 宏包循环依赖 | Package Dependency |
| JS0900 | 插件加载、钩子执行失败，或插件试图绕过核心检查 | CompilerPlugin |

新增错误码须在本表登记并保持稳定，避免破坏下游工具匹配。

**命名空间规则（冻结）**：核心错误码固定为 `JS####`；第三方宏包/插件必须使用 `PREFIX/CODE` 形式（前缀取自清单的 `diagnosticPrefix`，见 [../03-tooling/package-spec.md](../03-tooling/package-spec.md)），例如 `SQL/001`。官方内置宏包 `@jsmacro/macros` 使用 `JSM/###`（如 `JSM/001` 参数非法、`JSM/002` 模板/SQL 解析错误、`JSM/003` 重复模式键警告、`JSM/004` SQL 插值边界违规）。核心保留 `JS` 前缀，禁止第三方占用。

## 3. 调试开关（冻结）

| 开关 | 作用 |
| --- | --- |
| `--explain-macros` | 列出宏注册与识别结果（含身份、来源、绑定） |
| `--expand [file]` | 输出宏展开后的中间代码 |
| `--trace-macros` | 显示宏调用、耗时、展开链、缓存命中 |
| `--no-cache` | 禁用文件编译缓存以便排查 |
| `--diagnostics-format` | 切换 json/codeframe/unix |

IDE 插件后续提供宏展开预览与 Source Map 跳转（见 [../03-tooling/integrations.md](../03-tooling/integrations.md) 第 7 节）。

## 4. 测试策略（冻结）

分四层，全部纳入 CI：

### 4.1 单元测试

- AST Factory / Quote 的每种构造器与插值上下文；
- 错误码触发条件；
- 缓存键稳定性（相同输入 → 相同 hash）。

### 4.2 快照测试

- 代表性源码的展开输出快照；
- Source Map 映射位置快照；
- 诊断输出快照（codeframe / json）。

### 4.3 语义回归测试（强制）

见 [../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md) 第 5 节：

- 求值次数、求值顺序、`this`/`arguments`、闭包/提升、异常、异步、Source Map。

### 4.4 集成与端到端

- 三个 Adapter（Vite/Rollup/Webpack）各一份 fixture；
- `--expand` / `--trace-macros` / `--no-cache` 行为；
- 可复现构建（两次构建 diff 为空，见 [../03-tooling/caching.md](../03-tooling/caching.md) 第 6 节）；
- 异常、Promise rejection、循环展开、异步错误捕获的负面用例；缓存声明与 `cache: false` 行为；生成调用与 `ctx.invoke()` 在缓存敏感场景下不写入文件缓存（ADR-022）。

## 5. 验收门禁

PR 合并必须满足：

1. 单元测试与快照测试全绿；
2. 语义回归用例全绿；
3. 新增错误码已登记；
4. 新增宏 API 已同步更新本规范集合对应文档；
5. 破坏性变更有 ADR 记录（见 [../05-reference/decisions.md](../05-reference/decisions.md)）。
