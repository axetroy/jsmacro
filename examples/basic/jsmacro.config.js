import { defineConfig } from "jsmacro";
import { json, match, devOnly, html, sql } from "@jsmacro/macros";
import { optimize } from "./macros/optimize.macro.js";

export default defineConfig({
  mode: "production",
  macros: {
    optimize,
    json,
    match,
    devOnly,
    html,
    sql: { macro: sql, options: { dialect: "postgres" } },
  },
  aliases: ["@app/macros"],
  parser: { adapter: "@jsmacro/parser-estree", plugins: ["jsx"] },
  cache: { enabled: true, dir: "./node_modules/.cache/jsmacro" },
  sourcemap: true,
  diagnostics: { max: 100, format: "codeframe" },
});
