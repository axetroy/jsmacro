import { describe, expect, it } from "vitest";
import { compile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import { builtinMacros } from "@jsmacro/macros";

const parser = createParserAdapter();

async function build(text: string, config: Record<string, unknown> = {}) {
  return compile({
    projectRoot: process.cwd(),
    config: {
      macros: builtinMacros as never,
      cache: { enabled: false },
      sourcemap: false,
      ...config,
    },
    parser,
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
  });
}

describe("built-in macros", () => {
  it("json() serializes literal data to a JSON string", async () => {
    const result = await build(
      `import { json } from "jsmacro";\nconst cfg = json({ api: "x", timeout: 5000 });\n`,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain(
      'const cfg = "{\\"api\\":\\"x\\",\\"timeout\\":5000}";',
    );
  });

  it("match() compiles to an IIFE with a single subject binding", async () => {
    const result = await build(
      `import { match } from "jsmacro";\nconst label = match(status, { Ready: () => "ready", Busy: () => "busy", default: () => "unknown" });\n`,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const code = result.files[0]!.code!;
    expect(code).toContain("const _subject$1 = status");
    expect(code).toContain('=== "Ready"');
    expect(code).toContain('"unknown"');
  });

  it("devOnly() is removed in production and kept in development", async () => {
    const source = `import { devOnly } from "jsmacro";\nconst log = devOnly(() => console.log("debug"));`;
    const prod = await build(source, { mode: "production" });
    const dev = await build(source, { mode: "development" });
    expect(prod.files[0]!.code).toContain("undefined");
    expect(dev.files[0]!.code).toContain("console.log");
  });

  it("html/css tagged templates become template literals", async () => {
    const result = await build(
      `import { html, css } from "jsmacro";\nconst view = html\`<h1>\${title}</h1>\`;\nconst style = css\`.card { color: \${color}; }\`;\n`,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("<h1>");
    expect(result.files[0]!.code).toContain(".card");
  });

  it("sql tagged template parameterises interpolations", async () => {
    const result = await build(
      `import { sql } from "jsmacro";\nconst q = sql\`SELECT id FROM users WHERE id = \${userId}\`;\n`,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const code = result.files[0]!.code!;
    expect(code).toContain("SELECT id FROM users WHERE id = $1");
    expect(code).toContain("userId");
  });

  it("sql rejects interpolation in identifier position with JSM/004", async () => {
    const result = await build(
      `import { sql } from "jsmacro";\nconst q = sql\`SELECT \${column} FROM users\`;\n`,
    );
    expect(result.diagnostics.some((d) => d.code === "JSM/004")).toBe(true);
  });

  it("glob() inlines matching project files", async () => {
    const result = compile({
      projectRoot: process.cwd(),
      config: { macros: builtinMacros as never, cache: { enabled: false }, sourcemap: false },
      parser,
      inputs: [
        { path: "src/pages/index.js", sourceId: "src/pages/index.js", text: "export default 1;" },
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: `import { glob } from "jsmacro";\nconst files = glob("src/pages/**/*.js");`,
        },
      ],
    });
    const resolved = await result;
    expect(resolved.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(resolved.files.find((f) => f.path === "src/app.js")!.code).toContain(
      "src/pages/index.js",
    );
  });
});

describe("built-in macro branches", () => {
  it("json() reports errors for missing or non-literal arguments", async () => {
    const missing = await build(`import { json } from "jsmacro";\nconst a = json();\n`);
    expect(missing.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
    const nonLiteral = await build(`import { json } from "jsmacro";\nconst b = json(foo);\n`);
    expect(nonLiteral.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
  });

  it("prodOnly() keeps call in production and removes it in development", async () => {
    const source = `import { prodOnly } from "jsmacro";\nconst value = prodOnly(() => 42);\n`;
    const prod = await build(source, { mode: "production" });
    const dev = await build(source, { mode: "development" });
    expect(prod.files[0]!.code).toContain("42");
    expect(dev.files[0]!.code).toContain("undefined");
  });

  it("match() supports a default branch", async () => {
    const result = await build(
      `import { match } from "jsmacro";\nconst label = match(status, { Ready: () => "ready", default: () => "unknown" });\n`,
    );
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(result.files[0]!.code).toContain("unknown");
  });

  it("match() reports an error for malformed input", async () => {
    const result = await build(`import { match } from "jsmacro";\nconst label = match(status);\n`);
    expect(result.diagnostics.some((d) => d.level === "error")).toBe(true);
  });
});

describe("match macro branches", () => {
  it("warns on duplicate default and keys", async () => {
    const result = await build(
      `import { match } from "jsmacro";\nconst label = match(status, { a: () => "a", a: () => "a2", default: () => "d", default: () => "d2" });\n`,
    );
    expect(result.diagnostics.some((d) => d.level === "warning")).toBe(true);
  });

  it("reports invalid pattern keys and values", async () => {
    const badKey = await build(
      `import { match } from "jsmacro";\nconst label = match(status, { 1: () => "x" });\n`,
    );
    expect(badKey.diagnostics.some((d) => d.level === "error")).toBe(true);
    const badValue = await build(
      `import { match } from "jsmacro";\nconst label = match(status, { Ready: "x" });\n`,
    );
    expect(badValue.diagnostics.some((d) => d.level === "error")).toBe(true);
  });
});

describe("macro error branches", () => {
  it("prodOnly() reports invalid arguments", async () => {
    const result = await build(
      `import { prodOnly } from "jsmacro";\nconst value = prodOnly(42);\n`,
    );
    expect(result.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
  });

  it("devOnly() reports invalid arguments", async () => {
    const result = await build(`import { devOnly } from "jsmacro";\nconst value = devOnly(42);\n`);
    expect(result.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
  });
});
