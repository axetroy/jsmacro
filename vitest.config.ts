import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@jsmacro/core": r("./packages/core/src/index.ts"),
      "@jsmacro/core/public": r("./packages/core/src/public.ts"),
      "@jsmacro/runtime": r("./packages/runtime/src/index.ts"),
      "@jsmacro/parser-estree": r("./packages/parser-estree/src/index.ts"),
      "@jsmacro/macros": r("./packages/macros/src/index.ts"),
      jsmacro: r("./packages/core/src/public.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "examples/**", "packages/cli/**"],
    testTimeout: 15000,
    hookTimeout: 15000,
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["packages/*/src/**/*.ts", "packages/*/src/**/*.js"],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "examples/**",
        "packages/cli/**",
        "packages/adapter-rollup/**",
        "packages/adapter-webpack/**",
      ],
      thresholds: {
        lines: 80,
        branches: 80,
        functions: 80,
        statements: 80,
      },
    },
  },
});
