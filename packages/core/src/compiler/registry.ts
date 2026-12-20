import semver from "semver";
import type {
  CompilerPlugin,
  CompileEnv,
  DiagnosticAPI,
  KindHandler,
  MacroDefinition,
  MacroIdentity,
  MacroRegistration,
  MacrosConfig,
  NodeHandler,
  ProgramContext,
  PureEvaluator,
  JSMacroConfig,
} from "../types/index.js";
import { isThenable } from "../utils/thenable.js";
import { SharedStateStore } from "./state.js";
import { invokeHook } from "./hooks.js";

export interface RegisteredMacro {
  definition: MacroDefinition;
  identity: MacroIdentity;
  options?: Record<string, unknown>;
  parsedOptions?: unknown;
}

const BUILT_IN_KINDS = new Set(["call", "tagged", "declaration"]);

function isMacroDefinition(value: unknown): value is MacroDefinition {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as MacroDefinition).kind === "string" &&
    typeof (value as MacroDefinition).expand === "function"
  );
}

function isRegistration(value: unknown): value is MacroRegistration {
  if (value === null || typeof value !== "object") return false;
  const keys = Object.keys(value as Record<string, unknown>);
  return (
    keys.every((key) => key === "macro" || key === "options") &&
    isMacroDefinition((value as MacroRegistration).macro)
  );
}

/** Flatten a nested `MacrosConfig` into `(exportName, definition, options)` triples. */
export function flattenMacrosConfig(
  config: MacrosConfig | undefined,
  prefix = "",
): Array<{ exportName: string; definition: MacroDefinition; options?: Record<string, unknown> }> {
  const out: Array<{
    exportName: string;
    definition: MacroDefinition;
    options?: Record<string, unknown>;
  }> = [];
  if (!config) return out;
  for (const [key, value] of Object.entries(config)) {
    if (isMacroDefinition(value)) {
      out.push({ exportName: `${prefix}${key}`, definition: value });
    } else if (isRegistration(value)) {
      out.push({ exportName: `${prefix}${key}`, definition: value.macro, options: value.options });
    } else if (value !== null && typeof value === "object") {
      if (prefix) {
        // Nested namespace: group keys do not contribute to the export name.
        out.push(...flattenMacrosConfig(value as MacrosConfig, prefix));
      } else {
        out.push(...flattenMacrosConfig(value as MacrosConfig, ""));
      }
    }
  }
  return out;
}

/** Macro, kind, node and plugin registry for one compilation. */
export class MacroRegistry {
  private readonly byId = new Map<string, RegisteredMacro>();
  private readonly byExport = new Map<string, RegisteredMacro>();
  readonly kinds = new Map<string, KindHandler>();
  readonly nodes = new Map<string, NodeHandler>();
  readonly evaluators: PureEvaluator[] = [];
  readonly plugins: CompilerPlugin[] = [];
  readonly hookList: Array<{
    plugin: CompilerPlugin;
    hooks: NonNullable<CompilerPlugin["hooks"]>;
  }> = [];
  private readonly packageDependencies = new Map<string, Map<string, string>>();

  constructor(
    private readonly diagnostics: DiagnosticAPI,
    private readonly state: SharedStateStore,
    readonly projectIdentity: { name: string; version: string },
  ) {}

  getById(id: string): RegisteredMacro | undefined {
    return this.byId.get(id);
  }

  /** Clone the registry so per-entry overrides can register without mutating the base. */
  clone(): MacroRegistry {
    const copy = new MacroRegistry(this.diagnostics, this.state, this.projectIdentity);
    for (const [id, entry] of this.byId) copy.byId.set(id, entry);
    for (const [name, entry] of this.byExport) copy.byExport.set(name, entry);
    for (const [kind, handler] of this.kinds) copy.kinds.set(kind, handler);
    for (const [type, handler] of this.nodes) copy.nodes.set(type, handler);
    copy.evaluators.push(...this.evaluators);
    copy.plugins.push(...this.plugins);
    copy.hookList.push(...this.hookList);
    for (const [key, dependencies] of this.packageDependencies) {
      copy.packageDependencies.set(key, new Map(dependencies));
    }
    return copy;
  }

  /**
   * Register entry-override macros (multi-entry.md §1.2). Same-named exports
   * replace the global registration without reporting JS0010.
   */
  overrideMacros(
    entries: ReturnType<typeof flattenMacrosConfig>,
    config: Readonly<JSMacroConfig>,
  ): void {
    for (const entry of entries) {
      const existing = this.byExport.get(entry.exportName);
      if (!existing) continue;
      this.byExport.delete(entry.exportName);
      if (existing.identity.name === entry.exportName) {
        this.byId.delete(existing.identity.id);
      }
    }
    this.registerMacros(entries, config);
  }

  getByExport(name: string): RegisteredMacro | undefined {
    return this.byExport.get(name);
  }

  getExportNames(): readonly string[] {
    return [...this.byExport.keys()];
  }

  all(): readonly RegisteredMacro[] {
    return [...this.byId.values()];
  }

  /** Register kind handlers loaded from macro packages; duplicates report JS0015. */
  registerKinds(kinds: readonly KindHandler[]): void {
    const span = { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 };
    for (const kind of kinds) {
      if (this.kinds.has(kind.kind) || BUILT_IN_KINDS.has(kind.kind)) {
        this.diagnostics.report({
          code: "JS0015",
          level: "error",
          message: `kind "${kind.kind}" 重复注册`,
          file: "<config>",
          span,
        });
        continue;
      }
      this.kinds.set(kind.kind, kind);
    }
  }

  /**
   * Record the resolved dependency versions of a macros package so isolated
   * registrations and cross-package `ctx.invoke()` can resolve the right version.
   */
  setPackageDependencies(
    packageName: string,
    version: string,
    dependencies: ReadonlyMap<string, string> | Record<string, string>,
  ): void {
    const key = `${packageName}@${version}`;
    const map = new Map<string, string>();
    if (dependencies instanceof Map) {
      for (const [name, resolvedVersion] of dependencies) map.set(name, resolvedVersion);
    } else {
      for (const [name, resolvedVersion] of Object.entries(dependencies)) {
        map.set(name, resolvedVersion);
      }
    }
    this.packageDependencies.set(key, map);
  }

  /** True when `macroId` belongs to a dependency declared by the caller package. */
  isDependencyDeclared(
    caller: { package: string; version: string },
    targetPackage: string,
  ): boolean {
    if (caller.package === targetPackage) return true;
    const dependencies = this.packageDependencies.get(`${caller.package}@${caller.version}`);
    if (!dependencies) return true;
    return dependencies.has(targetPackage);
  }

  /** Resolve a `ctx.invoke()` target, honouring isolated package dependency versions. */
  resolveInvoke(
    macroId: string,
    caller?: { package: string; version: string },
  ): RegisteredMacro | undefined {
    const exact = this.byId.get(macroId);
    if (exact) return exact;
    if (!caller) return undefined;
    const dependencies = this.packageDependencies.get(`${caller.package}@${caller.version}`);
    if (!dependencies) return undefined;
    const stripIsolation = (id: string): string => {
      const match = id.match(/^(@?[^@]+)@([^/]+)\/(.*)$/);
      return match ? match[3] : id;
    };
    const requested = stripIsolation(macroId);
    const requestedLast = requested.split("/").pop() ?? requested;
    for (const [depName, depVersion] of dependencies) {
      for (const entry of this.byId.values()) {
        if (entry.identity.package !== depName || entry.identity.version !== depVersion) {
          continue;
        }
        const candidate = stripIsolation(entry.identity.id);
        if (
          entry.identity.id === macroId ||
          candidate === requested ||
          candidate === macroId ||
          candidate.endsWith(`/${requested}`) ||
          candidate.endsWith(`/${macroId}`) ||
          entry.identity.name === requested ||
          entry.identity.name === requestedLast ||
          entry.identity.name === macroId ||
          `${depName}/${entry.identity.name}` === requested ||
          `${depName}/${entry.identity.name}` === macroId
        ) {
          return entry;
        }
      }
    }
    return this.byId.get(macroId);
  }

  /** Register compiler plugins in order; duplicates report JS0015. */
  registerPlugins(plugins: readonly CompilerPlugin[] = []): void {
    const seenPlugins = new Set<string>();
    for (const plugin of plugins) {
      if (seenPlugins.has(plugin.name)) {
        this.diagnostics.report({
          code: "JS0015",
          level: "error",
          message: `插件 "${plugin.name}" 重复注册`,
          file: "<config>",
          span: { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 },
        });
        continue;
      }
      seenPlugins.add(plugin.name);
      this.plugins.push(plugin);
      for (const kind of plugin.kinds ?? []) {
        if (this.kinds.has(kind.kind) || BUILT_IN_KINDS.has(kind.kind)) {
          this.diagnostics.report({
            code: "JS0015",
            level: "error",
            message: `kind "${kind.kind}" 重复注册`,
            file: "<config>",
            span: { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 },
          });
          continue;
        }
        this.kinds.set(kind.kind, kind);
      }
      for (const node of plugin.nodes ?? []) {
        if (this.nodes.has(node.type)) {
          this.diagnostics.report({
            code: "JS0015",
            level: "error",
            message: `节点类型 "${node.type}" 重复注册`,
            file: "<config>",
            span: { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 },
          });
          continue;
        }
        this.nodes.set(node.type, node);
      }
      this.evaluators.push(...(plugin.evaluators ?? []));
      if (plugin.hooks) this.hookList.push({ plugin, hooks: plugin.hooks });
    }
  }

  /** Register flattened macros. Returns entries that failed validation. */
  registerMacros(
    entries: ReturnType<typeof flattenMacrosConfig>,
    config: Readonly<JSMacroConfig>,
    context?: { package?: string; version?: string; isolate?: boolean },
  ): void {
    const configSpan = { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 };
    for (const entry of entries) {
      const { definition, exportName } = entry;
      const isBuiltin =
        definition.id?.startsWith("@jsmacro/macros/") === true || definition.kind === undefined;
      const pkg = context?.package ?? (isBuiltin ? "@jsmacro/macros" : this.projectIdentity.name);
      const version = context?.version ?? (isBuiltin ? "1.0.0" : this.projectIdentity.version);
      const id = context?.isolate
        ? `${pkg}@${version}/${exportName}`
        : (definition.id ?? `${pkg}/${exportName}`);
      const identity: MacroIdentity = { package: pkg, name: exportName, version, id };

      if (!BUILT_IN_KINDS.has(definition.kind) && !this.kinds.has(definition.kind)) {
        this.diagnostics.report({
          code: "JS0014",
          level: "error",
          message: `宏 "${exportName}" 使用了未注册的 kind "${definition.kind}"`,
          file: "<config>",
          span: configSpan,
        });
        continue;
      }

      const existing = this.byExport.get(exportName);
      if (existing && existing.identity.id !== id) {
        const overridingBuiltin = existing.identity.package === "@jsmacro/macros" && !isBuiltin;
        this.diagnostics.report({
          code: overridingBuiltin ? "JS0011" : "JS0010",
          level: overridingBuiltin ? "warning" : "error",
          message: overridingBuiltin
            ? `项目宏 "${exportName}" 覆盖了内置宏，请确认这是有意的`
            : `宏导出名 "${exportName}" 被不同身份重复注册`,
          file: "<config>",
          span: configSpan,
        });
        if (!overridingBuiltin) continue;
      }

      let parsedOptions: unknown;
      if (definition.options) {
        try {
          const raw = entry.options ?? definition.options.default;
          parsedOptions = definition.options.parse(raw);
        } catch (error) {
          this.diagnostics.report({
            code: "JS0016",
            level: "error",
            message: `宏 "${exportName}" 的 options 校验失败: ${error instanceof Error ? error.message : String(error)}`,
            file: "<config>",
            span: configSpan,
          });
          continue;
        }
      }

      const registered: RegisteredMacro = {
        definition,
        identity,
        ...(entry.options ? { options: entry.options } : {}),
        parsedOptions,
      };
      this.byId.set(id, registered);
      this.byExport.set(exportName, registered);
      this.state.seed(id, definition.state);
    }

    void config;
  }

  /** Run all `onConfig` hooks in registration order; failures report JS0900. */
  async applyConfigHooks(config: JSMacroConfig, env: unknown): Promise<JSMacroConfig> {
    let current = config;
    for (const { plugin, hooks } of this.hookList) {
      if (!hooks.onConfig) continue;
      const result = await invokeHook(
        this.diagnostics,
        plugin.name,
        "onConfig",
        () => hooks.onConfig!(current, env as CompileEnv),
        "<config>",
      );
      if (result.ok) current = result.value;
    }
    return current;
  }

  /** Run all `onProgramStart` hooks for `phase: "collect"` macros. */
  async runProgramStart(base: ProgramContext): Promise<void> {
    for (const { definition, identity } of this.all()) {
      if (definition.phase !== "collect" || !definition.onProgramStart) continue;
      const ctx: ProgramContext = {
        ...base,
        state: this.state.view(identity.id, "collect", definition.stateDependencies ?? []),
      };
      const value = definition.onProgramStart(ctx);
      if (isThenable(value)) await value;
    }
  }

  /** Run all `onProgramEnd` hooks for `phase: "emit"` macros. */
  async runProgramEnd(
    base: ProgramContext,
  ): Promise<Array<import("../types/index.js").MacroArtifact>> {
    const artifacts: import("../types/index.js").MacroArtifact[] = [];
    for (const { definition, identity } of this.all()) {
      if (definition.phase !== "emit" || !definition.onProgramEnd) continue;
      const ctx: ProgramContext = {
        ...base,
        state: this.state.view(identity.id, "emit", definition.stateDependencies ?? []),
      };
      const value = definition.onProgramEnd(ctx);
      const result = isThenable(value) ? await value : value;
      if (result && typeof result === "object" && Array.isArray(result.artifacts)) {
        artifacts.push(...result.artifacts);
      }
    }
    return artifacts;
  }

  /** Verify a package's declared compatibility range against this Core version. */
  checkCompat(compat: string | undefined, coreVersion: string): boolean {
    if (!compat) return true;
    return semver.satisfies(coreVersion, compat);
  }
}
