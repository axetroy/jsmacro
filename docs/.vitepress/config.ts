import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";

const shims = (name: string) =>
  fileURLToPath(new URL(`./shims/${name}.ts`, import.meta.url));

export default defineConfig({
  base: "/jsmacro/",
  vite: {
    optimizeDeps: {
      include: ["monaco-editor"],
    },
    resolve: {
      alias: {
        "@jsmacro/core": new URL("../../packages/core/src", import.meta.url).pathname,
        "@jsmacro/parser-estree": new URL("../../packages/parser-estree/src", import.meta.url).pathname,
        "@jsmacro/macros": new URL("../../packages/macros/src", import.meta.url).pathname,
        "node:fs": shims("fs"),
        "node:path": shims("path"),
        "node:crypto": shims("crypto"),
        "node:url": "url",
        "node:async_hooks": shims("async-hooks"),
        "node:http": shims("http"),
        "node:net": shims("net"),
        "node:readline": shims("readline"),
        "node:module": shims("module"),
        "fast-glob": shims("fast-glob"),
        fs: shims("fs"),
        path: shims("path"),
        crypto: shims("crypto"),
        url: "url",
        async_hooks: shims("async-hooks"),
        http: shims("http"),
        net: shims("net"),
        readline: shims("readline"),
        module: shims("module"),
      },
    },
  },
  title: "jsmacro",
  description: "Compile-time macros for JavaScript",
  themeConfig: {
    nav: [
      { text: "Guide", link: "/00-overview/vision" },
      { text: "Playground", link: "/playground" },
    ],
    sidebar: [
      {
        text: "Overview",
        items: [
          { text: "Vision", link: "/00-overview/vision" },
          { text: "Architecture", link: "/00-overview/architecture" },
          { text: "Extensibility", link: "/00-overview/extensibility" },
        ],
      },
      {
        text: "Language",
        items: [
          { text: "Define Macro", link: "/01-language/define-macro" },
          { text: "Built-in Macros", link: "/01-language/built-in-macros" },
          { text: "Call/Tagged/Declaration", link: "/01-language/call-tagged-declaration" },
          { text: "AST Quote Context", link: "/01-language/ast-quote-context" },
          { text: "Macro Import", link: "/01-language/macro-import" },
          { text: "End-to-End Example", link: "/01-language/end-to-end-example" },
        ],
      },
      {
        text: "Compiler",
        items: [
          { text: "Pipeline", link: "/02-compiler/pipeline" },
          { text: "Dependency Graph", link: "/02-compiler/dependency-graph" },
          { text: "Partial Compilation", link: "/02-compiler/partial-compilation" },
          { text: "Concurrency", link: "/02-compiler/concurrency" },
          { text: "Codegen & Sourcemap", link: "/02-compiler/codegen-sourcemap" },
          { text: "Hygiene Semantics", link: "/02-compiler/hygiene-semantics" },
          { text: "Plugin Isolation", link: "/02-compiler/plugin-isolation" },
          { text: "Runtime Security", link: "/02-compiler/runtime-security" },
        ],
      },
      {
        text: "Tooling",
        items: [
          { text: "Config", link: "/03-tooling/config" },
          { text: "Caching", link: "/03-tooling/caching" },
          { text: "Cache Serialization", link: "/03-tooling/cache-serialization" },
          { text: "Integrations", link: "/03-tooling/integrations" },
          { text: "Multi-entry", link: "/03-tooling/multi-entry" },
          { text: "Package Spec", link: "/03-tooling/package-spec" },
          { text: "Package Dependency", link: "/03-tooling/package-dependency" },
        ],
      },
      {
        text: "Quality",
        items: [
          { text: "Diagnostics", link: "/04-quality/diagnostics" },
          { text: "Debugger Protocol", link: "/04-quality/debugger-protocol" },
          { text: "FAQ", link: "/04-quality/faq" },
          { text: "Roadmap", link: "/04-quality/roadmap" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "API Types", link: "/05-reference/api-types" },
          { text: "Decisions", link: "/05-reference/decisions" },
          { text: "Glossary", link: "/05-reference/glossary" },
        ],
      },
    ],
  },
});