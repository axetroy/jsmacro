# 08 · 端到端示例（Worked Example）

> 状态：Final · 版本：1.0.0 · 所属基线：[../DESIGN.md](../DESIGN.md)
>
> 本例串起「写宏 → 注册 → 导入 → 展开 → 输出」的完整链路，作为各章契约的连贯演示。全程只使用 JavaScript。

## 1. 场景

实现一个 `match()` 宏：把受限的模式匹配表达式编译为标准分支代码。

## 2. 第一步：编写宏

```js
// macros/match.macro.js
import { defineMacro } from "jsmacro";

export const match = defineMacro({
  id: "my-app/match",
  kind: "call",
  async expand(ctx, input) {
    const [subject, patterns] = input.arguments;
    if (!patterns || patterns.type !== "ObjectExpression") {
      return ctx.diagnostics.error("APP/001", "match 的第二参数必须是对象字面量", {
        span: input.span,
        hint: "写成 match(x, { A: () => ..., default: () => ... })",
      });
    }

    const tmp = ctx.uniqueIdentifier("subject");
    const defaultProp = patterns.properties.find(
      (prop) => prop.key.type === "Identifier" && prop.key.name === "default",
    );
    const cases = patterns.properties
      .filter((prop) => prop !== defaultProp)
      .map((prop) => ctx.ast.if(
        ctx.ast.binary("===", tmp, ctx.ast.literal(prop.key.name)),
        ctx.ast.block([ctx.ast.return(ctx.ast.call(prop.value, []))]),
      ));
    const fallback = defaultProp
      ? ctx.ast.return(ctx.ast.call(defaultProp.value, []))
      : ctx.ast.throw(ctx.ast.call(ctx.ast.identifier("Error"), [ctx.ast.literal("no match")]));

    const body = ctx.ast.block([
      ctx.ast.variable("const", tmp.name, subject),
      ...cases,
      fallback,
    ]);

    // 立即调用的箭头函数：用 call 节点包裹，而不是调用 AST 对象本身
    return ctx.ast.call(ctx.ast.arrow([], body), []);
  },
});
```

要点：

- 参数以 AST 传入，`subject` 只被引用一次（绑定到 `tmp`），避免重复求值（[hygiene-semantics.md](../02-compiler/hygiene-semantics.md)）。
- 使用 `ctx.uniqueIdentifier()` 防止与用户变量冲突。
- 错误通过 `ctx.diagnostics.error()` 返回，不返回伪造节点（[../05-reference/api-types.md](../05-reference/api-types.md) §3）。

## 3. 第二步：注册宏

```js
// jsmacro.config.js
import { defineConfig } from "jsmacro";
import { match } from "./macros/match.macro.js";

export default defineConfig({
  mode: "production",
  macros: { match },
  sourcemap: true,
});
```

配置解析后，Macro Registry 中登记身份 `my-app/match`，导出名 `match`（[macro-import.md](./macro-import.md)）。

## 4. 第三步：在 JS 代码中使用

```js
// src/app.js
import { match } from "jsmacro";

const label = match(status, {
  Ready: () => "ready",
  default: () => "unknown",
});
```

编译器走 [macro-import.md](./macro-import.md) §2.1 的绑定流程：确认 `match` 是虚拟导出的宏绑定，而非同名运行时函数。

## 5. 第四步：展开输出

```js
// dist/app.js
const label = (() => {
  const _subject$1 = status;
  if (_subject$1 === "Ready") return "ready";
  return "unknown";
})();
//# sourceMappingURL=app.js.map
```

- `_subject$1` 映射到宏调用位置，`status` 保留原始源码位置（[../02-compiler/codegen-sourcemap.md](../02-compiler/codegen-sourcemap.md)）。
- `import { match } from "jsmacro"` 被消除（[macro-import.md](./macro-import.md) §5）。
- 产物中不存在任何 JSMacro 运行时引用。

## 6. TypeScript 项目

```ts
// src/app.ts
import { match } from "jsmacro";
const label: string = match(status, { /* ... */ });
```

必须先 transpile：

```bash
tsc --outDir .transpiled   # 或 esbuild / swc
jsmacro --config jsmacro.config.js --in .transpiled --outDir dist
```

类型注解在 transpile 阶段被擦除，JSMacro 看到的是普通 JS。Source Map 由工具链链式合成。详见 [../03-tooling/integrations.md](../03-tooling/integrations.md)。

## 7. TypeScript 声明文件（可选，仅供 IDE）

JSMacro **不生成、也不读取** `.d.ts` 声明文件；宏的执行完全由注册表与实现决定。但若你的项目使用 TypeScript，可以手写一份 ambient 声明文件，仅供 IDE/TS 语言服务提供补全、参数提示与返回类型推断：

```ts
// jsmacro-macros.d.ts
declare module "jsmacro" {
  /** 受限模式匹配，编译期展开为标准分支代码 */
  export function match<T, R>(
    subject: T,
    patterns: Record<string, () => R>,
  ): R;
}
```

**声明文件的边界：**

- **只服务 IDE**，不告诉 JSMacro 如何执行宏；
- **不证明宏实现与声明一致**；若两者不符，JSMacro 不会报错，但运行期/编译期行为将按宏实现为准；
- 声明文件中使用的泛型（如 `<T, R>`）在 transpile 阶段会被擦除，JSMacro 实际看到的仍是普通 JS AST。

写好后，`import { match } from "jsmacro"` 在 TS 编辑器中即可获得参数提示与返回类型推断，而不影响 JSMacro 的编译流程。详见 [../00-overview/vision.md](../00-overview/vision.md) §1.1 与 [../01-language/macro-import.md](./macro-import.md) §2.1。

## 8. 调试

```bash
jsmacro --explain-macros          # 显示 my-app/match 已注册并被绑定
jsmacro --expand src/app.js       # 查看上面的中间代码
jsmacro --trace-macros            # 显示 match 调用耗时与展开链
```

## 9. 打包与发布宏包

将宏打包为可发布的 npm 包，供其他项目安装使用：

```json
// package.json
{
  "name": "@scope/my-macros",
  "version": "1.0.0",
  "main": "./index.js",
  "jsmacro": {
    "entry": "./index.js",
    "exports": {
      "match": { "kind": "call", "file": "./macros/match.macro.js" }
    },
    "compat": ">=1.0.0 <2.0.0",
    "diagnosticPrefix": "MYMAC"
  }
}
```

```bash
# 发布到 npm（不需要签名文件）
npm publish
```

使用者安装后：

```bash
npm install --save-dev @scope/my-macros
```

```js
// jsmacro.config.js
import { defineConfig } from "jsmacro";
import { match } from "@scope/my-macros";

export default defineConfig({
  macros: { match },
});
```

```js
import { match } from "jsmacro";
```

宏包中的 `match` 会通过虚拟导出空间被识别，与本地定义的宏具有相同的编译期行为。

## 10. 与该链路对应的规范章节

| 步骤 | 章节 |
| --- | --- |
| 写宏 | [define-macro.md](./define-macro.md)、[ast-quote-context.md](./ast-quote-context.md) |
| 注册 | [macro-import.md](./macro-import.md)、[../03-tooling/config.md](../03-tooling/config.md) |
| 识别与展开 | [../02-compiler/pipeline.md](../02-compiler/pipeline.md) |
| 卫生与输出 | [../02-compiler/hygiene-semantics.md](../02-compiler/hygiene-semantics.md)、[../02-compiler/codegen-sourcemap.md](../02-compiler/codegen-sourcemap.md) |
| 配置与宏包 | [../03-tooling/config.md](../03-tooling/config.md)、[../03-tooling/package-spec.md](../03-tooling/package-spec.md) |
| 打包与发布 | [../03-tooling/package-spec.md](../03-tooling/package-spec.md) |
