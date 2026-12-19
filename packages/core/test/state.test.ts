import { describe, expect, it } from "vitest";
import { MetadataStore, SharedStateStore, parseStateDependency } from "../src/compiler/state.js";

describe("state helpers", () => {
  it("parses state dependencies", () => {
    expect(parseStateDependency("foo")).toEqual({ key: "foo" });
    expect(parseStateDependency("owner:foo")).toEqual({ owner: "owner", key: "foo" });
  });

  it("seeds and reads shared state", () => {
    const diagnostics = { error: () => undefined } as any;
    const store = new SharedStateStore(diagnostics);
    store.seed("m", { a: 1 });
    const view = store.view("m", "collect", ["a"]);
    expect(view.get<number>("a")).toBe(1);
    view.set("a", 2);
    expect(view.get<number>("a")).toBe(2);
    expect(store.rawGet("m:a")).toBe(2);
  });

  it("rejects writes outside collect phase", () => {
    const diagnostics = { error: (code: string) => code } as any;
    const store = new SharedStateStore(diagnostics);
    const view = store.view("m", "transform", []);
    expect(view.set("a", 1)).toBe("JS0103");
  });

  it("scopes metadata by file index", () => {
    const store = new MetadataStore();
    store.set("k", "global", -1);
    store.set("k", "later", 2);
    expect(store.get("k", 0)).toBe("global");
    expect(store.get("k", 2)).toBe("later");
    expect(store.keys(1)).toEqual(["k"]);
    expect(store.snapshot(1)).toEqual({ k: "global" });
  });
});
