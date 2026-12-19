# 11 · 语义正确性与宏卫生（Hygiene）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 语义保持

宏转换必须尽可能保持 JavaScript 的**可观察语义**。重点：

| 关注点 | 要求 |
| --- | --- |
| 求值次数 | 参数表达式不得被隐式重复求值 |
| 求值顺序 | 保持源码中的从左到右顺序 |
| 副作用 | 不得复制含副作用的表达式 |
| getter / setter | 不得把属性访问拆成多次 |
| 异常 | 不得改变异常抛出时机与类型 |
| `this` / `arguments` | 不得改变函数上下文绑定 |
| 闭包 / 变量提升 | 不得改变捕获关系与提升行为 |
| 作用域 | 生成标识符不得与用户变量冲突 |
| 异步 | 不得改变 await / 微任务时序 |

**原则**：任何优化若无法证明语义安全，应保留原 AST 或拒绝转换并报诊断。

## 2. 防止重复求值（强制）

```js
// 危险：value() 可能被执行两次
const result = macro(value());

// 正确（表达式位置）：用箭头函数 IIFE 绑定唯一临时变量
const result = ((_value$1) => _value$1 + _value$1)(value());
```

- 宏 API 提供 `ctx.uniqueIdentifier()` 与 `ctx.ast.arrow()` / `ctx.ast.call()` 作为临时绑定辅助。
- `call` / `tagged` 宏只能返回 `Expression`，必须在表达式内完成绑定（如箭头函数 IIFE 或逗号表达式）；`declaration` 宏可直接生成 `const` 等语句。
- 编译器不得默认认为复制 AST 等于安全复制求值。
- 由 Expander 的 AST Validation 检测（完整检查清单见 [pipeline.md](./pipeline.md) §8）：若输出中同一输入节点（含 `clone()` 得到的副本）出现多次且来源为「副作用候选」（CallExpression、NewExpression、MemberExpression、AssignmentExpression、AwaitExpression、YieldExpression、UpdateExpression、TaggedTemplateExpression），则报 `JS0500`。

### 2.1 副作用候选判定（冻结）

```js
// 伪代码：副作用候选判定，非实际实现代码
function hasSideEffect(node) {
  switch (node.type) {
    case "CallExpression":
    case "NewExpression":
    case "AssignmentExpression":
    case "UpdateExpression":
    case "AwaitExpression":
    case "YieldExpression": return true;
    case "MemberExpression": return true;          // 保守：可能触发 getter
    case "TaggedTemplateExpression": return true;
    default: return node.children.some(hasSideEffect);
  }
}
```

## 3. Hygiene 规则（V1.0 冻结）

| 规则 | 实现 |
| --- | --- |
| 唯一标识符 | `ctx.uniqueIdentifier(hint)` 基于作用域生成，保证不与用户/其它宏冲突 |
| 命名格式 | `_${hint}$${counter}`（如 `_value$1`），counter 在编译单元内单调 |
| 作用域感知 | Expander 为每个宏调用建立 `ScopeRef`，生成标识符绑定到该作用域 |
| 符号解析 | 生成节点的标识符必须绑定到预期符号；未绑定引用报 `JS0501` |
| 导入隔离 | 宏生成代码如需引用模块，应使用显式生成的 import，不复用用户局部绑定 |

### 3.1 捕获避免示例

```js
// 用户代码
const x = 1;
const y = macro(x);

// 危险：宏生成 let x = 2 会捕获用户 x
// 正确：生成唯一名
const _tmp$1 = 2;
const y = _tmp$1 + 1;
```

V1.0 提供**作用域感知的唯一标识符生成器**与未绑定引用检查。更完整的卫生宏语义（如引入上下文、显式捕获规则）列为 V1.1 后续能力。

## 4. 转换安全等级

| 等级 | 含义 | 示例 |
| --- | --- | --- |
| Safe | 纯结构变换，无求值影响 | `optimize(1+2)` → `3` |
| Conditional | 需临时绑定保证单次求值 | `macro(value())` |
| Unsafe | 无法证明安全 | 跨作用域内联、重排副作用表达式 |

Unsafe 转换一律拒绝并报 `JS0502`，不得静默执行。

## 5. 回归测试要求

每次发布必须运行以下语义回归用例（见 [../04-quality/diagnostics.md](../04-quality/diagnostics.md)）：

- 求值次数：`macro(value())` 中 `value` 只调用一次；
- 求值顺序：多参数宏保持从左到右；
- `this` / `arguments`：宏不改写函数上下文；
- 闭包 / 提升：生成变量不意外遮蔽；
- 异常：抛出时机与原始代码一致；
- 异步：`await` 不被复制或重排；
- Source Map：生成节点映射回调用或原始参数位置。
