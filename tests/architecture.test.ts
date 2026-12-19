import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDependencyGraph,
  compile,
  defineMacro,
  DiagnosticCollector,
  findStateDependencyCycles,
  flattenMacrosConfig,
  invalidateByPath,
  MacroRegistry,
  scanLocalModuleClosure,
  SharedStateStore,
} from "@jsmacro/core";
import type { JSMacroConfig } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

const parser = createParserAdapter();

function build(
  inputs: Array<{ path: string; text: string }>,
  config: JSMacroConfig,
  root = process.cwd(),
) {
  return compile({
    projectRoot: root,
    config,
    parser,
    inputs: inputs.map((input) => ({
      path: input.path,
      sourceId: input.path,
      text: input.text,
    })),
  });
}

describe("dependency graph and invalidation", () => {
  it("builds uses / reads / imports / depends edges and propagates invalidation", () => {
    const diagnostics = new DiagnosticCollector();
    const state = new SharedStateStore(diagnostics);
    const registry = new MacroRegistry(diagnostics, state, { name: "proj", version: "1.0.0" });
    const sourceMacro = defineMacro({
      id: "proj/source",
      kind: "call" as const,
      dependencies: { files: ["data/*.json"] },
      moduleImports: ["macros/helper.js"],
      stateDependencies: ["routes"],
      expand: (ctx) => ctx.ast.literal(1),
    });
    const consumerMacro = defineMacro({
      id: "proj/consumer",
      kind: "call" as const,
      stateDependencies: ["proj/source:routes"],
      expand: (ctx) => ctx.ast.literal(2),
    });
    registry.registerMacros(
      flattenMacrosConfig({ source: sourceMacro, consumer: consumerMacro }),
      {},
    );
    const ast = parser.parse(
      `import { source, consumer } from "jsmacro";\nconst a = source();\nconst b = consumer();`,
      {
        sourceId: "src/app.js",
        filePath: "src/app.js",
        sourceType: "module",
        plugins: [],
        config: {} as never,
      },
    );
    const graph = buildDependencyGraph(
      {
        sourceFiles: [
          {
            path: "src/app.js",
            sourceId: "src/app.js",
            text: "",
            ast,
            hash: "",
          },
        ],
      },
      registry,
    );

    const hasEdge = (from: string, to: string, type: string) =>
      [...graph.edges].some((edge) => edge.from === from && edge.to === to && edge.type === type);
    expect(graph.nodes.get("file:src/app.js")?.kind).toBe("file");
    expect(graph.nodes.get("macro:proj/source")?.kind).toBe("macro");
    expect(graph.nodes.get("state:proj/source:routes")?.kind).toBe("state");
    expect(hasEdge("file:src/app.js", "macro:proj/source", "uses")).toBe(true);
    expect(hasEdge("file:src/app.js", "macro:proj/consumer", "uses")).toBe(true);
    expect(hasEdge("macro:proj/source", "file:data/*.json", "reads")).toBe(true);
    expect(hasEdge("macro:proj/source", "file:macros/helper.js", "imports")).toBe(true);
    expect(hasEdge("macro:proj/source", "state:proj/source:routes", "depends")).toBe(true);
    expect(hasEdge("macro:proj/consumer", "state:proj/source:routes", "depends")).toBe(true);

    const invalidated = invalidateByPath("data/*.json", graph);
    expect(invalidated.has("file:data/*.json")).toBe(true);
    expect(invalidated.has("macro:proj/source")).toBe(true);
    expect(invalidated.has("file:src/app.js")).toBe(true);
  });

  it("detects shared-state dependency cycles and reports JS0110", async () => {
    const collector = new DiagnosticCollector();
    const state = new SharedStateStore(collector);
    const registry = new MacroRegistry(collector, state, { name: "proj", version: "1.0.0" });
    const a = defineMacro({
      id: "proj/a",
      kind: "call" as const,
      stateDependencies: ["proj/b:routes"],
      expand: (ctx) => ctx.ast.literal(1),
    });
    const b = defineMacro({
      id: "proj/b",
      kind: "call" as const,
      stateDependencies: ["proj/a:routes"],
      expand: (ctx) => ctx.ast.literal(2),
    });
    registry.registerMacros(flattenMacrosConfig({ a, b }), {});
    const ast = parser.parse(`import { a, b } from "jsmacro";\nconst x = a();\nconst y = b();`, {
      sourceId: "src/app.js",
      filePath: "src/app.js",
      sourceType: "module",
      plugins: [],
      config: {} as never,
    });
    const graph = buildDependencyGraph(
      {
        sourceFiles: [{ path: "src/app.js", sourceId: "src/app.js", text: "", ast, hash: "" }],
      },
      registry,
    );
    expect(findStateDependencyCycles(graph)).toHaveLength(1);

    const result = await build(
      [
        {
          path: "src/app.js",
          text: `import { a, b } from "jsmacro";\nconst x = a();\nconst y = b();`,
        },
      ],
      { macros: { a, b }, cache: { enabled: false } },
    );
    const diagnostic = result.diagnostics.find((item) => item.code === "JS0110");
    expect(diagnostic).toBeTruthy();
    expect(diagnostic?.expansionChain).toEqual(["proj/a", "proj/b", "proj/a"]);
  });

  it("scans local module dependency closures statically", () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-closure-"));
    mkdirSync(join(root, "lib"), { recursive: true });
    const entry = join(root, "macro.js");
    const dep = join(root, "lib", "helper.js");
    const leaf = join(root, "lib", "leaf.js");
    writeFileSync(
      entry,
      `import { helper } from "./lib/helper.js";\nexport const m = (ctx) => helper(ctx);\n`,
    );
    writeFileSync(
      dep,
      `import { leaf } from "./leaf.js";\nexport function helper() { return leaf(); }\n`,
    );
    writeFileSync(leaf, `export function leaf() { return 1; }\n`);

    const closure = scanLocalModuleClosure(entry);
    expect(closure.files).toContain(entry);
    expect(closure.files).toContain(dep);
    expect(closure.files).toContain(leaf);
    const before = closure.hash;
    writeFileSync(leaf, `export function leaf() { return 2; }\n`);
    expect(scanLocalModuleClosure(entry).hash).not.toBe(before);
  });
});

describe("plugin hook fault isolation", () => {
  it("converts synchronous onDiscover failures to JS0900 and keeps expanding", async () => {
    const macro = defineMacro({
      id: "test/iso-discover",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(7),
    });
    const result = await build(
      [{ path: "src/app.js", text: `import { m } from "jsmacro";\nconst x = m();` }],
      {
        macros: { m: macro },
        cache: { enabled: false },
        plugins: [
          {
            name: "broken-discover",
            hooks: {
              onDiscover() {
                throw new Error("discover boom");
              },
            },
          },
        ],
      },
    );
    expect(result.diagnostics.some((item) => item.code === "JS0900")).toBe(true);
  });

  it("skips rejecting async hooks and still runs later plugins", async () => {
    let laterRan = false;
    const macro = defineMacro({
      id: "test/iso-expand",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(3),
    });
    const result = await build(
      [{ path: "src/app.js", text: `import { m } from "jsmacro";\nconst x = m();` }],
      {
        macros: { m: macro },
        cache: { enabled: false },
        plugins: [
          {
            name: "reject-expand",
            hooks: {
              async onExpand() {
                throw new Error("expand rejected");
              },
            },
          },
          {
            name: "later-plugin",
            hooks: {
              onExpand(call, output) {
                laterRan = true;
                return output;
              },
            },
          },
        ],
      },
    );
    expect(laterRan).toBe(true);
    expect(result.diagnostics.some((item) => item.code === "JS0900")).toBe(true);
  });

  it("reports JS0900 for failing onConfig and onEmit hooks", async () => {
    const macro = defineMacro({
      id: "test/iso-hooks",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(1),
    });
    const result = await build(
      [{ path: "src/app.js", text: `import { m } from "jsmacro";\nconst x = m();` }],
      {
        macros: { m: macro },
        cache: { enabled: false },
        plugins: [
          {
            name: "broken-config",
            hooks: {
              onConfig() {
                throw new Error("config boom");
              },
              async onEmit() {
                throw new Error("emit boom");
              },
            },
          },
        ],
      },
    );
    const codes = result.diagnostics.filter((item) => item.code === "JS0900").map((d) => d.message);
    expect(codes.some((message) => message.includes("onConfig"))).toBe(true);
    expect(codes.some((message) => message.includes("onEmit"))).toBe(true);
  });
});

describe("entry overrides", () => {
  it("applies per-entry macros and overrides same-named global macros", async () => {
    const globalTag = defineMacro({
      id: "test/global-tag",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal("global"),
    });
    const adminTag = defineMacro({
      id: "test/admin-tag",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal("admin"),
    });
    const text = `import { tag } from "jsmacro";\nconst x = tag();`;
    const result = await build(
      [
        { path: "src/admin/page.js", text },
        { path: "src/public/page.js", text },
      ],
      {
        macros: { tag: globalTag },
        entryOverrides: { "src/admin/**": { macros: { tag: adminTag } } },
        cache: { enabled: false },
      },
    );
    expect(result.diagnostics.filter((item) => item.level === "error")).toEqual([]);
    const admin = result.files.find((file) => file.path === "src/admin/page.js");
    const publicFile = result.files.find((file) => file.path === "src/public/page.js");
    expect(admin?.code).toContain('"admin"');
    expect(publicFile?.code).toContain('"global"');
  });

  it("invalidates only files matched by a changed entry override", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-overrides-"));
    const globalTag = defineMacro({
      id: "test/global-cache-tag",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal("global"),
    });
    const adminV1 = defineMacro({
      id: "test/admin-cache-tag",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal("v1"),
    });
    const adminV2 = defineMacro({
      id: "test/admin-cache-tag",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal("v2"),
    });
    const inputs = [
      { path: "src/admin/page.js", text: `import { tag } from "jsmacro";\nconst x = tag();` },
      { path: "src/public/page.js", text: `import { tag } from "jsmacro";\nconst x = tag();` },
    ];
    const configFor = (admin: typeof adminV1): JSMacroConfig => ({
      macros: { tag: globalTag },
      entryOverrides: { "src/admin/**": { macros: { tag: admin } } },
      cache: { enabled: true, dir: ".cache" },
      sourcemap: false,
    });
    const first = await build(inputs, configFor(adminV1), root);
    expect(first.files.find((file) => file.path === "src/admin/page.js")?.code).toContain('"v1"');
    const second = await build(inputs, configFor(adminV2), root);
    const admin = second.files.find((file) => file.path === "src/admin/page.js");
    const publicFile = second.files.find((file) => file.path === "src/public/page.js");
    expect(admin?.cacheHit).toBe(false);
    expect(admin?.code).toContain('"v2"');
    expect(publicFile?.cacheHit).toBe(true);
  });
});

describe("file-level concurrency", () => {
  it("overlaps async macros across files while keeping result order deterministic", async () => {
    let started = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const parallel = defineMacro({
      id: "test/parallel",
      kind: "call" as const,
      async expand(ctx) {
        started += 1;
        if (started === 2) release();
        await barrier;
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      [
        { path: "src/a.js", text: `import { p } from "jsmacro";\nconst a = p();` },
        { path: "src/b.js", text: `import { p } from "jsmacro";\nconst b = p();` },
      ],
      { macros: { p: parallel }, cache: { enabled: false } },
    );
    expect(started).toBe(2);
    expect(result.files.map((file) => file.path)).toEqual(["src/a.js", "src/b.js"]);
    expect(result.files[0]?.code).toContain("const a = 1");
    expect(result.files[1]?.code).toContain("const b = 1");
  });

  it("sorts diagnostics deterministically under concurrent files", async () => {
    const warnMacro = defineMacro({
      id: "test/warn",
      kind: "call" as const,
      async expand(ctx) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        ctx.diagnostics.warn("JS_TEST", `warning in ${ctx.source.currentFile.path}`);
        return ctx.ast.literal(1);
      },
    });
    const result = await build(
      [
        { path: "src/b.js", text: `import { w } from "jsmacro";\nconst b = w();` },
        { path: "src/a.js", text: `import { w } from "jsmacro";\nconst a = w();` },
      ],
      { macros: { w: warnMacro }, cache: { enabled: false } },
    );
    const warnings = result.diagnostics.filter((item) => item.code === "JS_TEST");
    expect(warnings.map((item) => item.file)).toEqual(["src/a.js", "src/b.js"]);
  });
});

describe("macro trace and static cache key components", () => {
  it("records per-macro trace entries and file cache hits", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-trace-"));
    const macro = defineMacro({
      id: "test/traced",
      kind: "call" as const,
      expand: (ctx) => ctx.ast.literal(5),
    });
    const inputs = [{ path: "src/app.js", text: `import { t } from "jsmacro";\nconst x = t();` }];
    const config: JSMacroConfig = {
      macros: { t: macro },
      cache: { enabled: true, dir: ".cache" },
      sourcemap: false,
    };
    const first = await build(inputs, config, root);
    const entry = first.trace.entries[0]!;
    expect(entry.macroId).toBe("test/traced");
    expect(entry.cacheHit).toBe(false);
    expect(entry.file).toBe("src/app.js");
    expect(entry.outputHash).toBeTruthy();
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);

    const second = await build(inputs, config, root);
    expect(second.trace.entries[0]).toMatchObject({ file: "src/app.js", cacheHit: true });
  });

  it("includes static cacheKey() results in macroExtra", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-cachekey-"));
    let version = "v1";
    const macro = defineMacro({
      id: "test/keyed",
      kind: "call" as const,
      cacheKey: () => version,
      expand: (ctx) => ctx.ast.literal(version),
    });
    const inputs = [{ path: "src/app.js", text: `import { k } from "jsmacro";\nconst x = k();` }];
    const config: JSMacroConfig = {
      macros: { k: macro },
      cache: { enabled: true, dir: ".cache" },
      sourcemap: false,
    };
    const first = await build(inputs, config, root);
    expect(first.files[0]?.cacheHit).toBe(false);
    expect(first.files[0]?.code).toContain('"v1"');
    const second = await build(inputs, config, root);
    expect(second.files[0]?.cacheHit).toBe(true);
    version = "v2";
    const third = await build(inputs, config, root);
    expect(third.files[0]?.cacheHit).toBe(false);
    expect(third.files[0]?.code).toContain('"v2"');
  });

  it("includes static stateDependencies values in stateHash", async () => {
    const root = mkdtempSync(join(tmpdir(), "jsmacro-statehash-"));
    const macro = defineMacro({
      id: "test/state-reader",
      kind: "call" as const,
      state: { value: "initial" },
      stateDependencies: ["value"],
      expand: (ctx) => ctx.ast.literal(String(ctx.state.get("value"))),
    });
    const inputs = [{ path: "src/app.js", text: `import { s } from "jsmacro";\nconst x = s();` }];
    const config: JSMacroConfig = {
      macros: { s: macro },
      cache: { enabled: true, dir: ".cache" },
      sourcemap: false,
    };
    const first = await build(inputs, config, root);
    expect(first.files[0]?.code).toContain('"initial"');
    const second = await build(inputs, config, root);
    expect(second.files[0]?.cacheHit).toBe(true);
  });
});
