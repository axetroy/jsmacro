import { existsSync, readFileSync, statSync } from "node:fs";
import * as espree from "espree";
import { dirname, resolve } from "node:path";
import type { ASTNode, DiagnosticAPI, SourceFile } from "../types/index.js";
import { isNode } from "../ast/traverse.js";
import { hashValue, sha256 } from "../utils/hash.js";
import type { MacroRegistry, RegisteredMacro } from "./registry.js";
import { parseStateDependency } from "./state.js";

/** Node kinds in the build dependency graph (dependency-graph.md §1). */
export type DepNodeKind = "file" | "macro" | "state";

/** One node in the build dependency graph. */
export interface DepNode {
  id: string;
  kind: DepNodeKind;
  file?: string;
  macroId?: string;
  stateKey?: string;
}

/** Dependency edge types (dependency-graph.md §1). */
export type DepEdgeType = "uses" | "depends" | "reads" | "imports";

/** Edge direction is frozen: `from` depends on `to`. */
export interface DepEdge {
  from: string;
  to: string;
  type: DepEdgeType;
}

/** Directed build dependency graph. */
export interface DependencyGraph {
  nodes: Map<string, DepNode>;
  edges: Set<DepEdge>;
  /** State node id → owning macro id (used for JS0110 cycle detection). */
  stateOwners: Map<string, string>;
}

/** A change event that invalidates dependents through the graph. */
export interface ChangeEvent {
  /** Kind of change (informational). */
  type: "file" | "macro" | "state" | "config" | "package";
  /** Target graph node id, e.g. `file:src/a.js`, `macro:pkg/name`, `state:id:key`. */
  targetNodeId: string;
  /** Optional source path for file changes. */
  path?: string;
}

/** Program-like input accepted by `buildDependencyGraph`. */
export interface ProgramLike {
  sourceFiles: readonly SourceFile[];
}

const CONFIG_SPAN = { sourceId: "<config>", start: 0, end: 0, line: 1, column: 0 };

function getOrCreateNode(
  nodes: Map<string, DepNode>,
  id: string,
  init: Omit<DepNode, "id">,
): DepNode {
  let node = nodes.get(id);
  if (!node) {
    node = { id, ...init };
    nodes.set(id, node);
  }
  return node;
}

interface FileBinding {
  localName: string;
  exportName: string;
  namespace: boolean;
}

function collectMacroBindings(file: SourceFile): FileBinding[] {
  const out: FileBinding[] = [];
  const visit = (node: ASTNode): void => {
    if (!isNode(node)) return;
    if (node.type === "ImportDeclaration") {
      const source = node.source as ASTNode | undefined;
      if (source?.value === "jsmacro") {
        for (const spec of (node.specifiers ?? []) as ASTNode[]) {
          const local = spec.local as ASTNode | undefined;
          if (!local || local.type !== "Identifier") continue;
          const localName = String(local.name);
          if (spec.type === "ImportSpecifier") {
            const imported = spec.imported as ASTNode | undefined;
            const exportName =
              imported?.type === "Identifier"
                ? String(imported.name)
                : typeof imported?.value === "string"
                  ? imported.value
                  : localName;
            out.push({ localName, exportName, namespace: false });
          } else if (spec.type === "ImportDefaultSpecifier") {
            out.push({ localName, exportName: "default", namespace: false });
          } else if (spec.type === "ImportNamespaceSpecifier") {
            out.push({ localName, exportName: "*", namespace: true });
          }
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key === "span" || key === "origin" || key === "metadata") continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item);
      } else if (isNode(value)) {
        visit(value);
      }
    }
  };
  visit(file.ast);
  return out;
}

function resolveCallee(
  callee: ASTNode,
  bindings: Map<string, FileBinding>,
  registry: MacroRegistry,
): RegisteredMacro | undefined {
  if (callee.type === "Identifier") {
    const binding = bindings.get(String(callee.name));
    if (!binding || binding.namespace) return undefined;
    return registry.getByExport(binding.exportName);
  }
  if (
    callee.type === "MemberExpression" &&
    callee.computed === false &&
    (callee.object as ASTNode)?.type === "Identifier"
  ) {
    const binding = bindings.get(String((callee.object as ASTNode).name));
    if (!binding || !binding.namespace) return undefined;
    const property = (callee.property as ASTNode)?.name;
    if (typeof property !== "string") return undefined;
    return registry.getByExport(property);
  }
  return undefined;
}

/**
 * Build the build dependency graph after configuration resolution and before
 * the first compilation (dependency-graph.md §2).
 */
export function buildDependencyGraph(
  program: ProgramLike | readonly SourceFile[],
  registry: MacroRegistry,
): DependencyGraph {
  const sourceFiles: readonly SourceFile[] = Array.isArray(program)
    ? (program as readonly SourceFile[])
    : (program as ProgramLike).sourceFiles;
  const nodes = new Map<string, DepNode>();
  const edges = new Set<DepEdge>();
  const stateOwners = new Map<string, string>();

  const macroIds = new Set<string>();
  for (const entry of registry.all()) macroIds.add(entry.identity.id);

  const ownerOfState = (fullKey: string): string | undefined => {
    for (const macroId of macroIds) {
      if (fullKey.startsWith(`${macroId}:`)) return macroId;
    }
    return undefined;
  };

  // 1. Source file → macro (`uses`) edges.
  for (const file of sourceFiles) {
    const fileNode = getOrCreateNode(nodes, `file:${file.path}`, {
      kind: "file",
      file: file.path,
    });
    const bindings = new Map<string, FileBinding>();
    for (const binding of collectMacroBindings(file)) bindings.set(binding.localName, binding);
    if (bindings.size === 0) continue;

    const visit = (node: ASTNode): void => {
      if (!isNode(node)) return;
      let callee: ASTNode | undefined;
      if (node.type === "CallExpression") callee = node.callee as ASTNode;
      else if (node.type === "TaggedTemplateExpression") callee = node.tag as ASTNode;
      if (callee) {
        const entry = resolveCallee(callee, bindings, registry);
        if (entry) {
          const macroNode = getOrCreateNode(nodes, `macro:${entry.identity.id}`, {
            kind: "macro",
            macroId: entry.identity.id,
          });
          edges.add({ from: fileNode.id, to: macroNode.id, type: "uses" });
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "loc" || key === "span" || key === "origin" || key === "metadata") continue;
        if (Array.isArray(value)) {
          for (const item of value) if (isNode(item)) visit(item);
        } else if (isNode(value)) {
          visit(value);
        }
      }
    };
    visit(file.ast);
  }

  // 2. Macro definitions → reads / imports / depends edges.
  for (const entry of registry.all()) {
    const macroId = entry.identity.id;
    const node = getOrCreateNode(nodes, `macro:${macroId}`, {
      kind: "macro",
      macroId,
    });
    const definition = entry.definition;

    for (const depFile of definition.dependencies?.files ?? []) {
      const depNode = getOrCreateNode(nodes, `file:${depFile}`, {
        kind: "file",
        file: depFile,
      });
      edges.add({ from: node.id, to: depNode.id, type: "reads" });
    }

    for (const importFile of definition.moduleImports ?? []) {
      const depNode = getOrCreateNode(nodes, `file:${importFile}`, {
        kind: "file",
        file: importFile,
      });
      edges.add({ from: node.id, to: depNode.id, type: "imports" });
    }

    for (const declaration of definition.stateDependencies ?? []) {
      const parsed = parseStateDependency(declaration);
      const fullKey = `${parsed.owner ?? macroId}:${parsed.key}`;
      const stateNode = getOrCreateNode(nodes, `state:${fullKey}`, {
        kind: "state",
        stateKey: fullKey,
      });
      edges.add({ from: node.id, to: stateNode.id, type: "depends" });
      const owner = ownerOfState(fullKey);
      if (owner) stateOwners.set(stateNode.id, owner);
    }
  }

  return { nodes, edges, stateOwners };
}

/**
 * Invalidation propagation (dependency-graph.md §3): walk edges backwards from
 * the changed node and collect every dependent node.
 */
export function invalidate(change: ChangeEvent, graph: DependencyGraph): Set<string> {
  const invalidated = new Set<string>();
  const reverse = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const dependents = reverse.get(edge.to);
    if (dependents) dependents.push(edge.from);
    else reverse.set(edge.to, [edge.from]);
  }
  const queue = [change.targetNodeId];
  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    if (invalidated.has(nodeId)) continue;
    invalidated.add(nodeId);
    for (const dependent of reverse.get(nodeId) ?? []) {
      if (!invalidated.has(dependent)) queue.push(dependent);
    }
  }
  return invalidated;
}

/** Convenience: invalidate by source path / macro id / raw state key. */
export function invalidateByPath(path: string, graph: DependencyGraph): Set<string> {
  return invalidate({ type: "file", targetNodeId: `file:${path}`, path }, graph);
}

/**
 * Find macro-level cycles caused by shared-state dependencies. Returns each
 * cycle as a list of macro ids (first id repeated at the end is omitted).
 */
export function findStateDependencyCycles(graph: DependencyGraph): string[][] {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (edge.type !== "depends") continue;
    const fromNode = graph.nodes.get(edge.from);
    const toNode = graph.nodes.get(edge.to);
    if (!fromNode || fromNode.kind !== "macro" || !fromNode.macroId) continue;
    const owner = graph.stateOwners.get(edge.to);
    if (!owner || !toNode || toNode.kind !== "state") continue;
    if (owner === fromNode.macroId) continue;
    let targets = adjacency.get(fromNode.macroId);
    if (!targets) {
      targets = new Set();
      adjacency.set(fromNode.macroId, targets);
    }
    targets.add(owner);
  }

  const cycles: string[][] = [];
  const seenCycles = new Set<string>();
  const visiting = new Set<string>();
  const path: string[] = [];

  const visit = (macroId: string): void => {
    if (visiting.has(macroId)) {
      const start = path.indexOf(macroId);
      const cycle = path.slice(start);
      const signature = [...cycle].sort().join("|");
      if (!seenCycles.has(signature)) {
        seenCycles.add(signature);
        cycles.push(cycle);
      }
      return;
    }
    visiting.add(macroId);
    path.push(macroId);
    for (const next of adjacency.get(macroId) ?? []) visit(next);
    path.pop();
    visiting.delete(macroId);
  };

  for (const macroId of [...adjacency.keys()].sort()) visit(macroId);
  return cycles;
}

/** Report JS0110 for every detected shared-state dependency cycle. */
export function reportStateDependencyCycles(
  graph: DependencyGraph,
  diagnostics: DiagnosticAPI,
): string[][] {
  const cycles = findStateDependencyCycles(graph);
  for (const cycle of cycles) {
    diagnostics.report({
      code: "JS0110",
      level: "error",
      message: `共享状态依赖形成环: ${[...cycle, cycle[0]].join(" → ")}`,
      file: "<config>",
      span: { ...CONFIG_SPAN },
      expansionChain: [...cycle, cycle[0]],
      hint: "拆分宏的状态读写关系，避免宏之间相互依赖对方写入的共享状态",
    });
  }
  return cycles;
}

/** Result of statically scanning a macro module's local dependency closure. */
export interface ModuleClosure {
  /** Absolute entry module path. */
  entry: string;
  /** Absolute local module paths (entry first, then dependencies, sorted). */
  files: string[];
  /** Content hash covering every file in the closure. */
  hash: string;
}

const MODULE_EXTENSIONS = [".js", ".mjs", ".cjs", ".json"];

function addSpecifier(specifiers: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.trim() !== "") specifiers.add(value.trim());
}

function collectSpecifiersFromAst(node: unknown, specifiers: Set<string>): void {
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  if (
    record.type === "ImportDeclaration" ||
    record.type === "ExportNamedDeclaration" ||
    record.type === "ExportAllDeclaration"
  ) {
    addSpecifier(specifiers, (record.source as { value?: unknown } | undefined)?.value);
  }
  if (record.type === "ImportExpression") {
    addSpecifier(specifiers, (record.source as { value?: unknown } | undefined)?.value);
  }
  if (record.type === "CallExpression") {
    const callee = record.callee as { type?: string; name?: string } | undefined;
    if (callee?.type === "Identifier" && callee.name === "require") {
      const arg = (record.arguments as unknown[] | undefined)?.[0] as
        { value?: unknown } | undefined;
      addSpecifier(specifiers, arg?.value);
    }
    if (callee?.type === "Import") {
      const arg = (record.arguments as unknown[] | undefined)?.[0] as
        { value?: unknown } | undefined;
      addSpecifier(specifiers, arg?.value);
    }
  }
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) {
      for (const item of value) collectSpecifiersFromAst(item, specifiers);
    } else if (value && typeof value === "object") {
      collectSpecifiersFromAst(value, specifiers);
    }
  }
}

function scanImportSpecifiers(source: string): string[] {
  const specifiers = new Set<string>();
  const parseOptions = [
    { sourceType: "module" as const, ecmaFeatures: { jsx: true } },
    { sourceType: "script" as const, ecmaFeatures: { jsx: true } },
  ];
  for (const options of parseOptions) {
    try {
      const ast = espree.parse(source, {
        ecmaVersion: "latest",
        sourceType: options.sourceType,
        ecmaFeatures: options.ecmaFeatures,
      });
      collectSpecifiersFromAst(ast, specifiers);
      return [...specifiers];
    } catch {
      // Try the next parser mode or fall back to the legacy regex scanner.
    }
  }
  const patterns = [
    /(?:^|[^\w$])(?:import|export)\s+(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']/g,
    /(?:^|[^\w$])require\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      if (specifier) specifiers.add(specifier);
    }
  }
  return [...specifiers];
}

function resolveLocalModule(specifier: string, importer: string): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("/")) {
    return undefined;
  }
  const base = resolve(dirname(importer), specifier);
  const candidates = [base, ...MODULE_EXTENSIONS.map((ext) => `${base}${ext}`)];
  for (const ext of MODULE_EXTENSIONS) candidates.push(resolve(base, `index${ext}`));
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // ignore unreadable candidates
    }
  }
  return base;
}

/**
 * Statically scan a macro module's `import` / `require` / `export ... from`
 * local dependency closure (caching.md §2).
 */
export function scanLocalModuleClosure(entryFile: string): ModuleClosure {
  const entry = resolve(entryFile);
  const visited = new Set<string>();
  const files: string[] = [];

  const visit = (filePath: string): void => {
    if (visited.has(filePath)) return;
    visited.add(filePath);
    let source = "";
    try {
      source = readFileSync(filePath, "utf8");
    } catch {
      // Missing files contribute an empty placeholder so hashes change if created later.
      files.push(filePath);
      return;
    }
    files.push(filePath);
    for (const specifier of scanImportSpecifiers(source)) {
      const resolved = resolveLocalModule(specifier, filePath);
      if (resolved) visit(resolved);
    }
  };

  visit(entry);
  files.sort();
  const hash = hashClosureFiles(files);
  return { entry, files, hash };
}

/** Hash a list of local module files by path + content. */
export function hashClosureFiles(files: readonly string[]): string {
  const parts = [...files].sort().map((file) => {
    let content = "";
    try {
      content = readFileSync(file, "utf8");
    } catch {
      // Missing module contributes an empty entry.
    }
    return `${file}:${sha256(content)}`;
  });
  return hashValue(parts);
}

/** Build a combined closure hash for several entry files (package modules/plugins). */
export function hashModuleClosures(entries: readonly string[]): string {
  const files = new Set<string>();
  for (const entry of entries) {
    for (const file of scanLocalModuleClosure(entry).files) files.add(file);
  }
  return hashClosureFiles([...files]);
}
