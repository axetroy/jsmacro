import { describe, expect, it } from "vitest";
import { invokeHook } from "../src/compiler/hooks.js";
import { DiagnosticCollector } from "../src/diagnostics/collector.js";

describe("hooks", () => {
  it("returns sync and async values", async () => {
    const diagnostics = new DiagnosticCollector();
    const sync = await invokeHook(diagnostics, "p", "h", () => 42);
    expect(sync).toEqual({ ok: true, value: 42 });
    const asyncResult = await invokeHook(diagnostics, "p", "h", async () => 7);
    expect(asyncResult).toEqual({ ok: true, value: 7 });
  });

  it("isolates thrown errors", async () => {
    const diagnostics = new DiagnosticCollector();
    const result = await invokeHook(diagnostics, "p", "h", () => {
      throw new Error("boom");
    });
    expect(result.ok).toBe(false);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("isolates rejected promises", async () => {
    const diagnostics = new DiagnosticCollector();
    const result = await invokeHook(diagnostics, "p", "h", async () => {
      throw new Error("boom");
    });
    expect(result.ok).toBe(false);
  });
});
