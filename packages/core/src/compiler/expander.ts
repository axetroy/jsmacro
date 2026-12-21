import type {
  ASTNode,
  CallMacroInput,
  CompileEnv,
  DeclarationMacroInput,
  DiagnosticAPI,
  ImportBinding,
  MacroArtifact,
  MacroCall,
  MacroCallCandidate,
  MacroInput,
  MacroInputOf,
  MacroKind,
  MacroOutput,
  MacroOutputObject,
  MacroTraceEntry,
  ScopeRef,
  SourceFile,
  SourceSpan,
  TaggedMacroInput,
} from "../types/index.js";
import { collectNodes, isNode, replaceNodeInTree } from "../ast/traverse.js";
import { UniqueIdGenerator, createSyntheticNode } from "../ast/factory.js";
import { isThenable } from "../utils/thenable.js";
import { hashValue } from "../utils/hash.js";
import { MacroExecutionError, callMacroLifecycle } from "@jsmacro/runtime";
import { MacroFatalError } from "../diagnostics/collector.js";
import type { MacroRegistry, RegisteredMacro } from "./registry.js";
import type { ModuleResolution } from "./resolver.js";
import type { SharedStateStore } from "./state.js";
import { makeContext } from "./context.js";
import { MetadataStore } from "./state.js";
import { invokeHook } from "./hooks.js";
import { normalizeOutput, Validator, type NormalizedOutput } from "./validation.js";

export interface ExpansionResult {
  artifacts: MacroArtifact[];
  noCache: boolean;
  executed: number;
  /** Per-macro execution trace entries in execution order. */
  trace: MacroTraceEntry[];
}

interface DiscoveryOptions {
  nonStatic: boolean;
  skipNode?: ASTNode;
}

function hasMacroImport(node: ASTNode): boolean {
  return collectNodes(node, (child) => child.type === "ImportDeclaration").length > 0;
}

/** Discover and expand every macro call in one file. */
export class Expander {
  private readonly expanded = new WeakSet<ASTNode>();
  private readonly failed = new WeakSet<ASTNode>();
  private readonly unique: UniqueIdGenerator;
  private readonly validator: Validator;
  private artifacts: MacroArtifact[] = [];
  private noCache = false;
  private executed = 0;
  private counter = 0;
  private currentFile: SourceFile;
  private readonly traceEntries: MacroTraceEntry[] = [];
  private plannedCalls: MacroCall[] | undefined;

  constructor(
    private readonly env: CompileEnv,
    private readonly registry: MacroRegistry,
    private readonly resolution: ModuleResolution,
    file: SourceFile,
    private readonly diagnostics: DiagnosticAPI,
    private readonly state: SharedStateStore,
    unique?: UniqueIdGenerator,
  ) {
    this.currentFile = file;
    this.validator = new Validator(env, resolution.bindings.keys());
    this.unique = unique ?? new UniqueIdGenerator();
  }

  /**
   * Discover the initial static calls without expanding them. Used to compute
   * the file cache key before a cache lookup (caching.md §2.1).
   */
  async plan(): Promise<MacroCall[]> {
    if (!this.plannedCalls) {
      this.plannedCalls = await this.discover(this.currentFile.ast, { nonStatic: false });
    }
    return this.plannedCalls;
  }

  /** True when the node is a macro call whose expansion failed. */
  isFailed(node: ASTNode): boolean {
    return this.failed.has(node);
  }

  async run(): Promise<ExpansionResult> {
    const queue = this.plannedCalls ?? (await this.plan());
    while (queue.length > 0) {
      const call = queue.shift()!;
      await this.execute(call, queue, true);
    }
    return {
      artifacts: this.artifacts,
      noCache: this.noCache,
      executed: this.executed,
      trace: this.traceEntries,
    };
  }

  /** Evaluate a static call's `cacheKey()` hook for `macroExtra` (caching.md §2). */
  async computeCacheKey(call: MacroCall): Promise<string | undefined> {
    const definition = call.macro;
    if (typeof definition.cacheKey !== "function") return undefined;
    // Cache-key computation must not mutate the shared metadata table or the
    // shared unique-identifier counter (compiler.ts processFile concurrency).
    const cacheKeyMeta = new MetadataStore();
    for (const key of this.env.meta.keys()) {
      cacheKeyMeta.set(key, this.env.meta.get(key));
    }
    const ctx = makeContext(this.env, call, {
      diagnostics: this.diagnostics,
      state: this.state,
      meta: cacheKeyMeta,
      source: this.env.source,
      registry: this.registry,
      unique: this.unique.clone(),
      invoke: (macroId, input, options) =>
        this.invoke({ ...call, chain: [...call.chain] }, macroId, input, options),
    });
    const value = definition.cacheKey(ctx, call.input as MacroInputOf<MacroKind>);
    const resolved = isThenable(value) ? await value : value;
    return String(resolved);
  }

  /** `ctx.invoke()` implementation: execute a macro without touching the file cache. */
  async invoke(
    caller: MacroCall,
    macroId: string,
    input: MacroInput,
    options?: { allowArtifacts?: boolean },
  ): Promise<MacroOutputObject> {
    const entry = this.registry.resolveInvoke(macroId, caller.identity);
    if (!entry) {
      return this.diagnostics.error("JS0900", `ctx.invoke() 找不到宏 "${macroId}"`, {
        span: input.span,
        expansionChain: [...caller.chain, caller.macroId],
      });
    }
    if (
      caller.identity &&
      !this.registry.isDependencyDeclared(caller.identity, entry.identity.package)
    ) {
      return this.diagnostics.error(
        "JS0900",
        `宏 "${caller.macroId}" 调用了未声明依赖的宏包 "${entry.identity.package}"（${entry.identity.id}）`,
        {
          span: input.span,
          expansionChain: [...caller.chain, caller.macroId],
          hint: "在被调用方宏包的 jsmacro.dependencies.macros 中声明该依赖",
        },
      );
    }
    if (input.kind !== entry.definition.kind) {
      return this.diagnostics.error(
        "JS0900",
        `ctx.invoke() 的 input.kind "${input.kind}" 与目标宏 "${macroId}" 的 kind "${entry.definition.kind}" 不匹配`,
        { span: input.span },
      );
    }
    if (caller.chain.includes(macroId)) {
      return this.diagnostics.error(
        "JS0100",
        `检测到循环宏展开: ${[...caller.chain, macroId].join(" → ")}`,
        {
          span: input.span,
          expansionChain: [...caller.chain, macroId],
        },
      );
    }

    const syntheticNode =
      isNode(input.node) && input.node.type !== "Program"
        ? input.node
        : createSyntheticNode("Identifier", { name: "__invoke__" }, macroId, input.span);
    const call: MacroCall = {
      callId: `invoke:${input.span.start}:${this.counter++}`,
      macroId,
      macro: entry.definition,
      identity: entry.identity,
      node: syntheticNode,
      input,
      span: input.span,
      scope: input.scope ?? caller.scope,
      chain: [...caller.chain],
      nonStatic: true,
    };

    const output = await this.execute(call, [], false);
    if (output && output.artifacts.length > 0 && options?.allowArtifacts !== true) {
      return this.diagnostics.error(
        "JS0900",
        "ctx.invoke() 默认禁止被调宏产生产物，请设置 allowArtifacts: true",
        {
          span: input.span,
          expansionChain: [...caller.chain, macroId],
        },
      );
    }
    return {
      ast: output.ast[0],
      artifacts: options?.allowArtifacts ? output.artifacts : undefined,
    };
  }

  /** Discover macro calls reachable from a macro's input (inner calls). */
  private async discoverIn(input: MacroInput): Promise<MacroCall[]> {
    const out: MacroCall[] = [];
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (key === "node" || key === "macro" || key === "span" || key === "scope") continue;
      if (isNode(value))
        out.push(
          ...(await this.discover(value, {
            nonStatic: false,
            skipNode: (input as MacroInput).node,
          })),
        );
      else if (Array.isArray(value)) {
        for (const item of value) {
          if (isNode(item))
            out.push(
              ...(await this.discover(item, {
                nonStatic: false,
                skipNode: (input as MacroInput).node,
              })),
            );
        }
      }
    }
    return out;
  }

  /** Find macro calls in a tree, in source order. */
  private async discover(root: ASTNode, options: DiscoveryOptions): Promise<MacroCall[]> {
    const found: MacroCall[] = [];

    const resolveBinding = (
      node: ASTNode,
    ): { binding: ImportBinding; exportName?: string } | undefined => {
      if (node.type === "Identifier") {
        const binding = this.resolution.bindings.get(String(node.name));
        if (!binding) return undefined;
        const frame = this.resolution.scopes.scopeOfNode(node);
        if (this.resolution.scopes.isShadowed(String(node.name), frame)) return undefined;
        return { binding };
      }
      if (
        node.type === "MemberExpression" &&
        node.computed === false &&
        (node.object as ASTNode)?.type === "Identifier"
      ) {
        const binding = this.resolution.bindings.get(String((node.object as ASTNode).name));
        if (!binding || binding.exportName !== "*") return undefined;
        const frame = this.resolution.scopes.scopeOfNode(node.object as ASTNode);
        if (this.resolution.scopes.isShadowed(String((node.object as ASTNode).name), frame))
          return undefined;
        return { binding, exportName: String((node.property as ASTNode)?.name) };
      }
      return undefined;
    };

    const entryFor = (node: ASTNode): RegisteredMacro | undefined => {
      const resolved = resolveBinding(node);
      if (!resolved) return undefined;
      return resolved.exportName
        ? this.registry.getByExport(resolved.exportName)
        : resolved.binding.macroId
          ? this.registry.getById(resolved.binding.macroId)
          : undefined;
    };

    const makeCall = (
      node: ASTNode,
      entry: RegisteredMacro,
      input: MacroInput,
      scope: ScopeRef,
      span: SourceSpan,
    ): MacroCall => {
      this.counter += 1;
      return {
        callId: `${this.currentFile.sourceId}:${span.start}:${this.counter}`,
        macroId: entry.identity.id,
        macro: entry.definition,
        identity: entry.identity,
        node,
        input,
        span,
        scope,
        chain: [],
        nonStatic: options.nonStatic,
      };
    };

    const visit = async (
      node: ASTNode,
      parent?: ASTNode,
      grandparent?: ASTNode,
      key?: string,
    ): Promise<void> => {
      if (!isNode(node)) return;
      if (options.skipNode && node === options.skipNode) return;

      if (node.type === "CallExpression") {
        const entry = entryFor(node.callee as ASTNode);
        if (entry) {
          const binding = resolveBinding(node.callee as ASTNode)!;
          binding.binding.macroUsage += 1;
          const span = node.span as SourceSpan;
          const scope = this.resolution.scopes.toRef(this.resolution.scopes.scopeOfNode(node));
          const base = { node, span, macro: entry.identity, scope };

          if (entry.definition.kind === "declaration") {
            const declarator =
              parent?.type === "VariableDeclarator" && key === "init" ? parent : undefined;
            const declaration =
              declarator && grandparent?.type === "VariableDeclaration" ? grandparent : undefined;
            if (!declaration || (declaration.declarations as ASTNode[]).length !== 1) {
              this.diagnostics.report({
                code: "JS0301",
                level: "error",
                message: "declaration 宏必须位于单声明变量语句的初始化位置",
                file: this.currentFile.path,
                span,
              });
            } else {
              const input: DeclarationMacroInput = {
                ...base,
                kind: "declaration",
                declaration,
                name: declarator!.id as ASTNode,
                initializer: node as ASTNode,
              };
              found.push(makeCall(declaration, entry, input, scope, span));
            }
          } else if (entry.definition.kind === "call") {
            const input: CallMacroInput = {
              ...base,
              kind: "call",
              callee: node.callee as ASTNode,
              arguments: (node.arguments ?? []) as ASTNode[],
            };
            found.push(makeCall(node, entry, input, scope, span));
          } else if (entry.definition.kind !== "tagged") {
            const handler = this.registry.kinds.get(entry.definition.kind);
            if (!handler) {
              this.diagnostics.report({
                code: "JS0014",
                level: "error",
                message: `宏 "${entry.identity.name}" 使用了未注册的 kind "${entry.definition.kind}"`,
                file: this.currentFile.path,
                span,
              });
            } else {
              const candidate = handler.discover(node, this.env);
              if (candidate) found.push(this.fromCandidate(candidate, entry));
            }
          }
        }
      }

      if (node.type === "TaggedTemplateExpression") {
        const entry = entryFor(node.tag as ASTNode);
        if (entry?.definition.kind === "tagged") {
          const resolved = resolveBinding(node.tag as ASTNode)!;
          resolved.binding.macroUsage += 1;
          const span = node.span as SourceSpan;
          const scope = this.resolution.scopes.toRef(this.resolution.scopes.scopeOfNode(node));
          const quasi = node.quasi as ASTNode;
          const input: TaggedMacroInput = {
            node,
            span,
            macro: entry.identity,
            scope,
            kind: "tagged",
            tag: node.tag as ASTNode,
            quasis: ((quasi?.quasis ?? []) as ASTNode[]).map((element) => ({
              raw: String((element.value as { raw?: string })?.raw ?? ""),
              cooked: String((element.value as { cooked?: string })?.cooked ?? ""),
              span: element.span as SourceSpan,
            })),
            expressions: (quasi?.expressions ?? []) as ASTNode[],
          };
          found.push(makeCall(node, entry, input, scope, span));
        }
      }

      // Plugin discovery hooks may add or suppress calls.
      for (const { plugin, hooks } of this.registry.hookList) {
        if (!hooks.onDiscover) continue;
        const outcome = await invokeHook(
          this.diagnostics,
          plugin.name,
          "onDiscover",
          () => hooks.onDiscover!(node, this.env),
          this.currentFile.path,
        );
        if (!outcome.ok) continue;
        for (const candidate of outcome.value ?? []) {
          const entry = this.registry.getById(candidate.macroId);
          if (entry) found.push(this.fromCandidate(candidate, entry));
        }
      }

      for (const [childKey, value] of Object.entries(node)) {
        if (
          childKey === "loc" ||
          childKey === "span" ||
          childKey === "origin" ||
          childKey === "metadata" ||
          childKey === "comments"
        )
          continue;
        if (Array.isArray(value)) {
          for (const item of value) if (isNode(item)) await visit(item, node, parent, childKey);
        } else if (isNode(value)) {
          await visit(value, node, parent, childKey);
        }
      }
    };

    await visit(root);
    // De-duplicate by node identity, preserving source order.
    const seen = new Set<ASTNode>();
    return found.filter((call) => {
      if (seen.has(call.node)) return false;
      seen.add(call.node);
      return true;
    });
  }

  private fromCandidate(candidate: MacroCallCandidate, entry: RegisteredMacro): MacroCall {
    this.counter += 1;
    return {
      callId: `${this.currentFile.sourceId}:candidate:${this.counter}`,
      macroId: candidate.macroId,
      macro: entry.definition,
      identity: entry.identity,
      node: candidate.node,
      input: candidate.input,
      span: candidate.span,
      scope: candidate.scope,
      chain: [],
      nonStatic: false,
    };
  }

  /** Execute one call, optionally writing its output back into the AST. */
  private async execute(
    call: MacroCall,
    queue: MacroCall[],
    write: boolean,
  ): Promise<NormalizedOutput> {
    if (this.expanded.has(call.node) || this.failed.has(call.node))
      return { ast: [], artifacts: [] };
    if (call.chain.includes(call.macroId)) {
      this.report("JS0100", `检测到循环宏展开: ${[...call.chain, call.macroId].join(" → ")}`, call);
      this.failed.add(call.node);
      return { ast: [], artifacts: [] };
    }
    const chain = [...call.chain, call.macroId];
    const debugCall: MacroCall = { ...call, chain };
    const depth = chain.length;
    const debug = this.env.debug;
    let duration = 0;
    try {
      if (debug) await debug.beforeExpand(debugCall, depth);

      const innerCalls = await this.discoverIn(call.input);
      let innerFailed = false;
      for (const inner of innerCalls) {
        // An inner call also present in the main queue is expanded here and skipped later.
        const queuedIndex = queue.findIndex((queued) => queued.node === inner.node);
        if (queuedIndex !== -1) queue.splice(queuedIndex, 1);
        const result = await this.execute({ ...inner, chain }, queue, true);
        if (result.ast.length === 0 && this.failed.has(inner.node)) innerFailed = true;
      }
      if (innerFailed) {
        this.failed.add(call.node);
        debug?.emitMacroError(debugCall, depth, new Error("内层宏展开失败"));
        return { ast: [], artifacts: [] };
      }

      if (call.nonStatic && this.isCacheSensitive(call.macro)) this.noCache = true;

      const ctx = makeContext(this.env, debugCall, {
        diagnostics: this.diagnostics,
        state: this.state,
        meta: this.env.meta,
        source: this.env.source,
        registry: this.registry,
        unique: this.unique,
        invoke: (macroId, input, options) =>
          this.invoke({ ...call, chain }, macroId, input, options),
      });

      const runStartedAt = Date.now();
      let outputValue: unknown;
      try {
        const raw = this.env.runtime.run(call.macro, ctx, call.input);
        outputValue = isThenable(raw) ? await raw : raw;
      } catch (error) {
        if (!call.macro.fallback) throw error;
        const raw = callMacroLifecycle(call.macro.fallback, [ctx, call.input], call.macroId);
        outputValue = isThenable(raw) ? await raw : raw;
      }
      duration = Date.now() - runStartedAt;
      let normalized = normalizeOutput(outputValue as MacroOutput);

      for (const { plugin, hooks } of this.registry.hookList) {
        if (!hooks.onExpand) continue;
        const outcome = await invokeHook(
          this.diagnostics,
          plugin.name,
          "onExpand",
          () =>
            hooks.onExpand!(
              debugCall,
              { ast: normalized.ast[0], artifacts: normalized.artifacts },
              this.env,
            ),
          this.currentFile.path,
        );
        if (!outcome.ok) continue;
        const replaced = outcome.value;
        if (replaced && typeof replaced === "object") {
          try {
            normalized = normalizeOutput(
              replaced.ast === undefined ? normalized.ast : replaced.ast,
            );
          } catch {
            // Invalid replacement falls back to the macro's own output.
          }
          normalized.artifacts = replaced.artifacts ?? normalized.artifacts;
        }
      }

      for (const { plugin, hooks } of this.registry.hookList) {
        if (!hooks.onValidate) continue;
        await invokeHook(
          this.diagnostics,
          plugin.name,
          "onValidate",
          () =>
            hooks.onValidate!(
              debugCall,
              { ast: normalized.ast[0], artifacts: normalized.artifacts },
              this.env,
            ),
          this.currentFile.path,
        );
      }

      if (debug) await debug.afterExpand(debugCall, depth, normalized.ast, normalized.artifacts);

      // Register `jsmacro` imports generated by the macro before validation so
      // their bindings are visible to hygiene checks and later discovery.
      if (normalized.ast.some((root) => hasMacroImport(root))) {
        this.registerGeneratedImports(normalized.ast);
      }

      if (!this.validator.validate(normalized, debugCall, this.diagnostics)) {
        this.failed.add(call.node);
        debug?.emitMacroError(debugCall, depth, new Error("宏输出未通过 AST 校验"));
        return { ast: [], artifacts: [] };
      }

      if (write) {
        const replaced = replaceNodeInTree(this.currentFile.ast, call.node, normalized.ast);
        if (!replaced) {
          this.report("JS0302", "无法将宏输出写回 AST（目标节点已不存在）", call);
          this.failed.add(call.node);
          debug?.emitMacroError(debugCall, depth, new Error("无法将宏输出写回 AST"));
          return { ast: [], artifacts: [] };
        }
        for (const root of normalized.ast) {
          for (const next of await this.discover(root, { nonStatic: true })) {
            queue.push({ ...next, chain });
          }
        }
      }

      this.expanded.add(call.node);
      this.artifacts.push(...normalized.artifacts);
      this.executed += 1;
      this.traceEntries.push({
        file: this.currentFile.path,
        macroId: call.macroId,
        callId: call.callId,
        line: call.span.line,
        column: call.span.column,
        durationMs: duration,
        outputHash: hashValue(normalized.ast),
        nonStatic: call.nonStatic,
        chain: [...chain],
        cacheHit: false,
      });
      debug?.emitMacroEnd(debugCall, depth, normalized.ast, duration);
      return normalized;
    } catch (error) {
      // Runtime wraps thrown errors in MacroExecutionError; unwrap so fatal
      // diagnostics from ctx.diagnostics.error() are not reported as JS0102.
      const cause = error instanceof MacroExecutionError ? error.cause : error;
      const fatal =
        error instanceof MacroFatalError
          ? error
          : cause instanceof MacroFatalError
            ? cause
            : undefined;
      if (fatal) {
        this.failed.add(call.node);
        debug?.emitMacroError(debugCall, depth, fatal.diagnostic?.message ?? fatal.message);
        return { ast: [], artifacts: [] };
      }
      this.report(
        "JS0102",
        `宏 "${call.macroId}" 执行失败: ${cause instanceof Error ? cause.message : String(cause)}`,
        call,
      );
      this.failed.add(call.node);
      debug?.emitMacroError(debugCall, depth, cause);
      return { ast: [], artifacts: [] };
    } finally {
      debug?.leaveCall(debugCall);
    }
  }

  /** Register `jsmacro` imports generated by macro output (macro-import.md §5.1). */
  private registerGeneratedImports(nodes: ASTNode[]): void {
    const sources = new Set(["jsmacro", ...(this.env.config.aliases ?? [])]);
    const report = (code: string, message: string, node: ASTNode): void => {
      this.diagnostics.report({
        code,
        level: "error",
        message,
        file: this.currentFile.path,
        span: (node.span as SourceSpan) ?? {
          sourceId: this.currentFile.sourceId,
          start: 0,
          end: 0,
          line: 1,
          column: 0,
        },
      });
    };
    for (const root of nodes) {
      for (const node of collectNodes(root, () => true)) {
        if (node.type !== "ImportDeclaration") continue;
        if (this.resolution.macroImportNodes.has(node)) continue;
        const sourceNode = node.source as ASTNode | undefined;
        const source = typeof sourceNode?.value === "string" ? sourceNode.value : "";
        if (!sources.has(source)) continue;
        this.resolution.macroImportNodes.add(node);
        for (const specifier of (node.specifiers ?? []) as ASTNode[]) {
          const local = specifier.local as ASTNode | undefined;
          if (!local || local.type !== "Identifier") {
            report("JS0013", "不支持的 jsmacro 导入形式", specifier);
            continue;
          }
          let exportName: string;
          if (specifier.type === "ImportSpecifier") {
            const imported = specifier.imported as ASTNode | undefined;
            exportName =
              imported?.type === "Identifier"
                ? String(imported.name)
                : typeof imported?.value === "string"
                  ? imported.value
                  : String(local.name);
          } else if (specifier.type === "ImportDefaultSpecifier") {
            exportName = "default";
          } else if (specifier.type === "ImportNamespaceSpecifier") {
            exportName = "*";
          } else {
            report("JS0013", "不支持的 jsmacro 导入形式", specifier);
            continue;
          }
          const localName = String(local.name);
          this.validator.addBindings([localName]);
          if (exportName === "*") {
            this.resolution.bindings.set(localName, {
              localName,
              exportName,
              source,
              runtimeUsage: 0,
              macroUsage: 0,
              span: (local.span as SourceSpan) ?? (node.span as SourceSpan),
            });
            continue;
          }
          const entry = this.registry.getByExport(exportName);
          if (!entry) {
            report("JS0012", `无法解析从 "${source}" 导入的宏 "${exportName}"`, specifier);
            continue;
          }
          this.resolution.bindings.set(localName, {
            localName,
            exportName,
            source,
            macroId: entry.identity.id,
            runtimeUsage: 0,
            macroUsage: 0,
            span: (local.span as SourceSpan) ?? (node.span as SourceSpan),
          });
        }
      }
    }
  }

  private isCacheSensitive(macro: MacroCall["macro"]): boolean {
    return (
      macro.cache === false ||
      macro.dependencies !== undefined ||
      macro.stateDependencies !== undefined ||
      typeof macro.cacheKey === "function"
    );
  }

  private report(code: string, message: string, call: MacroCall): void {
    this.diagnostics.report({
      code,
      level: "error",
      message,
      file: this.currentFile.path,
      span: call.span,
      expansionChain: [...call.chain, call.macroId],
    });
  }
}
