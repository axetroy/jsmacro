import { describe, expect, it } from "vitest";
import { CodeGenerator } from "../src/compiler/codegen.js";
import type { Program } from "../src/types/index.js";

describe("codegen", () => {
  it("prints simple code", () => {
    const gen = new CodeGenerator();
    const program = { type: "Program", body: [], span: { sourceId: "t.js" } } as unknown as Program;
    expect(gen.print(program)).toBeDefined();
  });

  it("generates source maps", () => {
    const gen = new CodeGenerator();
    const program = { type: "Program", body: [], span: { sourceId: "t.js" } } as unknown as Program;
    const result = gen.generate(program, { sourceMap: true, sourceId: "t.js" });
    expect(result.code).toBeDefined();
    expect(result.sourceMap).toContain("mappings");
  });

  it("skips source maps when disabled", () => {
    const gen = new CodeGenerator();
    const program = { type: "Program", body: [], span: { sourceId: "t.js" } } as unknown as Program;
    const result = gen.generate(program, { sourceMap: false });
    expect(result.sourceMap).toBeUndefined();
  });
});
