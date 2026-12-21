import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type {
  CompileEnv,
  CompilerPlugin,
  DebugSnapshot,
  Diagnostic,
  EmittedFile,
  JSMacroConfig,
  MacroArtifact,
  MacroDefinition,
  Program,
  MacroRuntimeLike,
  MacroTraceEntry,
  ResolvedConfig,
  SourceFile,
  SourceSpan,
} from "../types/index.js";
import { collectNodes, isNode, removeNodeFromTree } from "../ast/traverse.js";
import { DiagnosticCollector } from "../diagnostics/collector.js";
import { formatDiagnostics } from "../diagnostics/format.js";
import { hashValue, sha256 } from "../utils/hash.js";
import { matchGlob } from "../utils/glob.js";
import { runMacro } from "@jsmacro/runtime";
import type { ParserAdapter, ParsedInput } from "./parser.js";
import { MacroRegistry, flattenMacrosConfig } from "./registry.js";
import { ModuleResolver } from "./resolver.js";
import { Expander } from "./expander.js";
import {
  MetadataStore,
  ScopedMetadataStore,
  SharedStateStore,
  parseStateDependency,
} from "./state.js";
import { UniqueIdGenerator } from "../ast/factory.js";
import { createSourceAPI, SourceMapBuilderImpl } from "./source.js";
import { CodeGenerator } from "./codegen.js";
import { Optimizer } from "./optimizer.js";
import { validateNoResidualMacros } from "./validation.js";
import { FileCache, CACHE_FORMAT_VERSION, type FileCacheKey } from "./cache.js";
import { createDebugController, type DebugController } from "../debugger/controller.js";
import {
  readLockfileVersions,
  resolveMacroPackages,
  type MacroPackageResolution,
} from "./dependency.js";
import {
  buildDependencyGraph,
  hashClosureFiles,
  hashModuleClosures,
  reportStateDependencyCycles,
  type DependencyGraph,
} from "./dependency-graph.js";
import { invokeHook } from "./hooks.js";

export interface CompileOptions {
  projectRoot: string;
  inputs: ParsedInput[];
  parser: ParserAdapter;
  config: JSMacroConfig;
  coreVersion?: string;
  noCache?: boolean;
  diagnosticsFormat?: "codeframe" | "json" | "unix";
  /** Config file path reported in debug `compileStart` events. */
  configFile?: string;
  /** Optional debug controller; enables debugger hooks for this compilation. */
  debug?: DebugController;
  /** Macro packages to resolve (with dependency/diamond handling) before registration. */
  macroPackages?: string[];
  /** Invoked as soon as one file finishes (success, cache hit or failure). */
  onFileComplete?: (summary: FileCompletion) => void;
}

export interface FileCompletion {
  path: string;
  failed: boolean;
  cacheHit: boolean;
}

export interface CompiledFile {
  path: string;
  code?: string;
  sourceMap?: string;
  cacheHit: boolean;
  failed: boolean;
}

export interface CompileTrace {
  executed: number;
  cacheHits: number;
  files: number;
  /** Per-macro execution and file cache hit entries in deterministic file order. */
  entries: MacroTraceEntry[];
}

export interface CompileResult {
  files: CompiledFile[];
  artifacts: MacroArtifact[];
  diagnostics: readonly Diagnostic[];
  config: ResolvedConfig;
  report: string;
  trace: CompileTrace;
  /** Debugger snapshot when debug mode is enabled. */
  debug?: DebugSnapshot;
}

function resolveConfig(input: JSMacroConfig): ResolvedConfig {
  return {
    ...input,
    macros: input.macros ?? {},
    plugins: input.plugins ?? [],
    mode: input.mode ?? "production",
    aliases: input.aliases ?? [],
    cache: {
      enabled: input.cache?.enabled ?? true,
      dir: input.cache?.dir ?? "node_modules/.cache/jsmacro",
    },
    sourcemap: input.sourcemap ?? true,
    diagnostics: {
      max: input.diagnostics?.max ?? 100,
      format: input.diagnostics?.format ?? "codeframe",
    },
    packageDependencyStrategy: input.packageDependencyStrategy ?? "fail",
    debug: {
      enabled: input.debug?.enabled ?? false,
      level: input.debug?.level ?? "normal",
      recordExpansionChain: input.debug?.recordExpansionChain ?? true,
      retainIntermediateAST: input.debug?.retainIntermediateAST ?? false,
    },
  };
}

function mergeGraphInto(target: DependencyGraph, source: DependencyGraph): void {
  for (const [id, node] of source.nodes) {
    if (!target.nodes.has(id)) target.nodes.set(id, node);
  }
  for (const edge of source.edges) target.edges.add(edge);
  for (const [stateId, owner] of source.stateOwners) {
    if (!target.stateOwners.has(stateId)) target.stateOwners.set(stateId, owner);
  }
}

interface FileContextInfo {
  registry: MacroRegistry;
  config: ResolvedConfig;
  overrideKey: string;
}

/** Hash entry-override macro definitions including function implementations. */
function hashOverrideDefinitions(
  matched: ReadonlyArray<[string, { macros?: JSMacroConfig["macros"] }]>,
): string {
  const entries = matched.flatMap(([pattern, override]) => {
    const definitions = flattenMacrosConfig(override.macros);
    return [
      {
        pattern,
        macros: definitions.map(({ exportName, definition, options }) => ({
          exportName,
          id: definition.id,
          kind: definition.kind,
          phase: definition.phase,
          cache: definition.cache,
          dependencies: definition.dependencies,
          stateDependencies: definition.stateDependencies,
          state: definition.state,
          implementation: definition.expand.toString(),
          options,
        })),
      },
    ];
  });
  return hashValue(entries);
}

function hashPlugins(plugins: readonly CompilerPlugin[]): unknown[] {
  const source = (value: unknown): string =>
    typeof value === "function" ? value.toString() : (JSON.stringify(value) ?? "undefined");
  return plugins.map((plugin) => ({
    name: plugin.name,
    version: plugin.version,
    kinds: (plugin.kinds ?? []).map((kind) => ({
      kind: kind.kind,
      discover: source(kind.discover),
      validate: source(kind.validate),
    })),
    nodes: (plugin.nodes ?? []).map((node) => ({
      type: node.type,
      compat: node.compat,
      validate: source(node.validate),
      print: source(node.print),
    })),
    evaluators: (plugin.evaluators ?? []).map((evaluator) => ({
      name: evaluator.name,
      test: source(evaluator.test),
      evaluate: source(evaluator.evaluate),
    })),
    hooks: Object.fromEntries(
      Object.entries(plugin.hooks ?? {}).map(([name, hook]) => [name, source(hook)]),
    ),
  }));
}

/** Compile all source files through the frozen 11-stage pipeline. */
export async function compile(options: CompileOptions): Promise<CompileResult> {
  const compileStartedAt = Date.now();
  const projectRoot = resolvePath(options.projectRoot);
  let config = resolveConfig(options.config);
  const debug =
    options.debug ?? (config.debug.enabled ? createDebugController(config.debug) : undefined);
  if (debug) {
    config = {
      ...config,
      debug: {
        enabled: debug.options.enabled,
        level: debug.options.level,
        recordExpansionChain: debug.options.recordExpansionChain,
        retainIntermediateAST: debug.options.retainIntermediateAST,
      },
    };
  }
  let projectIdentity = { name: "<project>", version: "0.0.0" };
  const packagePath = resolvePath(projectRoot, "package.json");
  if (existsSync(packagePath)) {
    try {
      const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
        name?: string;
        version?: string;
      };
      projectIdentity = {
        name: pkg.name ?? "<project>",
        version: pkg.version ?? "0.0.0",
      };
    } catch {
      // Keep the fallback identity when the manifest is unreadable.
    }
  }

  const fileContext = new AsyncLocalStorage<SourceFile>();
  let currentFile: SourceFile | undefined;
  const diagnostics = new DiagnosticCollector({
    max: config.diagnostics.max,
    currentFile: () => fileContext.getStore()?.path ?? currentFile?.path ?? "<project>",
    currentSpan: () => {
      const file = fileContext.getStore() ?? currentFile;
      return file
        ? { sourceId: file.sourceId, start: 0, end: 0, line: 1, column: 0 }
        : { sourceId: "<project>", start: 0, end: 0, line: 1, column: 0 };
    },
  });

  debug?.emitCompileStart({
    configFile: options.configFile ?? "jsmacro.config.js",
    entryFiles: options.inputs.map((input) => input.path),
  });

  const state = new SharedStateStore(diagnostics);
  const meta = new MetadataStore();
  const unique = new UniqueIdGenerator();

  // Stage 1: resolve macro packages and their dependency graph (diamond handling).
  const packageSpecifiers = [...(options.macroPackages ?? config.macroPackages ?? [])];
  let packageResolution: MacroPackageResolution | undefined;
  if (packageSpecifiers.length > 0) {
    packageResolution = await resolveMacroPackages(packageSpecifiers, {
      projectRoot,
      from: packagePath,
      coreVersion: options.coreVersion ?? "1.0.0",
      strategy: config.packageDependencyStrategy,
      diagnostics,
    });
  }

  const registry = new MacroRegistry(diagnostics, state, projectIdentity);
  if (packageResolution) {
    const configPluginNames = new Set(config.plugins.map((plugin) => plugin.name));
    const extraPlugins = [];
    for (const pkg of packageResolution.packages) {
      for (const plugin of pkg.plugins) {
        if (configPluginNames.has(plugin.name)) continue;
        configPluginNames.add(plugin.name);
        extraPlugins.push(plugin);
      }
    }
    registry.registerPlugins([...config.plugins, ...extraPlugins]);
    registry.registerKinds(packageResolution.packages.flatMap((pkg) => pkg.kinds));
  } else {
    registry.registerPlugins(config.plugins);
  }

  const emptyProgram: Program = {
    type: "Program",
    body: [],
    sourceType: "module",
    context: "program",
    origin: { kind: "synthetic", macroId: "" },
    span: { sourceId: "", start: 0, end: 0, line: 1, column: 0 },
  };
  const sourceFiles: SourceFile[] = options.inputs.map((input) => ({
    path: input.path,
    sourceId: input.sourceId ?? input.path,
    text: input.text,
    ast: emptyProgram,
    hash: sha256(input.text),
  }));

  const baseEnv = {
    registry,
    runtime: { run: runMacro as MacroRuntimeLike["run"] },
    sourceFiles,
    diagnostics,
    sourceMap: new SourceMapBuilderImpl("<project>"),
    source: createSourceAPI(
      projectRoot,
      sourceFiles[0] ??
        ({ path: "", sourceId: "", text: "", ast: emptyProgram, hash: "" } as SourceFile),
    ),
    config,
    meta,
    projectRoot,
    parser: options.parser,
    nodeTypes: new Set<string>(registry.nodes.keys()),
    evaluators: registry.evaluators,
    ...(debug ? { debug } : {}),
  };

  if (debug?.options.pauseOnStart) {
    await debug.waitForStart({ file: options.inputs[0]?.path });
  }

  config = resolveConfig(await registry.applyConfigHooks(config, baseEnv as CompileEnv));
  baseEnv.config = config;

  // Stage 1/4: config + registry. Packages register topologically before the
  // project config so project macros can explicitly override built-ins.
  if (packageResolution) {
    for (const pkg of packageResolution.packages) {
      registry.setPackageDependencies(
        pkg.packageName,
        pkg.version,
        packageResolution.dependencyVersions.get(pkg.key) ?? new Map(),
      );
      registry.registerMacros(flattenMacrosConfig(pkg.macros), config, {
        package: pkg.packageName,
        version: pkg.version,
        isolate: packageResolution.strategy === "isolate",
      });
    }
  }
  registry.registerMacros(flattenMacrosConfig(config.macros), config);
  config.macroOptions = Object.fromEntries(
    registry
      .all()
      .filter((entry) => entry.parsedOptions !== undefined)
      .map((entry) => [entry.identity.id, entry.parsedOptions]),
  );
  baseEnv.config = config;

  // Per-file entry overrides (multi-entry.md §1.2): matching entry configs
  // override same-named global macros and contribute to that file's configHash.
  const overrideRegistryCache = new Map<string, FileContextInfo>();
  const registryForFile = (filePath: string): FileContextInfo => {
    const overrides = config.entryOverrides;
    if (!overrides) return { registry, config, overrideKey: "" };
    const matched = Object.entries(overrides).filter(([pattern]) => matchGlob(pattern, filePath));
    if (matched.length === 0) return { registry, config, overrideKey: "" };
    const overrideHash = hashOverrideDefinitions(matched);
    const cacheKey = `${matched.map(([pattern]) => pattern).join("|")}:${overrideHash}`;
    let cached = overrideRegistryCache.get(cacheKey);
    if (!cached) {
      const fileRegistry = registry.clone();
      for (const [, override] of matched) {
        if (override.macros) {
          fileRegistry.overrideMacros(flattenMacrosConfig(override.macros), config);
        }
      }
      const macroOptions = Object.fromEntries(
        fileRegistry
          .all()
          .filter((entry) => entry.parsedOptions !== undefined)
          .map((entry) => [entry.identity.id, entry.parsedOptions]),
      );
      const fileConfig: ResolvedConfig = { ...config, macroOptions };
      cached = {
        registry: fileRegistry,
        config: fileConfig,
        overrideKey: overrideHash,
      };
      overrideRegistryCache.set(cacheKey, cached);
    }
    return cached;
  };
  const fileContextInfos = sourceFiles.map((file) => registryForFile(file.path));
  const sourcesForFormat = new Map<string, string>();
  const parseFailed = new Set<number>();

  // Stage 2: parse. A parse error only fails its own file (partial-compilation.md §1).
  for (let i = 0; i < sourceFiles.length; i += 1) {
    const file = sourceFiles[i]!;
    currentFile = file;
    const input = options.inputs[i]!;
    sourcesForFormat.set(file.path, input.text);
    const sourceType = file.path.endsWith(".cjs") ? "script" : "module";
    const parseSpan = (error: unknown): SourceSpan => {
      const detail = error as { lineNumber?: number; column?: number } | undefined;
      return {
        sourceId: file.sourceId,
        start: 0,
        end: 0,
        line: typeof detail?.lineNumber === "number" ? detail.lineNumber : 1,
        column: typeof detail?.column === "number" ? detail.column : 0,
      };
    };
    const fileDiagnostics = diagnostics.scope(file.path, {
      sourceId: file.sourceId,
      start: 0,
      end: 0,
      line: 1,
      column: 0,
    });
    let program: ReturnType<ParserAdapter["parse"]>;
    try {
      program = options.parser.parse(input.text, {
        sourceId: file.sourceId,
        filePath: file.path,
        sourceType,
        plugins: config.parser?.plugins ?? [],
        config,
      });
    } catch (error) {
      parseFailed.add(i);
      file.ast = {
        type: "Program",
        body: [],
        sourceType,
        span: parseSpan(error),
        context: "program",
        origin: { kind: "synthetic", macroId: "" },
      };
      fileDiagnostics.report({
        code: "JS0017",
        level: "error",
        message: `解析源文件失败: ${error instanceof Error ? error.message : String(error)}`,
        file: file.path,
        span: parseSpan(error),
        hint: "仅支持标准 JavaScript（含 JSX）；TypeScript 请先 transpile 为 JavaScript",
      });
      continue;
    }
    for (const { plugin, hooks } of registry.hookList) {
      if (!hooks.onParse) continue;
      const outcome = await invokeHook(
        fileDiagnostics,
        plugin.name,
        "onParse",
        () => hooks.onParse!({ ...file, ast: program }, baseEnv as CompileEnv),
        file.path,
      );
      if (outcome.ok && isNodeLike(outcome.value)) {
        program = outcome.value as typeof program;
      }
    }
    file.ast = program;
  }

  // Stage 1–5 (collect phase): program hooks run before any file is transformed.
  state.seed(projectIdentity.name, undefined);
  await registry.runProgramStart({
    program: sourceFiles[0]?.ast ?? {
      type: "Program",
      body: [],
      sourceType: "module",
      context: "program",
      origin: { kind: "synthetic", macroId: "" },
      span: { sourceId: "", start: 0, end: 0, line: 1, column: 0 },
    },
    sourceFiles,
    phase: "collect",
    state: state.view(projectIdentity.name, "collect"),
    meta,
    diagnostics,
    config,
  });

  // Stage 4/5: build the dependency graph once after config resolution and
  // detect shared-state dependency cycles (dependency-graph.md §2, JS0110).
  const dependencyGraph = buildDependencyGraph({ sourceFiles }, registry);
  const seenRegistries = new Set<MacroRegistry>([registry]);
  for (const info of fileContextInfos) {
    if (seenRegistries.has(info.registry)) continue;
    seenRegistries.add(info.registry);
    mergeGraphInto(dependencyGraph, buildDependencyGraph({ sourceFiles }, info.registry));
  }
  reportStateDependencyCycles(dependencyGraph, diagnostics);

  // Base config hash excludes `entryOverrides`: matched entry configs join the
  // per-file configHash so an override only invalidates its own files.
  const configHash = hashValue({
    config: {
      mode: config.mode,
      aliases: config.aliases,
      parser: config.parser,
      macros: config.macros,
      macroOptions: config.macroOptions,
      sourcemap: config.sourcemap,
    },
  });
  const packageModuleEntries = [
    ...(packageResolution?.packages.flatMap((pkg) => [
      ...Object.values(pkg.moduleFiles.macros),
      ...pkg.moduleFiles.kinds,
      ...pkg.moduleFiles.plugins,
    ]) ?? []),
  ];
  const macroEntries = registry.all().map((entry) => {
    const definition = entry.definition;
    const moduleImports = definition.moduleImports ?? [];
    return {
      id: entry.identity.id,
      name: entry.identity.name,
      version: entry.identity.version,
      kind: definition.kind,
      phase: definition.phase,
      cache: definition.cache,
      dependencies: definition.dependencies,
      stateDependencies: definition.stateDependencies,
      state: definition.state,
      hasCacheKey: typeof definition.cacheKey === "function",
      implementation: definition.expand.toString(),
      cacheKeyImplementation:
        typeof definition.cacheKey === "function" ? definition.cacheKey.toString() : "",
      ...(moduleImports.length > 0
        ? {
            moduleImports,
            moduleImportsHash: hashClosureFiles(
              moduleImports.map((path) => resolvePath(projectRoot, path)),
            ),
          }
        : {}),
    };
  });
  const lockfile = readLockfileVersions(projectRoot);
  const lockfileHash = lockfile.lockfile ? sha256(readFileSync(lockfile.lockfile, "utf8")) : "";
  const registryHash = hashValue({
    projectIdentity,
    coreVersion: options.coreVersion ?? "1.0.0",
    macros: macroEntries,
    plugins: hashPlugins(registry.plugins),
    lockfileHash,
    macroPackages:
      packageResolution?.packages.map((pkg) => ({
        name: pkg.packageName,
        version: pkg.version,
        key: pkg.key,
        dependencies: pkg.dependencies.map((dep) => `${dep.name}@${dep.version}`),
      })) ?? [],
    packageModuleClosures:
      packageModuleEntries.length > 0 ? hashModuleClosures(packageModuleEntries) : "",
    packageResolutionStrategy: packageResolution?.strategy ?? config.packageDependencyStrategy,
  });

  const cache = new FileCache(
    resolvePath(projectRoot, config.cache.dir),
    diagnostics,
    config.cache.enabled && options.noCache !== true,
  );

  const codegen = new CodeGenerator(registry.nodes);
  const optimizer = new Optimizer(registry.evaluators);
  // Only project-level errors (config/package/registry) fail every file; a
  // per-file diagnostic must stay isolated to that file (partial compilation).
  const hadGlobalErrors = diagnostics
    .list()
    .some((diagnostic) => diagnostic.level === "error" && diagnostic.file.startsWith("<"));

  const resultsByIndex: Array<CompiledFile | undefined> = new Array(sourceFiles.length);
  const artifactsByIndex: MacroArtifact[][] = sourceFiles.map(() => []);
  const emittedByIndex: EmittedFile[][] = sourceFiles.map(() => []);
  const traceByIndex: MacroTraceEntry[][] = sourceFiles.map(() => []);
  const executedByIndex = new Array<number>(sourceFiles.length).fill(0);

  const finishFile = (index: number, file: SourceFile, result: CompiledFile): void => {
    resultsByIndex[index] = result;
    try {
      options.onFileComplete?.({
        path: file.path,
        failed: result.failed,
        cacheHit: result.cacheHit,
      });
    } catch {
      // Observer failures must never break compilation.
    }
  };

  const processFile = (file: SourceFile, index: number): Promise<void> =>
    fileContext.run(file, async () => {
      if (parseFailed.has(index)) {
        traceByIndex[index] = [{ file: file.path, macroId: null, cacheHit: false }];
        finishFile(index, file, { path: file.path, cacheHit: false, failed: true });
        return;
      }
      const info = fileContextInfos[index]!;
      const fileDiagnostics = diagnostics.scope(file.path, {
        sourceId: file.sourceId,
        start: 0,
        end: 0,
        line: 1,
        column: 0,
      });
      const fileEnv: CompileEnv = {
        ...baseEnv,
        registry: info.registry,
        config: info.config,
        diagnostics: fileDiagnostics,
        meta: new ScopedMetadataStore(meta, index),
      };
      const resolver = new ModuleResolver(info.config, info.registry, fileDiagnostics, fileEnv);
      const resolution = await resolver.resolve(file);

      const expander = new Expander(
        {
          ...fileEnv,
          source: createSourceAPI(projectRoot, file),
          sourceMap: new SourceMapBuilderImpl(file.sourceId),
        },
        info.registry,
        resolution,
        file,
        fileDiagnostics,
        state,
        unique,
      );

      // Static calls are discovered before any cache lookup (caching.md §2.1).
      const plan = await expander.plan();
      let hasStaticNoCache = false;
      const staticDefinitions = new Set<MacroDefinition>();
      for (const call of plan) {
        if (call.macro.cache === false) hasStaticNoCache = true;
        staticDefinitions.add(call.macro);
      }

      // stateHash covers only static calls' declared stateDependencies.
      const stateComponents: Record<string, { present: boolean; value?: unknown }> = {};
      for (const call of plan) {
        for (const declaration of call.macro.stateDependencies ?? []) {
          const parsed = parseStateDependency(declaration);
          const fullKey = `${parsed.owner ?? call.macroId}:${parsed.key}`;
          if (fullKey in stateComponents) continue;
          stateComponents[fullKey] = state.rawHas(fullKey)
            ? { present: true, value: state.rawGet(fullKey) }
            : { present: false };
        }
      }
      const stateHash =
        Object.keys(stateComponents).length > 0 ? hashValue(stateComponents) : undefined;

      // macroExtra covers only static calls' cacheKey() result.
      let macroExtra: Record<string, string> | undefined;
      for (const call of plan) {
        if (typeof call.macro.cacheKey !== "function") continue;
        try {
          const value = await expander.computeCacheKey(call);
          if (value !== undefined) {
            macroExtra ??= {};
            macroExtra[call.callId] = value;
          }
        } catch (error) {
          fileDiagnostics.report({
            code: "JS0102",
            level: "error",
            message: `宏 "${call.macroId}" 的 cacheKey() 执行失败: ${
              error instanceof Error ? error.message : String(error)
            }`,
            file: file.path,
            span: call.span,
          });
          hasStaticNoCache = true;
        }
      }

      const dependencies = {
        files: {} as Record<string, string>,
        env: {} as Record<string, string>,
      };
      for (const definition of staticDefinitions) {
        for (const pattern of definition.dependencies?.files ?? []) {
          for (const path of createSourceAPI(projectRoot, file).listFiles(pattern)) {
            dependencies.files[path] = createSourceAPI(projectRoot, file).fileHash(path) ?? "";
          }
        }
        for (const name of definition.dependencies?.env ?? []) {
          dependencies.env[name] = process.env[name] ?? "";
        }
      }

      const fileConfigHash = hashValue({ config: configHash, override: info.overrideKey });
      const cacheKey: FileCacheKey = {
        filePath: file.path,
        sourceHash: file.hash,
        configHash: fileConfigHash,
        registryHash,
        dependencies,
        ...(stateHash !== undefined ? { stateHash } : {}),
        ...(macroExtra ? { macroExtra } : {}),
        version: CACHE_FORMAT_VERSION,
      };

      const cached = hasStaticNoCache || hadGlobalErrors ? undefined : cache.read(cacheKey);
      if (cached) {
        artifactsByIndex[index] = cached.artifacts ?? [];
        traceByIndex[index] = [{ file: file.path, macroId: null, cacheHit: true }];
        finishFile(index, file, {
          path: file.path,
          code: cached.code,
          sourceMap: cached.sourceMap,
          cacheHit: true,
          failed: false,
        });
        return;
      }

      const expansionStartedAt = Date.now();
      const expansion = await expander.run();
      const expansionDuration = Date.now() - expansionStartedAt;
      executedByIndex[index] = expansion.executed;
      traceByIndex[index] = expansion.trace;
      debug?.emitExpansionComplete({
        file: file.path,
        totalMacros: expansion.executed,
        duration: expansionDuration,
      });

      // Import elimination: remove macro imports with no remaining runtime references.
      const importIdentifiers = new Set<string>();
      for (const binding of resolution.bindings.values()) importIdentifiers.add(binding.localName);
      const remainingRefs = new Set<string>();
      const scanRefs = (node: unknown): void => {
        if (!isNode(node)) return;
        if (resolution.macroImportNodes.has(node)) return;
        // Calls that failed preserve their original node; ignore them here so
        // they do not produce JS0012/JS0601 noise on top of the macro diagnostic.
        if (expander.isFailed(node)) return;
        if (node.type === "Identifier" && importIdentifiers.has(String(node.name))) {
          remainingRefs.add(String(node.name));
        }
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) value.forEach(scanRefs);
          else scanRefs(value);
        }
      };
      scanRefs(file.ast);
      for (const importNode of resolution.macroImportNodes) {
        const usedNames = new Set<string>();
        for (const node of collectNodes(importNode, () => true)) {
          if (node.type === "Identifier") usedNames.add(String(node.name));
        }
        if ([...usedNames].some((name) => remainingRefs.has(name))) {
          fileDiagnostics.report({
            code: "JS0012",
            level: "error",
            message: "jsmacro 的导出不能作为运行时值使用",
            file: file.path,
            span: importNode.span,
          });
        } else {
          removeNodeFromTree(file.ast, importNode);
        }
      }

      optimizer.optimize(file.ast);
      optimizer.eliminateDeadBranches(file.ast);

      const bindingNames = new Set(importIdentifiers);
      validateNoResidualMacros(
        file.ast,
        new Set(),
        bindingNames,
        fileDiagnostics,
        file.path,
        (node) => expander.isFailed(node),
      );

      const failed = hadGlobalErrors || fileDiagnostics.hasErrors();
      let emitted: { code: string; sourceMap?: string } = { code: "" };
      if (!failed) {
        emitted = codegen.generate(file.ast, {
          sourceMap: info.config.sourcemap,
          sourceId: file.sourceId,
        });
        if (emitted.sourceMap) debug?.attachSourceMap(file.path, emitted.sourceMap);
      }

      let cacheWriteFailed = false;
      if (!failed && !expansion.noCache) {
        try {
          cache.write(cacheKey, {
            filePath: file.path,
            code: emitted.code,
            ...(emitted.sourceMap ? { sourceMap: emitted.sourceMap } : {}),
            artifacts: expansion.artifacts,
          });
        } catch (error) {
          cacheWriteFailed = true;
          fileDiagnostics.report({
            code: "JS0206",
            level: "error",
            message: `写入文件缓存失败: ${error instanceof Error ? error.message : String(error)}`,
            file: file.path,
            span: { sourceId: file.sourceId, start: 0, end: 0, line: 1, column: 0 },
          });
        }
      }

      const outputFailed = failed || cacheWriteFailed;
      finishFile(index, file, {
        path: file.path,
        ...(outputFailed ? {} : { code: emitted.code, sourceMap: emitted.sourceMap }),
        cacheHit: false,
        failed: outputFailed,
      });
      artifactsByIndex[index] = outputFailed ? [] : expansion.artifacts;
      if (!outputFailed) {
        emittedByIndex[index] = [
          {
            path: file.path,
            content: emitted.code,
            ...(emitted.sourceMap ? { sourceMap: emitted.sourceMap } : {}),
          },
        ];
      }
    });

  // Transform stage: per-file async scheduling; order of results, artifacts
  // and diagnostics stays deterministic (concurrency.md §1).
  await Promise.all(sourceFiles.map((file, index) => processFile(file, index)));

  const results = resultsByIndex.filter((result): result is CompiledFile => Boolean(result));
  const artifacts = artifactsByIndex.flat();
  const emittedFiles = emittedByIndex.flat();
  const traceEntries = traceByIndex.flat();
  const executedTotal = executedByIndex.reduce((sum, count) => sum + count, 0);

  // Stage 10: emit program hooks and plugin hooks.
  await registry.runProgramEnd({
    program: sourceFiles[0]?.ast ?? {
      type: "Program",
      body: [],
      sourceType: "module",
      context: "program",
      origin: { kind: "synthetic", macroId: "" },
      span: { sourceId: "", start: 0, end: 0, line: 1, column: 0 },
    },
    sourceFiles,
    phase: "emit",
    state: state.view(projectIdentity.name, "emit"),
    meta,
    diagnostics,
    config,
  });
  for (const { plugin, hooks } of registry.hookList) {
    if (!hooks.onEmit) continue;
    const outcome = await invokeHook(
      diagnostics,
      plugin.name,
      "onEmit",
      () =>
        hooks.onEmit!(
          sourceFiles[0]?.ast ?? {
            type: "Program",
            body: [],
            sourceType: "module",
            context: "program",
            origin: { kind: "synthetic", macroId: "" },
            span: { sourceId: "", start: 0, end: 0, line: 1, column: 0 },
          },
          artifacts,
          baseEnv as CompileEnv,
        ),
      "<emit>",
    );
    if (outcome.ok && Array.isArray(outcome.value)) emittedFiles.push(...outcome.value);
  }

  const sorted = [...diagnostics.finish()].sort((a, b) =>
    a.file === b.file ? a.span.start - b.span.start : a.file.localeCompare(b.file),
  );
  const errorCount = sorted.filter((diagnostic) => diagnostic.level === "error").length;
  const warningCount = sorted.filter((diagnostic) => diagnostic.level === "warning").length;
  debug?.emitCompileEnd({
    success: errorCount === 0,
    errorCount,
    warningCount,
    duration: Date.now() - compileStartedAt,
  });
  return {
    files: results,
    artifacts,
    diagnostics: sorted,
    config,
    report: formatDiagnostics(
      sorted,
      options.diagnosticsFormat ?? config.diagnostics.format,
      sourcesForFormat,
    ),
    trace: {
      executed: executedTotal,
      cacheHits: results.filter((result) => result.cacheHit).length,
      files: results.length,
      entries: traceEntries,
    },
    ...(debug ? { debug: debug.snapshot() } : {}),
  };
}

function isNodeLike(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { type?: unknown }).type === "string"
  );
}
