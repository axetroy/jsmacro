# 12 · 代码生成与 Source Map（Codegen）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 代码生成规范

Code Generator 接收校验后的统一 AST，输出：

- **标准 JavaScript**（JSMacro 不输出 TypeScript）；
- 标准 Source Map（VLQ，版本 3）；
- 可选的展开中间代码（`--expand` 调试用）。

要求：

- 宏调用与宏导入在输出中被**完全消除**；
- 生成代码不得依赖任何 JSMacro Runtime；
- 输出保持下游打包器可继续处理的结构；
- 格式（缩进、引号、分号）默认接近输入风格。

## 2. Source Map 映射策略（冻结）

每个 AST 节点带 `origin`（见 [../01-language/ast-quote-context.md](../01-language/ast-quote-context.md) 第 2 节）。映射规则：

| 节点来源 | 映射目标 | 说明 |
| --- | --- | --- |
| `{ kind: "source" }` | 原始源码位置 | 原样保留，插值参数节点优先走此规则 |
| `{ kind: "quote", templateSpan }` | 宏定义模板位置 | Quote 静态片段映射到 `.macro.js` 中的模板文字 |
| `{ kind: "synthetic", macroId }` | **宏调用位置**（`MacroCall.span` 的起点） | 默认策略，避免所有生成代码指向文件开头；`synthetic` 自身不带 span，由 Core 在写回时按所属调用解析 |

### 2.1 策略细节

- 宏生成节点默认映射到**宏调用位置**；调用方能在调试器中定位到 `optimize(...)` 这一行。
- Quote 中的静态语法片段保留模板定义位置，便于宏作者调试模板本身。
- 插入的原始参数节点（`${a}`）尽可能保留其原始源码位置。
- 临时绑定节点（`_value$1`）映射到宏调用位置。
- 禁止「所有生成代码都指向文件第 1 行第 0 列」的行为；校验阶段检查此反模式并报 `JS0600`。

## 3. 映射示例

```js
// 源码
const total = optimize(10 * 20 + 30);   // 行 5

// 输出
const total = 230;                      // Source Map → 行 5（宏调用位置）
```

```js
// Quote 模板（宏定义中）
return ctx.quote`${a} + ${b}`;          // 宏定义行 12

// 输出 '+', 片段 Source Map → 宏定义行 12；a/b 保留调用点位置
```

## 4. 消除验证

Emit 前执行检查：

- 不存在指向宏导入绑定的标识符引用；
- 不存在未展开的宏调用节点；
- 输出 AST 中不残留 `MacroInput` / MacroContext 相关的合成节点；
- 违反任一项报 `JS0601` 并阻止该文件输出（其它成功文件可正常输出，见 [partial-compilation.md](./partial-compilation.md)）。

## 5. 下游处理与 Source Map 链

JSMacro 输出标准 JS 与 Source Map，不执行类型检查。TypeScript 项目的类型检查在 transpile 阶段完成，产物再交给打包器：

```text
.ts --tsc/esbuild--> .js + map1 --jsmacro--> .js + map2 --bundler--> bundle
```

最终 Source Map 由工具链链式合成 `map1 + map2`（见 [../03-tooling/integrations.md](../03-tooling/integrations.md)）。
