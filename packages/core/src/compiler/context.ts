import type {
  ASTNode,
  CompileEnv,
  DiagnosticAPI,
  MacroCall,
  MacroContext,
  MacroIdentity,
  MacroInput,
  MacroOutputObject,
  NodeContext,
} from "../types/index.js";
import { createASTFactory, UniqueIdGenerator, createSyntheticNode } from "../ast/factory.js";
import { createQuote } from "../ast/quote.js";
import { evaluateExpression } from "../ast/evaluate.js";
import { Optimizer } from "./optimizer.js";
import type { SharedStateStore } from "./state.js";

export interface ContextDeps {
  diagnostics: DiagnosticAPI;
  state: SharedStateStore;
  meta: CompileEnv["meta"];
  source: CompileEnv["source"];
  registry: CompileEnv["registry"];
  unique: UniqueIdGenerator;
  invoke: (
    macroId: string,
    input: MacroInput,
    options?: { allowArtifacts?: boolean },
  ) => Promise<MacroOutputObject>;
}

/** Build the `ctx` object passed to a macro's `expand`. */
export function makeContext(env: CompileEnv, call: MacroCall, deps: ContextDeps): MacroContext {
  const macroId = call.macroId;
  const factory = createASTFactory({
    macroId,
    span: call.span,
    unique: deps.unique,
  });
  const optimizer = new Optimizer(env.evaluators ?? []);

  const context: MacroContext = {
    ast: factory,
    quote: createQuote({
      parser: env.parser!,
      macroId,
      span: call.span,
      sourceId: call.span.sourceId,
      diagnostics: deps.diagnostics,
      plugins: env.config.parser?.plugins ?? [],
    }),
    diagnostics: deps.diagnostics,
    source: deps.source,
    config: env.config,
    invoke: deps.invoke,
    resolveMacro(name: string): MacroIdentity | undefined {
      const entry = deps.registry.getByExport(name);
      return entry?.identity;
    },
    state: deps.state.view(
      macroId,
      "transform",
      call.macro.stateDependencies ?? [],
      deps.diagnostics,
    ),
    meta: deps.meta,
    node(type: string, props: Record<string, unknown>): ASTNode {
      return createSyntheticNode(
        type,
        props,
        macroId,
        call.span,
        (props.context as NodeContext) ?? "expression",
      );
    },
    evaluate(expr) {
      return evaluateExpression(expr, env.evaluators ?? [], context);
    },
    optimize(node) {
      return optimizer.optimize(node);
    },
    uniqueIdentifier(hint) {
      return factory.uniqueIdentifier(hint);
    },
  };

  return context;
}
