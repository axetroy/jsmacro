# JSMacro

### JavaScript / TypeScript 编译期宏系统

### 技术设计白皮书 · v1.0.0

项目代号：JSMacro 文档状态：Architecture Proposal 设计基线：独立
Compiler Core + Macro Import + 可选 TypeProvider

## 摘要

JSMacro 是面向 JavaScript 与 TypeScript
的编译期元编程基础设施。它不创造新的 JavaScript
方言，也不要求开发者编写传统编译器插件；开发者通过合法的 JS/TS
调用语法导入和使用宏，由 JSMacro 在构建阶段识别宏、执行宏逻辑、转换
AST，并输出标准 JavaScript/TypeScript 代码。

本白皮书采用会话后半段形成的最终方向：JSMacro Core 与 TypeScript
解耦；宏通过配置和宏包注册到统一的 `jsmacro` 虚拟导出空间；宏实现由
JavaScript/TypeScript 编写；宏的编辑器类型声明由 `.d.ts`
提供；需要读取真实类型结构的宏通过可选 TypeProvider 获取类型信息。

核心判断：JSMacro 的主要价值不是重复实现压缩器或与 Babel
插件竞争，而是提供用户可定义、可组合、可发布的编译期代码生成与语言扩展能力。产品路线应先验证静态代码生成，再扩展模板
DSL，最后发展类型驱动生成。

## 目录

1.  项目定位与目标
2.  设计原则与核心决策
3.  用户体验与宏导入模型
4.  宏定义与扩展注册
5.  宏调用种类与统一语义
6.  编译器总体架构
7.  AST、Quote 与 MacroContext
8.  类型系统与 TypeProvider
9.  编译流程与宏展开算法
10. 语义正确性与宏卫生
11. 编译期 Runtime 与安全模型
12. Source Map、诊断与调试
13. 缓存、增量编译与性能
14. 包规范、配置与构建工具集成
15. 内置宏与应用场景
16. MVP、版本路线图与验收标准
17. 风险、边界与开放问题

## 1. 项目定位与目标

### 1.1 项目定位

JSMacro 是建立在现有 JS/TS
语法之上的编译期宏平台。它将宏定义、宏解析、AST
转换、编译期执行和最终代码生成组织成独立工具链。宏调用在编译期被消除，产物是可由标准
JavaScript Runtime 执行的代码，不要求目标环境安装 JSMacro Runtime。

### 1.2 要解决的问题

-   静态信息在运行时才被解析或注册，造成不必要的启动工作。
-   Schema、序列化器、路由表、校验器等重复代码需要人工维护。
-   HTML/CSS/SQL/GraphQL 等嵌入式 DSL 缺少统一的编译期解析与检查入口。
-   开发者希望扩展语言表达能力，但不希望修改 JS 引擎或引入非法语法。
-   现有 AST 工具通常要求开发者编写插件；JSMacro
    希望让宏作者以普通模块形式编写转换逻辑。

### 1.3 非目标

-   不取代 TypeScript 类型检查器、Babel、SWC、Vite 或打包器。
-   不在 V0.1 实现完整 TypeScript 类型系统。
-   不承诺所有宏都能获得完整类型信息。
-   不把字符串替换作为宏转换的主要机制。
-   不以手写 Parser 为目标；核心定义 Parser/AST
    边界，首版优先复用成熟解析器实现。

## 2. 设计原则与核心决策

| 主题 \| 决策 \|

| --- \| --- \|

| 源代码语法 \| 使用合法 JS/TS 语法；不引入 `foo!(...)` 等新语法。 \|

| 导入体验 \| 用户统一从 `jsmacro`
  导入宏；编译器通过配置和宏包元信息建立虚拟扩展导出。 \|

| 宏识别 \| 根据模块解析、导入绑定与宏注册表识别，不按函数名猜测。 \|

| 宏定义 \| 宏作者使用 JS/TS 编写；统一通过 `defineMacro()` 注册。 \|

| 调用形态 \| 统一注册与展开接口，支持
  `call`、`tagged`，后续可扩展声明级宏。 \|

| AST \| 宏通过统一 AST 接口和 Factory 操作节点；不依赖文本替换。 \|

| 类型 \| `.d.ts` 负责 IDE/TS 的调用签名；宏读取真实类型信息由可选
  TypeProvider 提供。 \|

| 编译器 \| 独立 Compiler Core；TypeScript Compiler API 只能存在于可选
  Provider 适配包。 \|

| 执行 \| 独立、受限的编译期 Runtime；宏代码不进入最终运行时产物。 \|

| 输出 \| 标准 JS/TS 代码与 Source
  Map；宏调用和宏导入在输出中被正确消除。 \|

### 2.1 关键架构取舍

会话前半段曾考虑让 TypeScript Compiler API 直接承担 Parser、AST 与
TypeChecker 核心。后续讨论指出该路线会使核心编译器承担过多 TypeScript
内部复杂度。最终采用独立 Compiler Core：核心只依赖统一 AST/Parser
抽象，TypeScript 作为可插拔类型服务。这样普通宏可在没有 TypeScript
的项目中运行，而类型驱动宏在启用 Provider 时获得增强能力。

另一个关键取舍是统一宏系统，而不是强制所有宏采用同一种表面语法。普通表达式适合函数调用宏；HTML、CSS、SQL
等 DSL 适合 Tagged Template
Literal。二者共享注册、解析、执行、诊断和输出流程。

## 3. 用户体验与宏导入模型

### 3.1 统一导入

``` ts
import { optimize, html, match } from "jsmacro";

const result = optimize(1 + 2 * 3);
const view = html`<section><h1>Hello</h1></section>`;
const label = match(status, { Ready: () => "ready", default: () => "unknown" });
```

上述代码是合法 JavaScript/TypeScript。JSMacro 不要求原生
Parser、IDE、Linter 或 Formatter 认识新的宏
token。宏语义来自编译器解析导入后得到的符号绑定和宏注册元信息。

### 3.2 虚拟扩展导出

用户宏不应真的修改 `node_modules/jsmacro` 的 npm
包导出。编译器在编译期建立一个虚拟导出集合：核心包提供
`defineMacro`、AST Factory、Quote 等基础
API；项目配置注册本地宏；第三方宏包通过包元信息声明宏入口。编译器将它们合并为统一的
`jsmacro` 宏命名空间。

``` ts
// jsmacro.config.ts
import { defineConfig } from "jsmacro";
import { optimize } from "./macros/optimize.macro";

export default defineConfig({
  macros: { optimize }
});

// 应用代码
import { optimize } from "jsmacro";
const value = optimize(1 + 2 * 3);
```

编译器配置解析后，`optimize`
被解析为注册宏而非运行时函数。宏调用完成展开后，对应导入绑定应从运行时代码中移除；若同一导入还包含真实运行时导出，则必须按实际引用拆分处理。

### 3.3 宏身份与名称冲突

-   宏身份由注册表中的唯一宏 ID、来源包、导出名和版本确定。
-   名称冲突必须在配置解析阶段报错，不允许依赖加载顺序静默覆盖。
-   支持显式别名与命名空间分组；用户源代码仍从 `jsmacro`
    导入最终可见名称。
-   普通运行时函数即使同名，也不能仅凭名称被误判为宏。

## 4. 宏定义与扩展注册

### 4.1 宏实现

``` ts
import { defineMacro } from "jsmacro";

export const optimize = defineMacro({
  kind: "call",
  expand(ctx, input) {
    return ctx.optimize(input.arguments[0]);
  }
});
```

宏文件建议使用 `.macro.js` 或 `.macro.ts`
后缀，以便工具链区分编译期代码与运行时代码。宏实现可以使用 JavaScript 或
TypeScript；TypeScript
仅用于宏作者自身开发体验，不代表核心编译器必须运行
TypeScript。宏模块只在编译期加载。

### 4.2 项目级与宏包级扩展

| 扩展方式 \| 注册机制 \| 适用场景 \|

| --- \| --- \| --- \|

| 项目级扩展 \| `jsmacro.config.ts` 中注册本地宏 \| 项目内部的
  optimize、route、env 等定制宏 \|

| 宏包扩展 \| npm 包通过 package 元信息声明宏入口与类型声明 \|
  共享宏库、团队规范、第三方生态 \|

| 核心内置 \| JSMacro 核心包提供基础 API 与少量基础宏 \| 统一 API、AST
  构造、诊断与基础能力 \|

### 4.3 推荐宏包结构

``` ts
my-macros/
├── package.json
├── index.js                 # 宏包入口/元信息
├── index.d.ts               # 编辑器类型声明
└── macros/
    ├── optimize.macro.js
    └── inline.macro.js
```

普通运行时入口与宏入口应分离。宏包元信息应明确宏入口、宏导出名、调用
kind、版本兼容范围及可选类型声明。宏代码不应意外进入运行时 bundle。

### 4.4 声明文件的职责

``` ts
// jsmacro-macros.d.ts
declare module "jsmacro" {
  export function optimize<T>(expression: T): T;
}
```

`.d.ts` 只描述宏调用的类型签名，不负责告诉 JSMacro
如何执行宏，也不证明宏实现与声明必然一致。宏身份由宏注册表决定。TypeScript
可利用声明文件提供参数提示、泛型推断和返回值类型；宏若需要知道某个表达式的真实结构类型，则必须请求
TypeProvider。

## 5. 宏调用种类与统一语义

### 5.1 统一定义接口

``` ts
type MacroKind = "call" | "tagged" | "declaration";

interface MacroDefinition {
  id?: string;
  kind: MacroKind;
  requires?: Array<"types" | "filesystem">;
  expand(ctx: MacroContext, input: MacroInput): ASTNode | ASTNode[];
}
```

V0.1 只要求实现 `call` 与 `tagged`。`declaration`
属于后续扩展：允许宏在声明位置生成变量、函数或类等声明节点。所有 kind
使用统一 `expand(ctx, input)` 入口，输入结构由 kind 决定。

### 5.2 Call Macro

``` ts
import { optimize } from "jsmacro";
const total = optimize(10 * 20 + 30);

// 展开结果
const total = 230;
```

Call 宏接收普通 JS/TS 参数对应的 AST 节点，不应先把参数执行为 JavaScript
值。宏可选择保留、替换或重新组合参数
AST。表达式宏的返回值必须是允许出现在该位置的表达式节点。

### 5.3 Tagged Template Macro

``` ts
import { html, sql } from "jsmacro";
const view = html`<h1>${title}</h1>`;
const query = sql`SELECT id FROM users WHERE id = ${userId}`;
```

Tagged Template
宏接收模板静态片段与插值表达式节点，必须保留静态片段边界，不应先执行模板拼接。HTML/CSS/SQL/GraphQL
等宏可以对 DSL 进行解析、校验、参数化和代码生成。

### 5.4 为什么不强制统一成函数调用

把 `html` 强制改成 `html("...")` 会丢失 Tagged Template
的静态片段与插值边界，也可能要求先求值动态表达式。统一应发生在宏注册、执行、诊断和代码生成层，而不是牺牲不同任务最合适的原生语法。

## 6. 编译器总体架构

| 模块 \| 职责 \|

| --- \| --- \|

| Parser Adapter \| 解析 JS/TS，输出统一 AST；首版优先复用成熟 ESTree
  生态解析器及 TS 扩展 \|

| Unified AST \|
  为宏提供稳定节点模型、源位置、注释、类型与语法上下文信息 \|

| Module Resolver \| 解析 import、包入口、别名、宏包元信息与配置 \|

| Macro Registry \| 合并核心宏、项目宏和第三方宏，检测冲突并提供宏身份
  \|

| Macro Expander \| 发现宏调用、绑定输入、执行宏、替换
  AST、递归处理新宏调用 \|

| Macro Runtime \| 隔离执行宏代码，控制权限、时间、内存与确定性 \|

| TypeProvider \| 可选类型服务；Noop 为默认，TypeScript Provider
  为独立适配 \|

| Optimizer \| 执行安全的 AST 优化；不替代成熟压缩器 \|

| Code Generator \| 输出标准 JS/TS 与 Source Map \|

| Adapters / CLI \| 接入 Vite、Rollup、Webpack 等构建流程并提供命令行 \|

### 6.1 逻辑架构

``` ts
Source JS/TS
    │
    ▼
Parser Adapter ──► Unified AST
    │                   │
    ▼                   ▼
Module Resolver ──► Macro Registry
                        │
                        ▼
                 Macro Discovery
                        │
             ┌──────────┴──────────┐
             ▼                     ▼
        Macro Runtime        Optional TypeProvider
             └──────────┬──────────┘
                        ▼
                  AST Expansion
                        ▼
                 AST Validation
                        ▼
             Optimize / Transform
                        ▼
               Code Generator
                        ▼
          Standard JS + Source Map
```

### 6.2 Parser 策略

目标是完整覆盖项目所使用的 JS/TS 语法，而不是从零实现全部 ECMAScript 与
TypeScript Parser。核心定义 Parser Adapter 契约和统一
AST；首版建议采用成熟 ESTree 生态解析器并启用 TypeScript 语法扩展。具体
Parser 可替换，不能把某一家 Parser 的内部节点直接暴露为长期稳定的宏
API。

## 7. AST、Quote 与 MacroContext

### 7.1 核心原则

-   宏处理 AST 节点，不以字符串拼接作为主要转换方式。
-   宏 API 使用稳定的 JSMacro Node 抽象，底层 Parser 节点由 Adapter
    转换。
-   AST 节点包含来源位置、节点 kind、语法上下文和必要的注释信息。
-   宏返回节点前执行结构验证，拒绝不合法的节点类型或不允许的上下文。

### 7.2 MacroContext 建议接口

``` ts
interface MacroContext {
  ast: ASTFactory;
  quote: QuoteAPI;
  types: TypeQueryAPI;       // 无 Provider 时为 unavailable
  diagnostics: DiagnosticAPI;
  source: SourceAPI;
  config: Readonly<MacroConfig>;
  evaluate(expr: ASTNode): ASTNode;
  optimize(node: ASTNode): ASTNode;
}

interface ASTFactory {
  identifier(name: string): Identifier;
  literal(value: string | number | boolean | null): Expression;
  call(callee: Expression, args: Expression[]): CallExpression;
  binary(op: string, left: Expression, right: Expression): BinaryExpression;
  uniqueIdentifier(hint?: string): Identifier;
  block(statements: Statement[]): BlockStatement;
}
```

### 7.3 Quote / Template

``` ts
export const add = defineMacro({
  kind: "call",
  expand(ctx, input) {
    const [a, b] = input.arguments;
    return ctx.quote`${a} + ${b}`;
  }
});
```

Quote 用于以接近源代码的形式构造 AST；插值位置必须插入 AST
节点，而不是把节点打印成字符串再解析。模板内部静态语法由 Parser
解析，插值节点由 Quote API 进行类型与上下文检查。AST Factory
则用于动态、条件式和复杂节点构造。

### 7.4 输入参数模型

Call 宏输入至少包含
callee、arguments、typeArguments、调用节点、作用域与源位置；Tagged
宏输入至少包含 tag、quasi 静态片段、expressions
插值节点及源位置。参数默认以 AST 形式传递，只有宏显式调用受控 evaluate
时才进行编译期求值。

## 8. 类型系统与 TypeProvider

### 8.1 两层类型能力

| 层级 \| 能力 \| 实现 \|

| --- \| --- \| --- \|

| 基础层（V0.1） \| 宏签名、参数提示、返回类型与泛型声明 \| 用户
  `.d.ts` + TypeScript/IDE 自身类型系统 \|

| 增强层（可选） \|
  读取表达式类型、返回类型、泛型实参、可赋值性并据此生成 AST \|
  TypeProvider 接口 + TypeScript Provider \|

| 默认行为 \| 不依赖类型信息的宏可正常运行 \| NoopTypeProvider \|

声明文件能让 TypeScript
推断宏调用表达式的静态类型，但它本身不是类型检查引擎。对于
`optimize(getValue())`，JSMacro Core 只看到调用 AST，不能仅凭 `.d.ts`
推断 `getValue()` 的返回类型。需要读取真实表达式类型时，必须连接
TypeProvider。

### 8.2 TypeProvider 接口

``` ts
interface TypeProvider {
  getType(node: ASTNode): TypeInfo | undefined;
  getReturnType(node: ASTNode): TypeInfo | undefined;
  getTypeArguments(node: ASTNode): TypeInfo[] | undefined;
  isAssignableTo(source: TypeInfo, target: TypeInfo): boolean | undefined;
}

interface TypeInfo {
  kind: string;
  name?: string;
  nullable?: boolean;
  arguments?: TypeInfo[];
  properties?: Array<{ name: string; type: TypeInfo; optional?: boolean }>;
}
```

TypeInfo 是 JSMacro 定义的只读、可序列化类型描述，不暴露 TypeScript 内部
Type 对象。TypeScript Provider 可以在独立包中使用 Compiler API 或
Language Service；未来也可实现其他语言服务 Provider。

### 8.3 宏能力声明与降级

``` ts
export const serialize = defineMacro({
  kind: "call",
  requires: ["types"],
  expand(ctx, input) {
    const type = ctx.types.getType(input.arguments[0]);
    if (!type) return ctx.diagnostics.error("serialize 需要可用的类型信息");
    return generateSerializer(ctx, type, input.arguments[0]);
  }
});
```

宏可声明 `requires: ["types"]`。没有 Provider
时，编译器应给出明确诊断，或执行宏定义明确提供的
fallback；不能悄悄伪造类型。普通宏不应因项目未安装 TypeScript
而受到影响。

### 8.4 泛型与上下文类型边界

V0.1 的 `.d.ts` 泛型签名可让 IDE
对宏调用进行常规泛型推断。宏读取具体调用点的实例化类型属于 TypeProvider
能力。宏位于泛型函数定义内部时，类型参数可能仍是未具体化的
`T`；不能假设同一函数体会自动针对每个调用点展开成多个专门版本。泛型专门化应作为独立的后续能力设计。上下文类型属于可选信息，Provider
无法提供时必须返回 unavailable，而不是猜测。

## 9. 编译流程与宏展开算法

### 9.1 编译阶段

1.  Load Config：加载配置、宏包元信息和编译选项。
2.  Parse：解析源文件，生成统一 AST。
3.  Resolve Modules：解析模块导入与符号绑定。
4.  Build Macro Registry：合并内置、项目和第三方宏，检查冲突。
5.  Discover Macro Calls：根据符号身份和调用节点 kind 识别宏。
6.  Prepare Type Services：按需连接 TypeProvider。
7.  Execute & Expand：在隔离 Runtime 中执行宏，获得 AST 输出。
8.  Validate AST：校验返回节点、语法位置、宏导入与作用域。
9.  Re-expand：对新生成节点中的宏调用按规则继续展开。
10. Optimize：执行安全、可配置的 AST 优化。
11. Emit：生成标准 JS/TS 与 Source Map。
12. Downstream Check：由用户现有
    TypeScript/构建流程执行最终类型检查与打包。

### 9.2 展开顺序

采用确定性的递归展开：先处理宏输入中已有的内层宏调用，再执行外层宏；宏生成的新节点再次进入宏发现流程。设置最大展开深度、单文件宏调用数和总执行预算。检测重复状态或循环展开时产生诊断，避免无限递归。具体顺序必须写入规范并通过测试固定。

### 9.3 AST 替换与类型检查

Core 不负责复制完整 TypeScript TypeChecker。若启用 TypeScript
Provider，宏展开读取的是当前 Program/快照的类型信息；AST
修改后旧类型结果不能被视为新节点的有效类型。展开完成后，应由下游
TypeScript 检查器对输出或更新后的 Program 重新检查。增量 Provider
可在后续版本优化成本。

### 9.4 宏导入消除

编译器必须追踪每个导入绑定的用途。纯宏导入在宏展开后移除；混合导入只移除已被宏消费的绑定，保留仍被运行时代码使用的真实值导入。未注册的导入按普通模块处理或根据配置报出宏解析诊断，不能仅凭名字消除。

## 10. 语义正确性与宏卫生

### 10.1 语义保持

宏转换必须尽可能保持 JavaScript
的可观察语义。尤其需要关注表达式求值次数、求值顺序、副作用、getter、异常、this、arguments、闭包、变量提升、作用域和异步行为。任何优化若无法证明语义安全，应保留原
AST 或拒绝转换。

### 10.2 防止重复求值

``` ts
// 危险：value() 可能被执行两次
const result = macro(value());

// 生成代码需要时，先绑定唯一临时变量
const _value$1 = value();
const result = _value$1 + _value$1;
```

宏 API 应提供 `uniqueIdentifier()`
与临时变量辅助能力。宏作者必须明确输入是否可重复使用；对可能有副作用的表达式，编译器不得默认复制
AST 就等于安全复制求值。

### 10.3 Hygiene

生成标识符必须避免与用户作用域冲突。V0.1
至少提供作用域感知的唯一标识符生成器，并保证生成节点绑定到预期符号。更完整的卫生宏语义（如引入上下文、捕获规则）可在后续版本定义。

## 11. 编译期 Runtime 与安全模型

### 11.1 隔离原则

宏是编译期执行的用户代码，因此不能默认继承构建进程的全部权限。宏 Runtime
应与宿主构建进程隔离，提供显式能力授权、资源限制和可审计的执行记录。

| 能力 \| 默认策略 \|

| --- \| --- \|

| 纯计算、字符串处理 \| 允许 \|

| AST 操作、类型查询 \| 允许（按 Provider 能力） \|

| 读取项目文件 \| 显式授权，限定项目根目录与只读范围 \|

| 写入文件 \| 默认禁止；若未来开放必须单独授权并限定输出目录 \|

| 网络请求 \| 禁止 \|

| 环境变量 \| 禁止；通过显式配置白名单注入 \|

| 子进程 / 任意系统命令 \| 禁止 \|

| 动态加载未声明模块 \| 禁止或严格白名单 \|

| 无限循环 / 递归 \| 通过超时、指令预算与递归深度限制阻断 \|

### 11.2 资源限制

-   单宏执行时间上限。
-   单次编译总宏执行预算。
-   内存与 AST 节点数量限制。
-   最大宏展开深度与最大生成代码规模。
-   宏执行失败时提供宏调用栈、宏来源和原始调用位置。

### 11.3 可重复构建

宏输出应尽可能确定。文件系统扫描、时间、随机数、环境变量等外部输入必须通过受控
API 显式提供，并参与缓存键。对非确定性宏可要求声明 `cache: false`
或指定依赖项，避免错误复用缓存结果。

## 12. Source Map、诊断与调试

### 12.1 Source Map

代码生成必须输出标准 Source
Map。宏生成节点应携带来源映射策略：默认映射到宏调用位置；Quote
静态片段可映射到宏定义模板位置；插入的原始参数节点尽可能保留原始源码位置。映射策略需明确，避免调试时所有生成代码都指向文件开头。

### 12.2 诊断

诊断至少包含错误码、级别、消息、文件位置、宏调用位置、宏定义位置、展开链和修复建议。宏执行异常应转换为编译诊断，不直接泄露
Runtime 内部堆栈或宿主机敏感信息。

### 12.3 调试能力

-   `--explain-macros`：列出宏注册和识别结果。
-   `--expand`：输出宏展开后的中间代码。
-   `--trace-macros`：显示宏调用、耗时和展开链。
-   `--no-cache`：禁用宏缓存以便排查。
-   IDE 插件后续可提供宏展开预览与源映射跳转。

## 13. 缓存、增量编译与性能

### 13.1 缓存层级

-   宏模块缓存：按宏文件内容、依赖和 Runtime 版本缓存加载结果。
-   宏展开缓存：按宏实现 hash、输入 AST hash、配置、Provider
    版本与显式外部依赖缓存输出 AST。
-   文件编译缓存：按源文件、解析配置、宏注册表和依赖关系缓存编译结果。
-   类型缓存：由 TypeProvider 自行管理，并提供失效版本或快照标识。

### 13.2 缓存正确性

缓存键必须包含影响结果的所有输入。宏若读取文件，应将文件路径与内容 hash
作为依赖；若依赖环境配置，应使用白名单变量值参与
hash。宏不得在未声明的情况下依赖系统时间、随机数或网络响应。

### 13.3 增量编译

V0.1
先以文件级缓存和依赖失效为目标，不追求复杂的跨文件增量类型分析。后续根据构建工具提供的模块图，仅重新解析、展开受影响文件；TypeScript
Provider 可利用自身 Language Service/Program 增量能力。

## 14. 包规范、配置与构建工具集成

### 14.1 Monorepo 建议

``` ts
jsmacro/
├── packages/
│   ├── core/                 # AST、Parser Adapter、Resolver、Expander、Codegen
│   ├── runtime/              # 隔离宏执行环境
│   ├── type-provider-api/    # Provider 接口与 TypeInfo
│   ├── type-provider-ts/     # 可选 TypeScript Provider
│   ├── macros/               # 官方通用宏集合
│   ├── macros-html/          # HTML/CSS 宏
│   ├── macros-types/         # 类型驱动宏
│   ├── adapter-vite/
│   ├── adapter-rollup/
│   ├── adapter-webpack/
│   └── cli/
└── examples/
```

### 14.2 配置示例

``` ts
import { defineConfig } from "jsmacro";
import { optimize, match, devOnly } from "@jsmacro/macros";

export default defineConfig({
  macros: { optimize, match, devOnly },
  types: {
    provider: "typescript", // 可选
  },
  runtime: {
    timeout: 1000,
    maxExpansionDepth: 64,
  },
  sourcemap: true,
});
```

配置格式应支持静态可分析的 JS/TS
配置文件，并限制配置执行权限。Vite、Rollup、Webpack Adapter
只负责把模块与编译请求交给 Compiler
Core；核心编译语义不能散落在各构建插件中。

### 14.3 运行时依赖边界

最终应用不应依赖宏 Runtime。JSMacro 的核心、宏 Runtime、TypeProvider
和构建 Adapter
属于开发/构建依赖。宏导入在编译后被消除；生成代码只依赖标准 JavaScript
或用户明确使用的运行时库。

## 15. 内置宏与应用场景

### 15.1 优先场景

| 场景 \| 示例宏 \| 编译期价值 \| 优先级 \|

| --- \| --- \| --- \| --- \|

| 静态代码生成 \| json、match、devOnly \|
  静态数据生成、语言结构转换、环境代码裁剪 \| V0.1 \|

| 模板与 DSL \| html、css、sql \| 解析、静态检查、压缩、参数化与代码生成
  \| V0.2 \|

| 类型驱动生成 \| schema、serialize、deserialize \|
  根据类型生成校验、序列化与反序列化实现 \| V0.3+ \|

| 工程元数据 \| routes、glob、registry \|
  根据文件结构生成静态路由、注册表与模块映射 \| 后续插件 \|

### 15.2 值得优先做的内置宏

-   `json()`：编译期生成静态 JSON 数据。
-   `match()`：将受限模式匹配表达式转换为标准分支代码。
-   `devOnly()` / `prodOnly()`：按构建环境裁剪代码。
-   `html()` / `css()`：编译模板并执行静态检查。
-   `sql()`：解析 SQL、生成参数化查询并校验插值边界。
-   `schema<T>()` / `serialize<T>()`：在 TypeProvider 可用时根据类型生成
    Schema 与序列化代码。

### 15.3 不应过早投入的方向

`minify()` 应交给成熟压缩器；`inline()` 与 `unroll()`
需要复杂语义分析且收益不确定；`optimize()` 的定位应是提供可扩展的 AST
变换入口，而不是承诺取代现有优化器。JSMacro
应补充现有工具，而非重复实现它们的强项。

### 15.4 产品价值判断

一个宏的价值不只取决于减少多少运行时指令，也取决于它减少了多少需要人工维护的重复代码，以及是否能把静态错误提前到构建期。Schema
与类型同步、SQL 静态检查、路由生成和 DSL 校验是更有说服力的价值场景。

## 16. MVP、版本路线图与验收标准

### 16.1 V0.1：验证核心闭环

1.  Parser Adapter 与统一 AST 最小实现。
2.  `defineMacro()`、项目配置和宏注册表。
3.  Macro Import 虚拟导出解析。
4.  Call 宏与 AST 参数传递。
5.  Quote / AST Factory 基础能力。
6.  宏 Runtime 隔离、超时和展开深度限制。
7.  AST 替换、代码生成和 Source Map。
8.  `.d.ts` 类型声明示例；TypeProvider 可先不实现或提供 Noop。

### 16.2 V0.1 验收标准

-   `import { macroName } from "jsmacro"` 能被配置正确解析为宏。
-   同名普通运行时函数不会被误识别为宏。
-   宏参数以 AST 形式传递，宏展开后输出合法标准 JS。
-   宏导入不会残留为无效运行时依赖。
-   对重复求值、变量冲突、异常和作用域有测试保护。
-   Source Map 能定位回宏调用或原始参数。
-   超时、无限递归和未授权能力会被阻止并产生可读诊断。

### 16.3 分阶段路线图

| 阶段 \| 目标 \| 交付重点 \|

| --- \| --- \| --- \|

| V0.1 核心闭环 \| 证明宏系统可用 \| Call
  宏、注册表、AST、Quote、Runtime、Codegen、Source Map \|

| V0.2 模板与 DSL \| 证明多种调用形态 \| Tagged Template、HTML/CSS/SQL
  示例、静态诊断 \|

| V0.3 类型服务 \| 证明类型驱动生成 \| TypeProvider API、TypeScript
  Provider、TypeInfo 与类型宏 \|

| V1.0 生态化 \| 形成可发布平台 \| 宏包规范、官方宏包、构建
  Adapter、缓存、文档与调试工具 \|

### 16.4 三个优先技术验证

-   泛型与调用点类型：验证 TypeScript Provider
    能否在目标用法下提供稳定的类型信息；不能提供时定义明确降级行为。
-   宏导入与 IDE：验证虚拟扩展导出、`.d.ts` 与普通 TypeScript Language
    Service 的协作边界。
-   语义保持：建立求值次数、求值顺序、this、闭包、作用域、异常和 Source
    Map 的回归测试。

## 17. 风险、边界与开放问题

| 风险 \| 影响 \| 应对 \|

| --- \| --- \| --- \|

| Parser 与 AST 兼容 \| 不同 JS/TS 语法与 Parser 版本可能造成差异 \|
  稳定 AST 抽象、限定支持版本、Adapter 一致性测试 \|

| 类型信息缺失或不完整 \| 类型宏无法安全生成代码 \| TypeProvider
  可选、明确 unavailable、提供诊断/fallback \|

| 宏展开循环 \| 编译挂起或输出膨胀 \|
  展开深度、预算、循环检测与最大节点数 \|

| 语义变化 \| 宏生成代码产生隐蔽 Bug \|
  保守转换、唯一临时变量、语义回归测试 \|

| 宏代码安全 \| 构建环境被不可信宏影响 \| 隔离
  Runtime、最小权限、超时与资源限制 \|

| 生态工具认知不一致 \| IDE、Linter、Formatter
  可能把虚拟导出当运行时导出 \|
  提供声明文件、语言服务扩展与构建前处理集成 \|

| 宏包冲突与供应链 \| 扩展导出冲突或恶意宏 \|
  唯一身份、版本锁定、权限声明、审计与可复现构建 \|

### 17.1 明确的技术边界

`.d.ts` 解决的是开发时静态签名，不会自动给 JSMacro Core
提供表达式的完整语义类型。无 TypeProvider 时，JSMacro 仍可运行普通 AST
宏，但不能声称支持任意类型驱动代码生成。宏展开后的类型正确性仍应由用户的
TypeScript 检查流程验证。

### 17.2 待 RFC 进一步冻结的细节

-   虚拟导出与实际运行时 `jsmacro` 包的模块解析和声明文件生成机制。
-   Parser Adapter 的首选实现、TSX/装饰器/实验语法支持矩阵。
-   Quote 插值在表达式、语句、声明和模板上下文中的精确规则。
-   `call`、`tagged`、`declaration` 三种宏输入/输出的完整类型定义。
-   宏包签名、权限声明、版本兼容与缓存依赖清单格式。
-   TypeProvider 与宏展开之间的快照、失效和增量更新协议。

## 结论

JSMacro 最合理的产品形态，是一个独立、可扩展、以 AST
为中心的编译期元编程平台：合法 JS/TS 语法作为宏载体，统一 `jsmacro`
导入体验承载扩展，`defineMacro()` 统一注册，Call 与 Tagged Template
满足不同任务，`.d.ts` 提供开发时类型体验，TypeProvider
在需要时提供真实类型语义，隔离 Runtime 执行宏，最终生成标准 JavaScript。

实现策略应坚持先小后大：先完成普通宏的可靠展开与静态代码生成，再实现
HTML/CSS/SQL 等 DSL，最后通过可选 TypeProvider
做类型驱动生成。与其一开始重造 TypeScript
类型系统或追求大量内置优化宏，不如把宏身份、AST
语义、安全边界、可复现构建和开发者体验打牢。

## 附录 A：核心术语

| 术语 \| 定义 \|

| --- \| --- \|

| Macro Import \| 通过合法 import
  语法引入宏；编译器按符号与注册信息识别宏。 \|

| Virtual Export Space \|
  由核心包、项目配置与宏包共同构成的编译期虚拟导出集合。 \|

| Macro Registry \| 宏唯一身份、导出名、kind、实现入口与元信息的注册表。
  \|

| Unified AST \| JSMacro 对底层 Parser AST 的稳定抽象。 \|

| Quote \| 通过模板和 AST 插值构造 AST 的 API。 \|

| TypeProvider \| 为宏提供可选类型查询能力的适配接口。 \|

| Macro Runtime \| 隔离执行编译期宏逻辑的环境。 \|

| Hygiene \| 避免宏生成标识符意外捕获或冲突的机制。 \|

## 附录 B：参考会话决策依据

本白皮书依据用户上传的《设计JS宏编译器.pdf》（108
页）重构。核心决策主要对应原会话第 73--83 页的独立 Compiler
Core、声明文件与 TypeProvider、统一 jsmacro 虚拟导出方案；第 84--93
页的内置宏与应用价值讨论；第 94--97 页的 Call/Tagged Template
统一注册设计；第 98--108 页的场景评估、MVP 优先级与风险判断。文档对早期
TypeScript Compiler API
深度耦合方案作了版本演进说明，以后半段决策为设计基线。
