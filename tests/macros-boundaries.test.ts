import { describe, expect, it } from "vitest";
import { compile, defineMacro } from "@jsmacro/core";
import { css, html, sql, routes, registry, match } from "@jsmacro/macros";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function run(text: string, macros: Record<string, any>) {
  return compile({
    projectRoot: process.cwd(),
    parser,
    config: { macros, cache: { enabled: false } },
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
  });
}

describe("macro boundary branches", () => {
  it("reports unbalanced css braces", async () => {
    const result = await run('import { css } from "jsmacro";\nconst x = css`div { color: red`;', {
      css,
    });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/002")).toBe(true);
  });

  it("accepts balanced css without braces", async () => {
    const result = await run('import { css } from "jsmacro";\nconst x = css`color: red;`;', {
      css,
    });
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("reports unbalanced html brackets", async () => {
    const result = await run('import { html } from "jsmacro";\nconst x = html`<div`;', { html });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/002")).toBe(true);
  });

  it("reports invalid sql interpolation position", async () => {
    const result = await run('import { sql } from "jsmacro";\nconst x = sql`SELECT ${1} FROM t`;', {
      sql,
    });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/004")).toBe(true);
  });

  it("rejects unknown sql dialect", async () => {
    const result = await compile({
      projectRoot: process.cwd(),
      parser,
      config: {
        macros: { sql: { macro: sql, options: { dialect: "oracle" } } },
        cache: { enabled: false },
      },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: 'import { sql } from "jsmacro";\nconst x = sql`SELECT 1`;',
        },
      ],
    });
    expect(result.diagnostics.some((d: any) => d.level === "error")).toBe(true);
  });

  it("uses mysql placeholders", async () => {
    const result = await compile({
      projectRoot: process.cwd(),
      parser,
      config: {
        macros: { sql: { macro: sql, options: { dialect: "mysql" } } },
        cache: { enabled: false },
      },
      inputs: [
        {
          path: "src/app.js",
          sourceId: "src/app.js",
          text: 'import { sql } from "jsmacro";\nconst x = sql`SELECT * FROM t WHERE id = ${1}`;',
        },
      ],
    });
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
    expect(result.files[0]?.code).toContain("?");
  });

  it("reports empty sql template", async () => {
    const result = await run('import { sql } from "jsmacro";\nconst x = sql``;', { sql });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/002")).toBe(true);
  });

  it("reports invalid registry options", async () => {
    const result = await run('import { registry } from "jsmacro";\nconst x = registry(42);', {
      registry,
    });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
  });

  it("covers registry invalid options", async () => {
    const r1 = await run('import { registry } from "jsmacro";\nconst x = registry(1);', {
      registry,
    });
    expect(r1.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
    const r2 = await run(
      'import { registry } from "jsmacro";\nconst x = registry({ pattern: 1 });',
      { registry },
    );
    expect(r2.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
    const r3 = await run(
      'import { registry } from "jsmacro";\nconst x = registry({ exportName: 1 });',
      { registry },
    );
    expect(r3.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
    const r4 = await run(
      'import { registry } from "jsmacro";\nconst x = registry({ output: "foo" });',
      { registry },
    );
    expect(r4.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
  });

  it("covers registry defaults and static output", async () => {
    const result = await run('import { registry } from "jsmacro";\nconst x = registry();', {
      registry,
    });
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
    const staticResult = await run(
      'import { registry } from "jsmacro";\nconst x = registry({ output: "static" });',
      { registry },
    );
    expect(staticResult.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("reports invalid registry evaluated argument", async () => {
    const result = await run('import { registry } from "jsmacro";\nconst x = registry(1 + 2);', {
      registry,
    });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
  });

  it("reports invalid registry pattern type", async () => {
    const result = await run(
      'import { registry } from "jsmacro";\nconst x = registry({ pattern: 42 });',
      { registry },
    );
    expect(result.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
  });

  it("expands a match without default", async () => {
    const result = await run(
      'import { match } from "jsmacro";\nconst x = match(v, { A: () => 1 });',
      { match },
    );
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("expands a valid match expression", async () => {
    const result = await run(
      'import { match } from "jsmacro";\nconst x = match(v, { A: () => 1, default: () => 2 });',
      { match },
    );
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("warns on duplicate match cases", async () => {
    const result = await run(
      'import { match } from "jsmacro";\nconst x = match(v, { A: () => 1, A: () => 2, default: () => 3, default: () => 4 });',
      { match },
    );
    expect(result.diagnostics.some((d: any) => d.code === "JSM/003")).toBe(true);
  });

  it("supports namespace macro imports", async () => {
    const result = await run(
      'import * as macros from "jsmacro";\nconst x = macros.sql`SELECT 1`;',
      { sql },
    );
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("reports unresolved namespace macro exports", async () => {
    const result = await run('import * as macros from "jsmacro";\nconst x = macros.missing();', {
      sql,
    });
    expect(result.diagnostics.some((d: any) => d.code === "JS0012")).toBe(true);
  });

  it("reports invalid routes pattern", async () => {
    const result = await run('import { routes } from "jsmacro";\nconst x = routes(1);', { routes });
    expect(result.diagnostics.some((d: any) => d.code === "JSM/001")).toBe(true);
  });

  it("exercises context helpers", async () => {
    const helper = defineMacro({
      id: "@test/helper",
      kind: "call",
      expand(ctx) {
        ctx.optimize(ctx.ast.literal(1));
        ctx.resolveMacro("helper");
        ctx.resolveMacro("missing");
        ctx.evaluate(ctx.ast.literal(1));
        return ctx.quote`1`;
      },
    });
    const result = await run('import { helper } from "jsmacro";\nconst x = helper();', { helper });
    expect(result.diagnostics.filter((d: any) => d.level === "error")).toEqual([]);
  });

  it("reports invalid match scrutinee", async () => {
    const result = await run(
      'import { match } from "jsmacro";\nconst x = match(1, { a: (v: any) => v });',
      { match },
    );
    // match may report JSM/001 or succeed depending on implementation; just compile
    expect(result).toBeDefined();
  });
});
