import { describe, expect, it } from "vitest";
import { compile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import { match } from "../packages/macros/src/macros/match.macro.js";
import { sql } from "../packages/macros/src/macros/sql.macro.js";

const parser = createParserAdapter();
function build(text: string, macros: Record<string, unknown>) {
  return compile({
    projectRoot: process.cwd(),
    parser,
    config: { macros: macros as never, cache: { enabled: false }, sourcemap: false },
    inputs: [{ path: "src/app.js", sourceId: "src/app.js", text }],
  });
}

describe("sql macro branches", () => {
  it("expands valid templates and dialect options", async () => {
    const postgres = await build(
      'import { sql } from "jsmacro";\nconst id = 1;\nconst q = sql`SELECT * FROM users WHERE id = ${id}`;',
      { sql },
    );
    expect(postgres.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(postgres.files[0]?.code).toContain("$1");

    const mysql = await build(
      'import { sql } from "jsmacro";\nconst id = 1;\nconst q = sql`SELECT * FROM users WHERE id = ${id}`;',
      { sql: { macro: sql, options: { dialect: "mysql" } } },
    );
    expect(mysql.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(mysql.files[0]?.code).toContain("?");

    const invalidOption = await build('import { sql } from "jsmacro";\nconst q = sql`SELECT 1`;', {
      sql: { macro: sql, options: { dialect: "oracle" } },
    });
    expect(invalidOption.diagnostics.some((d) => d.code === "JS0016")).toBe(true);
  });

  it("rejects empty templates and invalid interpolation positions", async () => {
    const empty = await build('import { sql } from "jsmacro";\nconst q = sql``;', { sql });
    expect(empty.diagnostics.some((d) => d.code === "JSM/002")).toBe(true);

    const keyword = await build(
      'import { sql } from "jsmacro";\nconst t = "users";\nconst q = sql`SELECT * FROM ${t}`;',
      { sql },
    );
    expect(keyword.diagnostics.some((d) => d.code === "JSM/004")).toBe(true);

    const start = await build(
      'import { sql } from "jsmacro";\nconst x = "a";\nconst q = sql`${x} FROM t`;',
      { sql },
    );
    expect(start.diagnostics.some((d) => d.code === "JSM/004")).toBe(true);

    const adjacent = await build(
      'import { sql } from "jsmacro";\nconst x = "a";\nconst q = sql`SELECT a${x}`;',
      { sql },
    );
    expect(adjacent.diagnostics.some((d) => d.code === "JSM/004")).toBe(true);

    const trailing = await build(
      'import { sql } from "jsmacro";\nconst x = "a";\nconst q = sql`SELECT ${x}b`;',
      { sql },
    );
    expect(trailing.diagnostics.some((d) => d.code === "JSM/004")).toBe(true);
  });
});

describe("match macro branches", () => {
  it("expands cases, fallback, duplicates and missing fallback", async () => {
    const duplicate = await build(
      'import { match } from "jsmacro";\nconst x = "A";\nconst r = match(x, { A: () => 1, A: () => 2, default: () => 0, default: () => 3 });',
      { match: { macro: match, options: {} } },
    );
    expect(duplicate.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(duplicate.diagnostics.filter((d) => d.code === "JSM/003").length).toBe(2);

    const noFallback = await build(
      'import { match } from "jsmacro";\nconst x = "A";\nconst r = match(x, { A: () => 1 });',
      { match },
    );
    expect(noFallback.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    expect(noFallback.files[0]?.code).toContain("no match");

    const literalKey = await build(
      'import { match } from "jsmacro";\nconst x = 1;\nconst r = match(x, { "1": () => 1, default: () => 0 });',
      { match },
    );
    expect(literalKey.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  });

  it("rejects malformed match inputs and branches", async () => {
    const missingPatterns = await build('import { match } from "jsmacro";\nconst r = match(x);', {
      match,
    });
    expect(missingPatterns.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);

    const shorthand = await build(
      'import { match } from "jsmacro";\nconst x = "A";\nconst r = match(x, { ...other });',
      { match },
    );
    expect(shorthand.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);

    const numericKey = await build(
      'import { match } from "jsmacro";\nconst x = 1;\nconst r = match(x, { 1: () => 1 });',
      { match },
    );
    expect(numericKey.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);

    const nonArrow = await build(
      'import { match } from "jsmacro";\nconst x = "A";\nconst r = match(x, { A: 1 });',
      { match },
    );
    expect(nonArrow.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);

    const withParams = await build(
      'import { match } from "jsmacro";\nconst x = "A";\nconst r = match(x, { A: (v) => v });',
      { match },
    );
    expect(withParams.diagnostics.some((d) => d.code === "JSM/001")).toBe(true);
  });
});
