# 06 · 宏调用种类与统一语义（Call / Tagged / Declaration）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 统一入口，分型输入

所有 kind 共享 `expand(ctx, input)` 入口，但输入结构由 kind 决定。完整类型定义如下（冻结）：

```ts
/**
 * kind → 输入类型的映射表。
 *
 * @remarks 第三方宏包可用 `declare module "jsmacro"` 声明合并来新增条目。
 */
interface MacroInputMap {
  call: CallMacroInput;
  tagged: TaggedMacroInput;
  declaration: DeclarationMacroInput;
}

/** 所有已知宏输入的联合类型。 */
type MacroInput = MacroInputMap[keyof MacroInputMap];

/**
 * 按 kind 取输入类型。
 *
 * @remarks 未知 kind 回退到 `CustomMacroInput`，由对应 `KindHandler` 负责校验。
 */
type MacroInputOf<K extends MacroKind> =
  K extends keyof MacroInputMap ? MacroInputMap[K] : CustomMacroInput;

/** 插件自定义 kind 的输入基类；具体字段由 KindHandler 校验。 */
interface CustomMacroInput extends MacroInputBase {
  /** 插件自定义的 kind 名。 */
  kind: string;
  /** 自定义字段。 */
  [key: string]: unknown;
}

/** 所有 kind 共享的基础输入字段。 */
interface MacroInputBase {
  /** 当前调用/声明节点。 */
  node: ASTNode;
  /** 源位置，用于诊断与 Source Map。 */
  span: SourceSpan;
  /** 触发本次调用的宏身份。 */
  macro: MacroIdentity;
  /** 调用点所在词法作用域。 */
  scope: ScopeRef;
}

/** 函数调用形态的输入。 */
interface CallMacroInput extends MacroInputBase {
  kind: "call";
  /** 被调用的 callee 节点，可追溯到虚拟导出的 `LocalBinding`。 */
  callee: Expression;
  /**
   * 实参 AST 节点。
   *
   * @remarks 默认不求值；需要值时用受控的 `ctx.evaluate()`。
   */
  arguments: Array<Expression | SpreadElement>;
}

/** Tagged Template 形态的输入。 */
interface TaggedMacroInput extends MacroInputBase {
  kind: "tagged";
  /** 标签节点。 */
  tag: Expression;
  /** 模板静态片段，保留 raw / cooked 与各自位置。 */
  quasis: Array<{ raw: string; cooked: string; span: SourceSpan }>;
  /** 插值表达式节点，顺序与 quasis 交错。 */
  expressions: Expression[];
}

/** 声明形态的输入（V1.0）。 */
interface DeclarationMacroInput extends MacroInputBase {
  kind: "declaration";
  /** 声明所在的语句节点。 */
  declaration: DeclarationStatement;
  /** 声明名；匿名声明时为 `undefined`。 */
  name: Identifier | undefined;
  /** 初始化表达式；无初始化时为 `undefined`。 */
  initializer: Expression | undefined;
}
```

**扩展方式**：第三方宏包通过 `declare module "jsmacro" { interface MacroInputMap { myKind: MyInput } }` 新增形态，并提供对应 `KindHandler`（见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §2.1/§3）。未注册的 kind 报 `JS0014`。

**版本约束**：V0.1 实现 `call`；`tagged` 自 V0.2；`declaration` 自 V1.0；三者始终共享注册、解析、执行、诊断与输出流程。

## 2. Call Macro

```js
import { optimize } from "jsmacro";
const total = optimize(10 * 20 + 30);

// 展开结果
const total = 230;
```

- 接收普通 JS 参数对应的 **AST 节点**，**不先执行为 JavaScript 值**。
- 宏可保留、替换或重新组合参数 AST。
- 返回值必须是允许出现在该位置的**表达式节点**；否则报 `JS0300`。
- 宏不接收任何类型信息：JS 中的泛型语法属于 TypeScript，已在 transpile 阶段被擦除（见 [../00-overview/vision.md](../00-overview/vision.md) §1.1）。

## 3. Tagged Template Macro

```js
import { html, sql } from "jsmacro";
const view = html`<h1>${title}</h1>`;
const query = sql`SELECT id FROM users WHERE id = ${userId}`;
```

- 接收模板静态片段（`quasis`）与插值表达式节点（`expressions`）。
- **必须保留静态片段边界**，不得先执行模板拼接。
- 插值节点保持 AST 形式，由宏决定如何参数化（如 SQL 预编译占位符）。
- 返回值必须是表达式节点（通常是字符串、模板字面量或调用表达式）。

## 4. Declaration Macro（V1.0）

Declaration 宏同样使用**合法 JavaScript 语法**：宏调用位于一个变量声明的初始化位置，展开后替换**整条变量声明语句**。

```js
import { generate } from "jsmacro";
const schema = generate(userFields);

// 展开为若干声明/语句节点
const schema = { id: "string", name: "string" };
```

- 识别条件：导入绑定指向 `kind: "declaration"` 的宏，且该调用是当前 `VariableDeclaration` 的唯一声明项初始化表达式；调用出现在其它位置时报 `JS0301`。
- `input.declaration` 是被替换的整条 `VariableDeclaration`，`input.name` 是声明名，`input.initializer` 是初始化表达式。
- 输出必须是 `Statement[]`，且不得包含非法顶层节点；这些语句替换原变量声明语句。
- 生成标识符必须满足 Hygiene 规则（见 [../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md)）。
- 与 `call` / `tagged` 共用展开与诊断流程；无新增语法。

## 5. 为什么不强制统一成函数调用

把 `html` 改成 `html("...")` 会：

- 丢失 Tagged Template 的静态片段与插值边界；
- 可能要求先求值动态表达式；
- 破坏 SQL/HTML 等 DSL 的参数化安全性。

统一应发生在**注册、执行、诊断、代码生成层**，而不是牺牲不同任务最合适的原生语法。

## 6. 输出位置校验

| 宏 kind | 允许的输出节点 | 违规错误码 |
| --- | --- | --- |
| `call` | `Expression` | `JS0300` |
| `tagged` | `Expression` | `JS0300` |
| `declaration` | `Statement[]` | `JS0301` |
| 自定义 kind | 由对应 `KindHandler.validate()` 决定 | `JS0302` |

AST Validation 在执行展开后立即校验；违规节点不写回 AST，并给出包含宏调用位置的诊断。

输出支持扩展形式 `MacroOutputObject`（见 [../05-reference/api-types.md](../05-reference/api-types.md)）：

- `ast`：上述节点（裸 `ASTNode` / `ASTNode[]` 等价于只返回 `ast`）；
- `artifacts`：产物文件列表，写入不需授权，推荐经 Artifact Store 返回。

两种形式可组合返回；插件钩子 `onValidate` 可对扩展形式追加校验。JSMacro 不生成类型声明文件。
