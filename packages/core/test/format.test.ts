import { describe, expect, it } from "vitest";
import { formatDiagnostics } from "../src/diagnostics/format.js";
import { DiagnosticCollector } from "../src/diagnostics/collector.js";

describe("diagnostic formatting", () => {
  it("formats json and unix output", () => {
    const collector = new DiagnosticCollector();
    collector.warn("W", "warning message");
    const diagnostics = collector.finish();
    expect(formatDiagnostics(diagnostics, "json")).toContain("warning message");
    expect(formatDiagnostics(diagnostics, "unix")).toContain("warning");
  });

  it("formats codeframe with source lines and extras", () => {
    const collector = new DiagnosticCollector();
    const scope = collector.scope("a.js", {
      sourceId: "a.js",
      start: 0,
      end: 0,
      line: 1,
      column: 1,
    } as any);
    scope.warn("W", "warning message", { hint: "hint", expansionChain: ["m"] } as any);
    scope.info("I", "info message");
    const diagnostics = collector.finish();
    const sources = new Map([["a.js", "const x = 1;"]]);
    const output = formatDiagnostics(diagnostics, "codeframe", sources, true);
    expect(output).toContain("warning message");
    expect(output).toContain("info message");
    expect(output).toContain("hint");
    expect(output).toContain("展开链");
  });

  it("handles missing sources and unknown files", () => {
    const collector = new DiagnosticCollector();
    const scope = collector.scope("<unknown>", {
      sourceId: "<unknown>",
      start: 0,
      end: 0,
      line: 1,
      column: 0,
    } as any);
    scope.warn("E", "error message");
    const diagnostics = collector.finish();
    const output = formatDiagnostics(diagnostics, "codeframe", new Map());
    expect(output).toContain("error message");
  });
});
