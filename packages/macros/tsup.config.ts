import { defineConfig } from "tsup";

export default defineConfig({
  tsconfig: "tsconfig.build.json",
  entry: {
    index: "src/index.ts",
    "macros/json.macro": "src/macros/json.macro.ts",
    "macros/match.macro": "src/macros/match.macro.ts",
    "macros/devOnly.macro": "src/macros/devOnly.macro.ts",
    "macros/prodOnly.macro": "src/macros/prodOnly.macro.ts",
    "macros/html.macro": "src/macros/html.macro.ts",
    "macros/css.macro": "src/macros/css.macro.ts",
    "macros/sql.macro": "src/macros/sql.macro.ts",
    "macros/routes.macro": "src/macros/routes.macro.ts",
    "macros/glob.macro": "src/macros/glob.macro.ts",
    "macros/registry.macro": "src/macros/registry.macro.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "es2022",
  external: ["@jsmacro/core", "@jsmacro/core/public", "jsmacro"],
});
