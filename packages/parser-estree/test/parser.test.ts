import { describe, expect, it } from "vitest";
import { createParserAdapter } from "../src/index.js";

describe("parser adapter", () => {
  it("parses JavaScript and JSX", () => {
    const parser = createParserAdapter({ jsx: true });
    const program = parser.parse(`const x = <div />;`, {
      sourceId: "test.jsx",
      filePath: "test.jsx",
      sourceType: "module",
      plugins: ["jsx"],
      config: {} as never,
    });
    expect(program.type).toBe("Program");
    expect(program.body.length).toBeGreaterThan(0);
  });

  it("preserves comments", () => {
    const parser = createParserAdapter();
    const program = parser.parse(`// line comment\nconst x = 1; /* block */`, {
      sourceId: "test.js",
      filePath: "test.js",
      sourceType: "module",
      plugins: [],
      config: {} as never,
    });
    expect((program as any).comments?.length).toBeGreaterThan(0);
  });

  it("rejects TypeScript syntax", () => {
    const parser = createParserAdapter();
    expect(() =>
      parser.parse(`const x: number = 1;`, {
        sourceId: "test.js",
        filePath: "test.js",
        sourceType: "module",
        plugins: [],
        config: {} as never,
      }),
    ).toThrow();
  });
});
