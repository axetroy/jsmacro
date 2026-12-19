import type {
  ASTNode,
  CompileEnv,
  DiagnosticAPI,
  ImportBinding,
  JSMacroConfig,
  SourceFile,
  SourceSpan,
} from "../types/index.js";
import { isNode } from "../ast/traverse.js";
import { invokeHook } from "./hooks.js";
import { ScopeIndex } from "./scope.js";
import type { MacroRegistry } from "./registry.js";

export interface ModuleResolution {
  bindings: Map<string, ImportBinding>;
  scopes: ScopeIndex;
  /** Import/require statements that source the virtual `jsmacro` module. */
  macroImportNodes: Set<ASTNode>;
  /** Unresolved export names reported during resolution. */
  unresolved: string[];
}

function configSpan(file: SourceFile): SourceSpan {
  return {
    sourceId: file.sourceId,
    start: 0,
    end: 0,
    line: 1,
    column: 0,
  };
}

/** Resolve imports and track binding usage for import elimination. */
export class ModuleResolver {
  constructor(
    private readonly config: Readonly<JSMacroConfig>,
    private readonly registry: MacroRegistry,
    private readonly diagnostics: DiagnosticAPI,
    private readonly env: CompileEnv,
  ) {}

  private macroSources(): Set<string> {
    return new Set(["jsmacro", ...(this.config.aliases ?? [])]);
  }

  /** Ask plugins to resolve a specifier; `undefined` means fall through. */
  async pluginResolve(
    specifier: string,
    importer: string,
  ): Promise<"macro" | "module" | "external" | undefined> {
    for (const { plugin, hooks } of this.registry.hookList) {
      if (!hooks.onResolve) continue;
      const outcome = await invokeHook(
        this.diagnostics,
        plugin.name,
        "onResolve",
        () => hooks.onResolve!(specifier, importer, this.env),
        importer,
      );
      if (outcome.ok && outcome.value) return outcome.value.kind;
    }
    return undefined;
  }

  async resolve(file: SourceFile): Promise<ModuleResolution> {
    const bindings = new Map<string, ImportBinding>();
    const macroImportNodes = new Set<ASTNode>();
    const unresolved: string[] = [];
    const sources = this.macroSources();
    const scopes = new ScopeIndex(file.ast);

    const report = (code: string, message: string, node: ASTNode, hint?: string) => {
      this.diagnostics.report({
        code,
        level: "error",
        message,
        file: file.path,
        span: (node.span as SourceSpan) ?? configSpan(file),
        ...(hint ? { hint } : {}),
      });
    };

    const bind = (
      localName: string,
      exportName: string,
      source: string,
      node: ASTNode,
      isNamespace = false,
    ) => {
      const entry = isNamespace ? undefined : this.registry.getByExport(exportName);
      if (!entry && !isNamespace) {
        unresolved.push(exportName);
        report(
          "JS0012",
          `无法解析从 "${source}" 导入的宏 "${exportName}"`,
          node,
          "jsmacro 只有编译期导出；请确认已在 jsmacro.config.js 中注册该宏",
        );
      }
      bindings.set(localName, {
        localName,
        exportName,
        source,
        ...(entry ? { macroId: entry.identity.id } : {}),
        runtimeUsage: 0,
        macroUsage: 0,
        span: (node.span as SourceSpan) ?? configSpan(file),
      });
    };

    const visit = async (node: ASTNode, parent?: ASTNode, key?: string): Promise<void> => {
      if (!isNode(node)) return;

      if (node.type === "ImportDeclaration") {
        const sourceNode = node.source as ASTNode | undefined;
        const specifier = typeof sourceNode?.value === "string" ? sourceNode.value : "";
        const pluginKind = await this.pluginResolve(specifier, file.path);
        if (sources.has(specifier) || pluginKind === "macro") {
          macroImportNodes.add(node);
          for (const spec of (node.specifiers ?? []) as ASTNode[]) {
            const local = spec.local as ASTNode | undefined;
            if (!local || local.type !== "Identifier") {
              report("JS0013", "不支持的 jsmacro 导入形式", spec);
              continue;
            }
            if (spec.type === "ImportSpecifier") {
              const imported = spec.imported as ASTNode | undefined;
              const exportName =
                imported?.type === "Identifier"
                  ? String(imported.name)
                  : typeof imported?.value === "string"
                    ? imported.value
                    : String(local.name);
              bind(String(local.name), exportName, specifier, spec);
            } else if (spec.type === "ImportDefaultSpecifier") {
              bind(String(local.name), "default", specifier, spec);
            } else if (spec.type === "ImportNamespaceSpecifier") {
              bind(String(local.name), "*", specifier, spec, true);
            } else {
              report("JS0013", "不支持的 jsmacro 导入形式", spec);
            }
          }
        }
      }

      if (
        (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        node.source
      ) {
        const specifier = String((node.source as ASTNode).value ?? "");
        const pluginKind = await this.pluginResolve(specifier, file.path);
        if (sources.has(specifier) || pluginKind === "macro") {
          report("JS0013", `不支持从 "${specifier}" 再导出宏`, node);
        }
      }

      if (node.type === "ImportExpression") {
        const specifier = String((node.source as ASTNode)?.value ?? "");
        const pluginKind = await this.pluginResolve(specifier, file.path);
        if (sources.has(specifier) || pluginKind === "macro") {
          report("JS0013", '不支持动态 import("jsmacro")', node);
        }
      }

      if (
        node.type === "CallExpression" &&
        (node.callee as ASTNode)?.type === "Identifier" &&
        String((node.callee as ASTNode).name) === "require"
      ) {
        const specifier = String((node.arguments as ASTNode[])[0]?.value ?? "");
        const pluginKind = await this.pluginResolve(specifier, file.path);
        if (sources.has(specifier) || pluginKind === "macro") {
          macroImportNodes.add(node);
          const declarator =
            parent?.type === "VariableDeclarator" && key === "init" ? parent : undefined;
          const id = declarator?.id as ASTNode | undefined;
          if (!id || id.type !== "ObjectPattern") {
            report("JS0013", 'require("jsmacro") 必须是静态对象解构', node);
          } else {
            for (const property of (id.properties ?? []) as ASTNode[]) {
              if (
                property.type !== "Property" ||
                property.computed ||
                (property.key as ASTNode)?.type !== "Identifier" ||
                (property.value as ASTNode)?.type !== "Identifier"
              ) {
                report("JS0013", 'require("jsmacro") 的解构必须是简单标识符', property);
                continue;
              }
              const name = String((property.key as ASTNode).name);
              bind(String((property.value as ASTNode).name), name, specifier, property);
            }
          }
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
          for (const item of value) if (isNode(item)) await visit(item, node, childKey);
        } else if (isNode(value)) {
          await visit(value, node, childKey);
        }
      }
    };

    await visit(file.ast);
    return { bindings, scopes, macroImportNodes, unresolved };
  }
}
