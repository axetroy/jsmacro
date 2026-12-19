import { describe, expect, it } from "vitest";
import { createSourceAPI, SourceMapBuilderImpl } from "../src/compiler/source.js";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

describe("source api", () => {
  it("reads existing files and hashes them", () => {
    const dir = join(process.cwd(), "tmp-source-test");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.txt"), "hello");
    const api = createSourceAPI(dir, { path: "src/app.js", sourceId: "src/app.js" } as any);
    expect(api.readFile("a.txt")).toBe("hello");
    expect(api.fileHash("a.txt")).toBeDefined();
    expect(api.readFile("missing.txt")).toBeUndefined();
    expect(api.listFiles("*.txt")).toContain("a.txt");
    rmSync(dir, { recursive: true, force: true });
  });

  it("builds source maps", () => {
    const builder = new SourceMapBuilderImpl("out.js");
    builder.addMapping({ line: 1, column: 0 }, {
      sourceId: "src.js",
      line: 2,
      column: 1,
      start: 0,
      end: 0,
    } as any);
    expect(builder.mappingCount()).toBe(1);
    expect(builder.toString()).toContain("mappings");
  });
});
