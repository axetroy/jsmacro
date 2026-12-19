import { describe, expect, it } from "vitest";
import { DiagnosticCollector } from "../src/diagnostics/collector.js";

describe("diagnostics", () => {
  it("records warnings and errors", () => {
    const collector = new DiagnosticCollector({ max: 2 });
    collector.warn("W", "warn");
    expect(collector.list().length).toBe(1);
    try {
      collector.error("E", "err");
    } catch {
      // expected
    }
    expect(collector.hasErrors()).toBe(true);
    expect(collector.finish().length).toBe(2);
  });

  it("scopes diagnostics per file", () => {
    const collector = new DiagnosticCollector();
    const scope = collector.scope("a.js", {
      sourceId: "a.js",
      start: 0,
      end: 0,
      line: 1,
      column: 0,
    } as any);
    scope.info("I", "info");
    expect(scope.list().length).toBe(1);
    expect(collector.list().length).toBe(1);
    expect(scope.hasErrors()).toBe(false);
  });

  it("respects max limit", () => {
    const collector = new DiagnosticCollector({ max: 1 });
    collector.warn("W1", "w1");
    collector.warn("W2", "w2");
    expect(collector.list().length).toBe(1);
  });
});
