# 26 · MVP、路线图、验收与风险（Roadmap）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. V0.1：验证核心闭环

1. Parser Adapter 与统一 **JS** AST 最小实现。
2. `defineMacro()`、项目配置与宏注册表。
3. Macro Import 虚拟导出解析。
4. Call 宏与 AST 参数传递。
5. Quote / AST Factory 基础能力。
6. 宏 Runtime 在当前 Node 进程内直接加载执行，支持异步与 I/O。
7. AST 替换、代码生成与 Source Map。
8. 项目配置示例；无类型服务。

### V0.1 验收标准

- `import { macroName } from "jsmacro"` 能被配置正确解析为宏；
- 同名普通运行时函数不会被误识别为宏；
- 宏参数以 AST 形式传递，展开后输出合法标准 JS；
- 宏导入不残留为无效运行时依赖；
- 对重复求值、变量冲突、异常、作用域有测试保护；
- Source Map 能定位回宏调用或原始参数；
- 循环展开由 `JS0100` 阻断并产生可读诊断；异步异常/Promise rejection 被捕获并报 `JS0102`；
- 外部输入可通过 `dependencies` / `stateDependencies` 声明进入缓存键；宏作者可用 `cache: false` 关闭缓存。

## 2. 分阶段路线图

| 阶段 | 目标 | 交付重点 |
| --- | --- | --- |
| V0.1 核心闭环 | 证明宏系统可用 | Call 宏、注册表、AST、Quote、Runtime、Codegen、Source Map |
| V0.2 模板与 DSL | 证明多种调用形态 | Tagged Template、HTML/CSS/SQL 示例、静态诊断 |
| V1.0 生态化 | 形成可发布平台 | 宏包规范、官方宏包、构建 Adapter、缓存、调试工具、`declaration` 宏、RFC 冻结；开放类型、Kind 注册表、CompilerPlugin、三阶段/共享状态/产物、`ctx.invoke`、命名空间/options/mode、`routes`/`glob`/`registry`、异步宏与宿主 API 访问（I/O、网络等）；**TypeScript 用户 transpile-first 工具链说明** |
| V1.1 增强 | 深化扩展能力 | 完整 Hygiene（引入上下文/显式捕获）、细粒度跨文件增量、IDE 预览、调试器增强 |

> 注：JSMacro 的作用域只有 JavaScript。类型驱动生成（原 V0.3）已整体移除，不再列入路线图（见 [../05-reference/decisions.md](../05-reference/decisions.md) ADR-013）。

## 3. 优先技术验证

| 验证 | 目标 | 失败降级 |
| --- | --- | --- |
| 宏导入与工具链 | 虚拟导出与 transpile-first 顺序下的模块解析 | 生成配置示例与 Adapter 顺序说明 |
| 语义保持 | 求值次数/顺序、this、闭包、作用域、异常、Source Map | 建立回归测试门禁 |
| Source Map 链式合成 | TS→JS 与 JS→JS 两层 map 能否正确合成 | 提供 map 合成工具或降级为粗粒度映射 |

## 4. 内置宏优先级

| 场景 | 示例宏 | 编译期价值 | 优先级 |
| --- | --- | --- | --- |
| 静态代码生成 | json、match、devOnly、prodOnly | 静态数据生成、结构转换、环境代码裁剪 | V0.1 |
| 模板与 DSL | html、css、sql | 解析、静态检查、压缩、参数化与代码生成 | V0.2 |
| 工程元数据 | routes、glob、registry | 按文件结构生成静态路由、注册表与模块映射 | V1.0 |

值得优先做的内置宏：

- `json()`：编译期生成静态 JSON 数据；
- `match()`：受限模式匹配转标准分支代码；
- `devOnly()` / `prodOnly()`：按构建环境裁剪代码；
- `html` / `css`（Tagged Template）：编译模板并静态检查；
- `sql`（Tagged Template）：解析 SQL、参数化查询、校验插值边界；
- `routes()` / `glob()`：按文件结构生成静态路由与模块映射。

**不应过早投入**：

- `minify()` 交给成熟压缩器；
- `inline()` / `unroll()` 需复杂语义分析、收益不确定；
- `optimize()` 定位为可扩展 AST 变换入口，不承诺取代现有优化器；
- `schema<T>()` / `serialize<T>()` 等类型驱动宏已随 JS-only 决策移除。

## 5. 风险登记册（冻结）

| 风险 | 影响 | 应对 | 级别 |
| --- | --- | --- | --- |
| Parser 与 AST 兼容 | 不同 JS 语法与 Parser 版本差异 | 稳定 AST 抽象、限定支持版本、Adapter 一致性测试 | 中 |
| 宏展开循环 | 编译挂起/输出膨胀 | 宏展开链循环检测（`JS0100`）、输出校验；不设深度、调用次数或节点数上限，宏自身死循环由宏作者负责 | 高 |
| 语义变化 | 生成代码隐蔽 Bug | 保守转换、唯一临时变量、语义回归测试 | 高 |
| 宏代码安全 | 恶意宏拥有构建进程权限 | 默认信任模型 + 锁文件 + 只安装可信宏包；不审查、不验签 | 中 |
| TS 转译顺序错误 | 宏看到 TS 节点或泛型实参被擦除 | 文档强制 transpile-first；Parser 遇到 TS 语法报可读语法错误并提示先转译 | 高 |
| Source Map 链式合成 | 调试定位不准 | map 合成工具 / 粗粒度降级 | 中 |
| 工具认知不一致 | IDE/Linter/Formatter 把虚拟导出当运行时导出 | 配置文档与 Adapter 集成 | 中 |
| 宏包冲突与供应链 | 导出冲突或恶意宏 | 唯一身份、版本锁定、可信 registry、可复现构建 | 中 |

## 6. 明确的技术边界

- JSMacro **只处理 JavaScript**；TS 必须先 transpile；
- 没有类型信息：宏不能读取表达式类型、泛型实参或生成类型声明；
- 全部类型检查由用户的 TS 流程在 transpile 阶段完成；
- 宏展开后的 JS 不再具备类型信息，由打包器继续处理；
- Core 不替代压缩器、类型检查器或打包器。
