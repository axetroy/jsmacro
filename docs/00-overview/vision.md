# 01 · 定位与目标（Vision）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 项目定位

JSMacro 是建立在 JavaScript 语法之上的**编译期宏平台**。它将宏定义、宏解析、AST 转换、编译期执行与代码生成组织成一条独立工具链。

- 宏调用在编译期被消除，产物是**可由标准 JavaScript Runtime 执行的代码**；
- 目标环境**不需要**安装 JSMacro Runtime；
- 宏作者以**普通 JS 模块**形式编写转换逻辑，无需编写编译器插件；
- Core **只处理 JavaScript**，不识别 TypeScript 语法。

一句话定位：**让开发者用合法的 JS 语法，获得可控、可发布、可复现的编译期代码生成能力。**

### 1.1 TypeScript 用户路径

JSMacro 不解析 TypeScript。使用 TS 的项目必须先把 `.ts` / `.tsx` 转译为 JS，再把产物交给 JSMacro：

```text
.ts / .tsx  --tsc / esbuild / swc-->  .js  --jsmacro-->  .js + sourcemap  --bundler-->  bundle
```

**顺序不可颠倒**：JSMacro 必须在 transpile 之后运行，因为它只认识 JS AST。转译必须保留宏调用（call / tagged template），泛型类型参数会被擦除，宏无法读取任何类型信息。Source Map 需要由工具链链式合成（TS→JS 的 map + JSMacro 的 JS→JS map）。

## 2. 要解决的问题

| 问题 | 现状 | JSMacro 的方案 |
| --- | --- | --- |
| 静态信息在运行时才解析/注册 | 启动时做无意义的字符串解析与注册 | 编译期展开为静态代码，零启动成本 |
| 校验器 / 序列化器 / 路由表重复 | 人工维护，易与文件结构漂移 | 由工程元数据或静态结构在编译期生成 |
| HTML/CSS/SQL 等嵌入式 DSL | 缺少统一的编译期解析与检查入口 | Tagged Template 宏统一解析、校验、参数化、生成 |
| 想扩展语言表达能力 | 需修改 JS 引擎或引入非法语法 | 合法调用语法 + 编译期 AST 转换 |
| AST 工具要求写插件 | 学习成本高、与构建工具强耦合 | `defineMacro()` 以普通模块形式编写转换 |

## 3. 非目标（Non-goals）

明确不做，以避免范围失控：

1. **不处理 TypeScript**：TS 必须先由外部工具转译为 JS。
2. **不提供类型信息**：没有 TypeProvider、没有泛型实参、没有类型驱动生成。
3. **不生成 `.d.ts`**：宏的产物是 JS；类型声明由用户自行维护。
4. **不取代** Babel、SWC、Vite 或打包器。
5. **不以字符串替换**作为宏转换的主要机制。
6. **不以手写 Parser 为目标**：核心定义 Parser/AST 边界，首版复用成熟解析器。
7. **不重复实现压缩器**：`minify()` 等交给成熟工具。
8. **不做最终类型检查**：这是用户 TS 流程的职责，JSMacro 不介入。

## 4. 设计原则

| 原则 | 含义 |
| --- | --- |
| 合法 JS 语法优先 | 任何写法都必须能被现有 JS Parser、IDE、Linter、Formatter 直接接受 |
| 仅 JavaScript | Core 不认识 TS 节点；类型相关复杂度不进入核心 |
| 符号身份而非名字 | 宏识别基于模块解析与导入绑定，绝不按函数名猜测 |
| AST 而非文本 | 转换在结构化 AST 上进行，保留源位置与语法上下文 |
| 核心最小 | Core 只有 JS AST / Parser Adapter；无类型服务 |
| 默认信任 | 宏与插件在当前 Node 进程内以完整权限运行，不设 VM/Worker、能力门禁、资源限制或审查，由宏作者负责 |
| 可复现 | 外部输入可通过 `dependencies` / `stateDependencies` 声明进入缓存键；未声明由宏作者通过 `cache: false` 或 CI 双构建自行保证 |
| 语义保守 | 无法证明安全的转换必须保留原 AST 或报错，不得静默改变行为 |

## 5. 产品价值判断

一个宏的价值不只取决于减少多少运行时指令，更取决于：

- 减少了多少需要人工维护的重复代码；
- 能否把静态错误**提前到构建期**；
- 能否让代码与工程结构保持同步。

因此优先场景是：SQL 静态检查、路由生成、DSL 校验、静态代码生成——而非微优化或类型同步。详见 [../04-quality/roadmap.md](../04-quality/roadmap.md) 的内置宏优先级。
