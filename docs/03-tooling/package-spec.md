# 23 · 宏包规范与 Monorepo（Package Spec）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)

## 1. 宏包清单（package.json `jsmacro` 字段，冻结）

```json
{
  "name": "@scope/my-macros",
  "version": "1.0.0",
  "main": "./index.js",
  "jsmacro": {
    "entry": "./index.js",
    "exports": {
      "html": { "kind": "tagged", "file": "./macros/html.macro.js" },
      "css": { "kind": "tagged", "file": "./macros/css.macro.js" }
    },
    "compat": ">=1.0.0 <2.0.0",
    "kinds": { "statement": "./kinds/statement.js" },
    "plugin": "./plugin.js",
    "diagnosticPrefix": "MYMAC",
    "dependencies": {
      "files": ["./templates/**/*.html"],
      "env": ["NODE_ENV"],
      "macros": ["@scope/base-macros@^1.0.0"]
    }
  }
}
```

字段说明：

| 字段 | 含义 |
| --- | --- |
| `entry` | 宏包编译期入口（仅注册元信息） |
| `exports` | 导出名 → `{ kind, file, phase? }`，决定宏身份、调用形态与阶段；`phase` 缺省为 `transform` |
| `compat` | 兼容的 JSMacro Core 版本范围 |
| `kinds` | 自定义宏 kind → `KindHandler` 入口；当该宏包通过 `config.macros` 注册任一宏时自动加载（见 [../00-overview/extensibility.md](../00-overview/extensibility.md) §3） |
| `plugin` | `CompilerPlugin` 入口，可包含 hooks/kinds/nodes/evaluators；当宏包通过 `config.macros` 注册任一宏时自动加载并去重 |
| `diagnosticPrefix` | 该包诊断码命名空间前缀，如 `MYMAC` → `MYMAC/001` |
| `dependencies.files` | 宏包自带外部文件，路径相对**宏包根目录**（可选文件缓存键声明） |
| `dependencies.env` | 读取的环境变量名（可选文件缓存键声明） |
| `dependencies.macros` | 依赖的其他宏包及 semver 范围，解析规则见 [package-dependency.md](./package-dependency.md) |

> JSMacro 不要求签名文件，也不进行签名校验或行为审查；宏包与普通 npm 依赖采用同一信任模型。

## 2. 推荐宏包结构

```text
my-macros/
├── package.json           # 含 "jsmacro" 清单字段
├── index.js               # 宏入口 / 元信息（仅编译期）
└── macros/
    ├── optimize.macro.js
    └── inline.macro.js
```

普通运行时入口与宏入口必须分离；宏代码不应意外进入运行时 bundle。宏模块在当前 Node 进程内直接加载执行，拥有构建进程权限。

## 3. 版本兼容

- `compat` 使用 semver 范围；不匹配时报 `JS0800` 并阻止注册；
- 宏身份包含宏包版本（见 [../01-language/macro-import.md](../01-language/macro-import.md) 第 3 节）；
- 文件编译缓存键的 `registryHash` 包含宏实现与宏包版本，跨版本不复用。

## 4. 运行时依赖边界

最终应用依赖：

- 标准 JavaScript / 用户显式使用的运行时库；
- **不依赖** Core、Runtime、Adapter（它们是 `devDependencies`）。

编译后宏导入被消除，产物中不存在 `jsmacro` 运行时引用（由 Emit 前的消除验证保证，见 [../02-compiler/codegen-sourcemap.md](../02-compiler/codegen-sourcemap.md) 第 4 节）。

## 5. 供应链与信任

- JSMacro **不强制签名、不验签、不审查宏包行为**，与 webpack / ESLint / Vite 插件一致；
- 供应链安全由 npm 生态机制承担：锁定版本（`package-lock` / `pnpm-lock` / `yarn.lock`）、使用可信 registry、在 CI 中审查依赖；
- 远端宏代码与本地宏包按同一信任模型获取与安装（作为普通 npm 模块加载），不强制签名或验签；宏在 `expand()` 中可直接使用宿主 Node 网络 API 请求远端数据（见 [../02-compiler/runtime-security.md](../02-compiler/runtime-security.md) §8）；
- 宏包以构建进程权限运行，只安装你信任的宏包。

## 6. Monorepo 布局（官方仓库）

```text
jsmacro/
├── packages/
│   ├── core/                 # AST、Parser Adapter、Resolver、Expander、Codegen
│   ├── runtime/              # 当前 Node 进程内的宏加载与执行
│   ├── parser-estree/        # 默认 JS/JSX Parser Adapter
│   ├── macros/               # 官方内置宏（json/match/devOnly/html/css/sql/routes/glob/registry）
│   ├── adapter-vite/
│   ├── adapter-rollup/
│   ├── adapter-webpack/
│   └── cli/
├── docs/                     # 本规范集合
└── examples/
```

## 7. 官方包职责边界

| 包 | 职责 |
| --- | --- |
| `core` | 编译语义唯一真值来源 |
| `runtime` | 当前 Node 进程内的宏加载与执行 |
| `parser-estree` | 默认 JS/JSX Parser Adapter |
| `macros-*` | 示例与通用宏，依赖 core API，不修改 core |
| `adapter-*` | 仅宿主集成 |
| `cli` | 命令行入口 |
