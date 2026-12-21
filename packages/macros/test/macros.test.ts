import { describe, expect, it } from "vitest";
import { compile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import { builtinMacros } from "../src/index.js";

const parser = createParserAdapter();

describe("official macros", () => {
  it("exports all built-in macros", () => {
    expect(Object.keys(builtinMacros)).toEqual([
      "json",
      "match",
      "devOnly",
      "prodOnly",
      "html",
      "css",
      "sql",
      "routes",
      "glob",
      "registry",
    ]);
  });

  it("expands json in production mode", async () => {
    const result = await compile({
      projectRoot: process.cwd(),
      parser,
      config: {
        macros: { json: builtinMacros.json },
        mode: "production",
        cache: { enabled: false },
      },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { json } from "jsmacro";\nconst value = json({ a: 1 });`,
        },
      ],
    });
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]?.code).toContain('const value = "{\\"a\\":1}";');
  });
});
