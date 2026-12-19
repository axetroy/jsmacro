import { describe, expect, it } from "vitest";
import { MacroRegistry, flattenMacrosConfig } from "../src/compiler/registry.js";
import { SharedStateStore } from "../src/compiler/state.js";
import { DiagnosticCollector } from "../src/diagnostics/collector.js";

function makeRegistry() {
  const diagnostics = new DiagnosticCollector();
  const state = new SharedStateStore(diagnostics);
  const registry = new MacroRegistry(diagnostics, state, { name: "proj", version: "1.0.0" } as any);
  return { diagnostics, state, registry };
}

const macro = { kind: "call", expand: (ctx: any) => ctx.ast.literal(1) };

describe("registry flatten and registration", () => {
  it("flattens undefined, definitions and registrations", () => {
    expect(flattenMacrosConfig(undefined)).toEqual([]);
    const flat = flattenMacrosConfig({ a: macro as any, b: { macro, options: { x: 1 } } as any });
    expect(flat.map((item) => item.exportName)).toEqual(["a", "b"]);
    expect(flat[1]?.options).toEqual({ x: 1 });
  });

  it("flattens nested namespaces", () => {
    const flat = flattenMacrosConfig({ ns: { c: macro as any } } as any);
    expect(flat.map((item) => item.exportName)).toEqual(["c"]);
  });

  it("registers macros and reports unknown kinds", () => {
    const { diagnostics, registry } = makeRegistry();
    registry.registerMacros(flattenMacrosConfig({ good: macro as any }), {} as any);
    expect(registry.getByExport("good")).toBeDefined();
    const bad = { kind: "mystery", expand: () => 1 };
    registry.registerMacros(flattenMacrosConfig({ bad: bad as any }), {} as any);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("reports duplicate export names", () => {
    const { diagnostics, registry } = makeRegistry();
    registry.registerMacros(flattenMacrosConfig({ dup: macro as any }), {} as any);
    const other = { kind: "call", id: "proj/other", expand: () => 2 };
    registry.registerMacros(flattenMacrosConfig({ dup: other as any }), {} as any);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("overrides builtin macros with a warning", () => {
    const { diagnostics, registry } = makeRegistry();
    const builtin = { kind: "call", id: "@jsmacro/macros/json", expand: () => 1 };
    registry.registerMacros(flattenMacrosConfig({ json: builtin as any }), {} as any);
    const projectMacro = { kind: "call", expand: () => 2 };
    registry.registerMacros(flattenMacrosConfig({ json: projectMacro as any }), {} as any);
    expect(diagnostics.list().some((d: any) => d.code === "JS0011")).toBe(true);
  });

  it("reports options parse failures", () => {
    const { diagnostics, registry } = makeRegistry();
    const withOptions = {
      kind: "call",
      expand: () => 1,
      options: {
        parse: () => {
          throw new Error("bad option");
        },
        default: 1,
      },
    };
    registry.registerMacros(flattenMacrosConfig({ opt: withOptions as any }), {} as any);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("overrideMacros replaces same-named exports", () => {
    const { registry } = makeRegistry();
    registry.registerMacros(flattenMacrosConfig({ a: macro as any }), {} as any);
    const replacement = { kind: "call", expand: () => 2 };
    registry.overrideMacros(flattenMacrosConfig({ a: replacement as any }), {} as any);
    expect(registry.getByExport("a")?.definition).toBe(replacement);
  });
});

describe("registry kinds, plugins and compat", () => {
  it("rejects duplicate kinds", () => {
    const { diagnostics, registry } = makeRegistry();
    const handler = { kind: "custom", discover: () => undefined } as any;
    registry.registerKinds([handler]);
    registry.registerKinds([handler]);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("rejects duplicate plugins and their kinds/nodes", () => {
    const { diagnostics, registry } = makeRegistry();
    const plugin = {
      name: "p",
      kinds: [{ kind: "custom", discover: () => undefined }],
      nodes: [{ type: "Foo" }],
    } as any;
    registry.registerPlugins([plugin]);
    registry.registerPlugins([plugin]);
    expect(diagnostics.hasErrors()).toBe(true);
  });

  it("checks compatibility ranges", () => {
    const { registry } = makeRegistry();
    expect(registry.checkCompat(undefined, "1.0.0")).toBe(true);
    expect(registry.checkCompat(">=1.0.0", "1.2.3")).toBe(true);
  });

  it("clones registry state", () => {
    const { registry } = makeRegistry();
    registry.registerMacros(flattenMacrosConfig({ a: macro as any }), {} as any);
    const clone = registry.clone();
    expect(clone.getByExport("a")).toBeDefined();
    expect(clone.getExportNames()).toContain("a");
  });
});

describe("registry dependencies and invoke resolution", () => {
  it("records package dependencies and checks declarations", () => {
    const { registry } = makeRegistry();
    registry.setPackageDependencies("caller", "1.0.0", { dep: "2.0.0" });
    expect(registry.isDependencyDeclared({ package: "caller", version: "1.0.0" }, "caller")).toBe(
      true,
    );
    expect(registry.isDependencyDeclared({ package: "caller", version: "1.0.0" }, "dep")).toBe(
      true,
    );
    expect(registry.isDependencyDeclared({ package: "caller", version: "1.0.0" }, "other")).toBe(
      false,
    );
    expect(registry.isDependencyDeclared({ package: "unknown", version: "1.0.0" }, "dep")).toBe(
      true,
    );
  });

  it("resolves invoke targets by exact id", () => {
    const { registry } = makeRegistry();
    registry.registerMacros(flattenMacrosConfig({ a: macro as any }), {} as any);
    const entry = registry.getByExport("a")!;
    expect(registry.resolveInvoke(entry.identity.id)).toBe(entry);
  });

  it("resolves isolated dependency targets", () => {
    const { registry } = makeRegistry();
    const depMacro = { kind: "call", expand: () => 2 };
    registry.registerMacros(flattenMacrosConfig({ util: depMacro as any }), {} as any, {
      package: "dep",
      version: "2.0.0",
      isolate: true,
    });
    registry.setPackageDependencies("caller", "1.0.0", { dep: "2.0.0" });
    const target = registry.resolveInvoke("dep/util", { package: "caller", version: "1.0.0" });
    expect(target?.identity.package).toBe("dep");
  });

  it("returns undefined for unknown invoke targets", () => {
    const { registry } = makeRegistry();
    expect(
      registry.resolveInvoke("missing", { package: "caller", version: "1.0.0" }),
    ).toBeUndefined();
  });
});

describe("registry hooks and program lifecycle", () => {
  it("applies config hooks", async () => {
    const { registry } = makeRegistry();
    const plugin = {
      name: "hook-plugin",
      hooks: {
        onConfig: (config: any) => ({ ...config, changed: true }),
      },
    } as any;
    registry.registerPlugins([plugin]);
    const result = await registry.applyConfigHooks({} as any, {});
    expect((result as any).changed).toBe(true);
  });

  it("runs program start and end hooks", async () => {
    const { registry } = makeRegistry();
    const collectMacro = {
      kind: "call",
      phase: "collect",
      onProgramStart: (ctx: any) => {
        ctx.state?.set?.("started", true);
      },
      expand: () => 1,
    };
    const emitMacro = {
      kind: "call",
      phase: "emit",
      onProgramEnd: () => ({ artifacts: [] }),
      expand: () => 1,
    };
    registry.registerMacros(
      flattenMacrosConfig({ c: collectMacro as any, e: emitMacro as any }),
      {} as any,
    );
    const base = { state: { view: () => ({ get: () => undefined, set: () => undefined }) } } as any;
    await registry.runProgramStart(base);
    const artifacts = await registry.runProgramEnd(base);
    expect(Array.isArray(artifacts)).toBe(true);
  });
});
