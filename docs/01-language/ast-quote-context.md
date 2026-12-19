# 07 · AST、Quote 与 MacroContext

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 核心原则

- 宏处理 **AST 节点**，不以字符串拼接作为主要转换方式。
- 宏 API 使用稳定的 **JSMacro Node 抽象**；底层 Parser 节点由 Adapter 转换。
- AST 节点包含来源位置、节点 kind、语法上下文与必要注释信息。
- 宏返回节点前执行**结构验证**，拒绝非法节点类型或不允许的上下文。

## 2. 统一 AST 节点模型

```ts
/** 所有 JSMacro AST 节点的公共字段。 */
interface NodeBase {
  /** 稳定的节点 kind，如 `"Identifier"` / `"CallExpression"`。 */
  type: NodeType;
  /** 源位置：起止偏移 + sourceId。 */
  span: SourceSpan;
  /** 与该节点关联的源码注释。 */
  comments?: Comment[];
  /** 语法上下文；决定该节点允许出现在什么位置。 */
  context: NodeContext;
  /** 来源追踪，供 Source Map 与诊断使用。 */
  origin: NodeOrigin;
  /**
   * 宏专属注解。
   *
   * @remarks Core 不解释其内容，但要求可序列化（参与可复现校验）。
   */
  metadata?: Record<string, unknown>;
}

/** 节点可出现的语法上下文；不含 `type`（JS-only）。 */
type NodeContext = "expression" | "statement" | "declaration" | "template" | "program";

/**
 * 节点来源。
 *
 * @remarks
 * - `source`：原始源码，尽量保留原位置；
 * - `quote`：Quote 模板静态片段，映射到宏定义模板位置；
 * - `synthetic`：宏合成节点，Source Map 通过所属 `MacroCall.span` 解析到宏调用位置。
 */
type NodeOrigin =
  | { kind: "source"; span: SourceSpan }
  | { kind: "quote"; macroId: string; templateSpan: SourceSpan }
  | { kind: "synthetic"; macroId: string };

/** 源码中的一段位置范围。 */
interface SourceSpan {
  /** 所属源文件 id。 */
  sourceId: string;
  /** 起始偏移（含）。 */
  start: number;
  /** 结束偏移（不含）。 */
  end: number;
  /** 起始行号，从 1 开始。 */
  line: number;
  /** 起始列号，从 0 开始。 */
  column: number;
}
```

`NodeOrigin` 是 Source Map 策略的基础（见 [../02-compiler/codegen-sourcemap.md](../02-compiler/codegen-sourcemap.md)）。

## 3. MacroContext 接口（冻结）

```ts
/**
 * 宏展开时可访问的全部能力；`ctx` 始终提供所有字段。
 *
 * @remarks JSMacro 不设权限门禁，用户无需配置任何授权。
 */
interface MacroContext {
  /** AST 构造器（函数式构造）。 */
  ast: ASTFactory;
  /** 模板式 AST 构造，按插值上下文分入口。 */
  quote: QuoteAPI;
  /** 诊断上报通道。 */
  diagnostics: DiagnosticAPI;
  /**
   * 受控的源文件只读访问。
   *
   * @remarks 通过 `ctx.source.currentFile` 可获取当前宏调用所在文件的完整信息，
   * 包括路径、源码文本、解析后的 AST 和文件 hash。只读，不得修改。
   */
  source: SourceAPI;
  /** 编译配置的只读快照。 */
  config: Readonly<JSMacroConfig>;

  /**
   * 显式调用另一个宏。
   *
   * @remarks 创建新的子调用并继承当前展开链；链中已包含被调宏 id 时按循环检测报 `JS0100`；禁止直接调用 `definition.expand()`。
   * 被调宏的 `input.kind` 必须与其定义匹配；共享调用方的 `currentFile` 与 `meta`；不读取也不写入文件编译缓存。
   * 被调宏的 `cacheKey()`、`dependencies`、`stateDependencies` 不进入调用方文件缓存键；若被调宏是缓存敏感调用，调用方文件不写入缓存（ADR-022）。
   * 被调宏产生产物默认被拒绝（`JS0900`），除非 `options.allowArtifacts` 为 `true`。
   */
  invoke(macroId: string, input: MacroInput, options?: InvokeOptions): Promise<MacroOutputObject>;

  /** 按导出名查询宏身份；未注册返回 `undefined`。 */
  resolveMacro(name: string): MacroIdentity | undefined;

  /** 宏内部状态；键是宏本地名，自动以当前宏 id 命名空间化。 */
  state: SharedStateAPI;
  /** 全局共享元数据；键约定 `owner/key`；跨宏、跨文件、跨阶段可见，任意阶段可读写。 */
  meta: MacroMetadataAPI;

  /**
   * 通用节点构造，供插件新增节点类型时使用。
   *
   * @remarks 构造结果仍需通过 AST Validation。
   */
  node(type: NodeType, props: Record<string, unknown>): ASTNode;

  /**
   * 受控编译期求值。
   *
   * @remarks 依次尝试内置字面量求值器与已注册的 `PureEvaluator`；
   * 全部不命中时返回 `kind: "unsupported"`，不是错误。
   */
  evaluate(expr: Expression): EvalResult;

  /** 安全 AST 优化入口；仅执行可证明语义等价的变换。 */
  optimize(node: ASTNode): ASTNode;

  /**
   * 生成当前作用域内唯一的标识符。
   *
   * @param hint 建议名称前缀，如 `"value"`。
   */
  uniqueIdentifier(hint?: string): Identifier;
}
```

示例：宏读取当前文件的完整 AST 和路径，用于上下文感知的宏展开。

```js
import { defineMacro } from "jsmacro";

export const myMacro = defineMacro({
  kind: "call",
  async expand(ctx, input) {
    const currentFile = ctx.source.currentFile;

    // 读取当前文件的路径
    const filePath = currentFile.path; // e.g. "src/components/Button.jsx"

    // 读取当前文件的完整 AST
    const fileAst = currentFile.ast;

    // 读取当前文件的源码文本
    const sourceText = currentFile.text;

    // 读取当前文件的内容 hash（可用于缓存键）
    const fileHash = currentFile.hash;

    // 基于文件级信息做宏展开决策
    if (filePath.includes("components/")) {
      return ctx.ast.literal("component-context");
    }

    return ctx.ast.literal("default-context");
  },
});
```

继续声明 `QuoteAPI`：

```ts
/** Quote 模板入口；四个入口使用各自的 Parser start symbol。 */
interface QuoteAPI {
  (strings: TemplateStringsArray, ...values: unknown[]): Expression;
  statement(strings: TemplateStringsArray, ...values: unknown[]): Statement;
  declaration(strings: TemplateStringsArray, ...values: unknown[]): Declaration;
  program(strings: TemplateStringsArray, ...values: unknown[]): Program;
}

```

**`ctx.meta`（`MacroMetadataAPI`）**：全局共享元数据表，供宏写入、其它宏或后续阶段读取。

- `ctx.meta` 是**全局共享元数据**：跨宏、跨文件、跨阶段可见；所有阶段都可读写，不做权限或阶段限制；
- 键是全局名，约定使用 `owner/key` 形式（如 `my-macro/routes`）标明归属；键不自动命名空间化；
- 命中文件编译缓存时该文件的宏不会执行，因此 `expand()` 中的 `set` 不会发生。需要在缓存命中后仍可读到的元数据，应在 `collect` 阶段的 `onProgramStart` 写入；若宏输出依赖这些元数据，应设置 `cache: false` 或通过 `cacheKey` 纳入缓存键；
- 值可以是任意 JS 值；若元数据影响宏输出，读取方应将其纳入 `cacheKey` 或设置 `cache: false`；
- 仅存在于单次编译内存中，不跨构建持久化，不自动进入缓存键或磁盘缓存；
- 与 `ctx.state` 的区别：`ctx.state` 是**当前宏自己的状态**，键是宏本地名（如 `routes`），自动以宏 id 命名空间化，仅 `collect` 可写且要求可序列化；`ctx.meta` 是全局会话级共享元数据，键带 `owner/key` 前缀，任意阶段可读写、不要求可序列化。

`DiagnosticAPI`、`SourceAPI`、`EvalResult`、`MacroCall`、`ScopeRef` 等公共类型统一定义于 [../05-reference/api-types.md](../05-reference/api-types.md)，本文件不重复声明。

**异步约定（冻结）**：所有宏生命周期方法（`expand`、`fallback`、`onProgramStart`、`onProgramEnd`、`cacheKey`）、`ctx.invoke()` 与插件钩子均按异步设计，签名写 `Promise<T>`；实现直接返回普通值或 Promise 均可。Core 先判断返回值是否为 thenable：是才 `await`，普通值直接同步继续（ADR-020）。`ctx.invoke()` 对宏作者仍返回 Promise，调用方按 Promise 使用；快速路径只作用于 Core 侧调用生命周期方法、`cacheKey`、插件钩子以及 `invoke()` 内部执行被调宏的位置。`ASTFactory`、`Quote`、`ctx.evaluate()`、`ctx.uniqueIdentifier()`、`ctx.optimize()` 是纯计算 API，保持同步。

## 4. ASTFactory

```ts
/** 函数式 AST 构造器；每个方法返回一个已通过结构检查的节点。 */
interface ASTFactory {
  /** 构造标识符。 */
  identifier(name: string): Identifier;
  /** 构造字面量。 */
  literal(value: string | number | boolean | null | bigint): Literal;
  /** 构造模板字面量，`quasis` 与 `expressions` 交错。 */
  templateLiteral(quasis: string[], expressions: Expression[]): TemplateLiteral;
  /** 构造调用表达式。 */
  call(callee: Expression, args: Expression[]): CallExpression;
  /** 构造成员表达式；`property` 为字符串时使用点访问。 */
  member(object: Expression, property: string | Expression): MemberExpression;
  /** 构造二元表达式。 */
  binary(op: string, left: Expression, right: Expression): BinaryExpression;
  /** 构造条件表达式。 */
  conditional(test: Expression, consequent: Expression, alternate: Expression): ConditionalExpression;
  /** 构造箭头函数；`body` 可为表达式或语句块。 */
  arrow(params: Identifier[], body: Expression | BlockStatement): ArrowFunctionExpression;
  /** 构造对象表达式。 */
  object(properties: Property[]): ObjectExpression;
  /** 构造数组表达式。 */
  array(elements: Expression[]): ArrayExpression;
  /** 构造语句块。 */
  block(statements: Statement[]): BlockStatement;
  /** 构造 if 语句。 */
  if(test: Expression, consequent: Statement, alternate?: Statement): IfStatement;
  /** 构造 return 语句。 */
  return(value?: Expression): ReturnStatement;
  /** 构造 throw 语句。 */
  throw(value?: Expression): ThrowStatement;
  /** 构造变量声明。 */
  variable(kind: "var" | "let" | "const", name: string, init?: Expression): VariableDeclaration;
  /** 生成当前作用域唯一标识符（与 `ctx.uniqueIdentifier()` 等价）。 */
  uniqueIdentifier(hint?: string): Identifier;
  /** 构造 `new` 表达式。 */
  new(callee: Expression, args: Expression[]): NewExpression;
  /** 构造一元表达式。 */
  unary(op: string, argument: Expression): UnaryExpression;
  /** 构造逻辑表达式（`&&` / `||` / `??`）。 */
  logical(op: string, left: Expression, right: Expression): LogicalExpression;
  /** 构造更新表达式（`++` / `--`）。 */
  update(op: string, argument: Expression, prefix?: boolean): UpdateExpression;
  /** 构造赋值表达式。 */
  assignment(op: string, left: Expression, right: Expression): AssignmentExpression;
  /** 构造动态 `import()` 表达式。 */
  import(specifier: Expression): ImportExpression;
  /** 构造模板片段（保留 raw/cooked）。 */
  templateElement(raw: string, cooked: string): TemplateElement;
  /**
   * 深拷贝节点。
   *
   * @remarks 保留 `span` 与 `comments`，将拷贝的 `origin` 标记为 `synthetic`（归属当前宏），避免与原始节点共享可变状态。
   */
  clone(node: ASTNode): ASTNode;
}
```

## 5. Quote / Template（插值规则冻结）

```js
export const add = defineMacro({
  kind: "call",
  async expand(ctx, input) {
    const [a, b] = input.arguments;
    return ctx.quote`${a} + ${b}`;
  },
});
```

Quote 以接近源代码的形式构造 AST：

- 模板内部**静态语法由 Parser 解析**；
- 插值位置必须插入 **AST 节点**，不得把节点打印成字符串再解析；
- Quote API 对插值节点做**语法与上下文检查**。

### 5.1 插值上下文规则（ADR-005 冻结）

| 插值位置 | 允许的节点 | 检查 |
| --- | --- | --- |
| 表达式槽 `${expr}` | `Expression` | 类型必须为表达式；否则 `JS0400` |
| 语句槽 `${stmt}`（Quote 提供 `ctx.quote.statement`） | `Statement` | 必须为语句；否则 `JS0401` |
| 声明槽 `${decl}`（Quote 提供 `ctx.quote.declaration`） | `Declaration` | 必须为声明；否则 `JS0402` |
| 模板 quasi 槽 | `Expression`（插值）/ 静态字符串 | 静态片段保持 raw/cooked 边界 |

Quote 类型：`ctx.quote`、`ctx.quote.statement`、`ctx.quote.declaration`、`ctx.quote.program`。每个入口使用独立 Parser start symbol，保证插入位置语法合法。

> 动态、条件式、复杂节点构造应使用 `ASTFactory`，而非强行拼接 Quote。

## 6. 输入参数模型

| kind | 输入内容 |
| --- | --- |
| `call` | `callee`、`arguments`、调用节点、作用域、源位置 |
| `tagged` | `tag`、`quasis` 静态片段、`expressions` 插值节点、源位置 |
| `declaration` | 声明语句、名称、初始化表达式、作用域、源位置 |

参数**默认以 AST 形式传递**；只有宏显式调用受控 `evaluate` 时才进行编译期求值。`evaluate` 是纯同步求值，不做 I/O（见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md)）。

### 6.1 `evaluate()` 的精确规则（冻结）

`EvalResult` 定义见 [../05-reference/api-types.md](../05-reference/api-types.md) §5。

| 表达式 | 是否可求值 | 结果 |
| --- | --- | --- |
| 字面量（string/number/boolean/null/bigint） | 是 | `kind: "value"` |
| 纯一元/二元/逻辑运算且操作数为字面量 | 是 | `kind: "value"` |
| 字面量对象/数组的成员访问（无 getter 风险） | 是 | `kind: "value"` |
| 全为字面量插值的模板字面量 | 是 | `kind: "value"` |
| 任何函数调用、`new`、`await`、`yield`、赋值、更新、带副作用成员访问 | **否** | `kind: "unsupported"`，返回原节点 |
| 结果不可序列化 | — | `kind: "failed"`，返回原节点 |

“纯字面量成员访问”仅限对象/数组字面量自身的数据属性：对象不得含访问器、展开运算符或方法调用；遇到访问器/原型属性/计算调用时返回 `unsupported`。

补充规则：

- `unsupported` / `failed` **不是错误**，宏必须处理 `kind !== "value"` 的情况（例如回退到原 AST）；
- 求值结果是可序列化的纯字面量结构，绝不返回宿主对象引用；
- `evaluate()` 是纯求值：不执行函数调用、`new`、`await`、I/O 或网络。

**可扩展求值**：除内置字面量求值器外，插件可通过 `CompilerPlugin.evaluators` 注册 `PureEvaluator`（定义见 [../05-reference/api-types.md](../05-reference/api-types.md) §7）。`ctx.evaluate()` 依次尝试内置字面量求值器与已注册的 `PureEvaluator`（内置优先，插件按注册顺序），首个 `test()` 命中者执行；全部未命中返回 `kind: "unsupported"`。求值器必须纯、确定、同步、无 I/O。详见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §9。

### 6.2 异步执行与宿主 API

- 宏作者应使用 `async expand(ctx, input)`；签名写 `Promise<T>`，直接返回普通值也合法。Runtime 先判断返回值是否为 thenable：是才 `await`，普通值走同步快速路径直接继续，避免为每次宏调用条件等待一次 Promise（ADR-020）。
- 宏在宿主 Node 进程中直接运行，直接使用宿主提供的方法（如 `fetch` / `http` / `https` / `fs` / `child_process` / `process.env`）。JSMacro 不提供环境变量或网络请求的专用 API，也不提供远端响应缓存。
- 不设超时、内存、并发等限制；一个宏内可用 `await` 顺序请求，或用 `Promise.all` 并发请求；错误由宏自行捕获，未捕获时按宏异常报 `JS0102`。
- 若结果依赖网络或其他外部输入，宏作者应设置 `cache: false`，或自行缓存并将结果纳入 `cacheKey`。
- 远端宏代码的获取/安装与本地宏包相同，不强制签名或验签；详见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §8。
- `ctx.invoke()` 不读取也不写入文件编译缓存；被调宏的缓存声明不进入调用方文件缓存键。若被调宏是缓存敏感调用（`cache: false`、声明 `dependencies` / `stateDependencies` 或实现 `cacheKey()`），调用方文件不写入缓存（ADR-022，见 [../03-tooling/caching.md](../03-tooling/caching.md) §2.1）。

## 7. 结构验证

展开结果写回 AST 前执行：

- 节点 type 是否属于合法集合；
- 节点上下文是否与插入位置匹配；
- 是否存在未绑定的标识符引用（ Hygiene 检查，见 [../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md)）；
- origin / span 是否可用于 Source Map；
- AST 节点结构与插入上下文是否合法（见 [pipeline.md](../02-compiler/pipeline.md)）；
- `synthetic` 节点的 Source Map 归属宏调用位置，由 Core 按所属 `MacroCall.span` 解析。
