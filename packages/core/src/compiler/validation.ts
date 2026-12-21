import type {
  ASTNode,
  CompileEnv,
  DiagnosticAPI,
  MacroArtifact,
  MacroCall,
  MacroOutput,
  MacroOutputObject,
} from "../types/index.js";
import { KNOWN_NODE_TYPES } from "../types/index.js";
import { collectNodes, isNode, walk } from "../ast/traverse.js";
import { stableStringify } from "../utils/hash.js";

export interface NormalizedOutput {
  ast: ASTNode[];
  artifacts: MacroArtifact[];
}

/** Normalise bare AST / AST[] / `{ ast, artifacts }` into one shape. */
export function normalizeOutput(output: MacroOutput): NormalizedOutput {
  if (Array.isArray(output)) return { ast: output, artifacts: [] };
  if (isNode(output)) return { ast: [output], artifacts: [] };
  const object = output as MacroOutputObject;
  if (object && typeof object === "object") {
    const ast =
      object.ast === undefined ? [] : Array.isArray(object.ast) ? object.ast : [object.ast];
    return { ast, artifacts: object.artifacts ?? [] };
  }
  return { ast: [], artifacts: [] };
}

const SIDE_EFFECT_TYPES = new Set([
  "CallExpression",
  "NewExpression",
  "AssignmentExpression",
  "UpdateExpression",
  "AwaitExpression",
  "YieldExpression",
  "MemberExpression",
  "TaggedTemplateExpression",
]);

function hasSideEffect(node: ASTNode): boolean {
  if (SIDE_EFFECT_TYPES.has(node.type)) return true;
  return collectNodes(node, () => true).some((child) => SIDE_EFFECT_TYPES.has(child.type));
}

/** Structural signature that ignores source positions and origins. */
function signature(node: ASTNode): string {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value === null || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === "span" || key === "loc" || key === "origin" || key === "comments") continue;
      out[key] = strip(item);
    }
    return out;
  };
  return stableStringify(strip(node));
}

/** Identifiers that are always safe to leave unbound. */
const GLOBAL_NAMES = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "globalThis",
  "console",
  "Math",
  "JSON",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
  "Date",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Proxy",
  "Reflect",
  "Intl",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "structuredClone",
  "fetch",
  "process",
  "require",
  "module",
  "exports",
  "arguments",
  "this",
  "eval",
  "isNaN",
  "isFinite",
  "parseInt",
  "parseFloat",
  "encodeURI",
  "decodeURI",
  "URL",
  "TextEncoder",
  "TextDecoder",
  "AbortController",
  "Buffer",
]);

/** AST Validation checklist (pipeline.md §8). */
export class Validator {
  private readonly extraBindings: Set<string>;

  constructor(env: CompileEnv, extraBindings: Iterable<string> = []) {
    this.env = env;
    this.extraBindings = new Set(extraBindings);
  }

  /** Register additional bindings introduced during expansion (generated imports). */
  addBindings(names: Iterable<string>): void {
    for (const name of names) this.extraBindings.add(name);
  }

  private readonly env: CompileEnv;

  /** Checks 1–7, run before a macro output is written back. */
  validate(output: NormalizedOutput, call: MacroCall, diagnostics: DiagnosticAPI): boolean {
    let ok = true;
    const fail = (code: string, message: string) => {
      diagnostics.report({
        code,
        level: "error",
        message,
        file: call.span.sourceId,
        span: call.span,
        expansionChain: [...call.chain, call.macroId],
      });
      ok = false;
    };

    // 1 & 3: output kind / context.
    if (call.identity && call.macro.kind === "declaration") {
      if (output.ast.length === 0 || output.ast.some((node) => node.context !== "statement")) {
        fail("JS0301", "declaration 宏必须输出 Statement[]");
      }
    } else if (output.ast.length !== 1 || output.ast[0]?.context !== "expression") {
      fail("JS0300", `${call.macro.kind} 宏必须输出单个 Expression 节点`);
    }

    // 2: node types must be known or registered.
    const known = new Set<string>(KNOWN_NODE_TYPES);
    for (const root of output.ast) {
      for (const node of collectNodes(root, () => true)) {
        if (!known.has(node.type) && !this.env.nodeTypes?.has(node.type)) {
          fail("JS0302", `未注册的 AST 节点类型 "${node.type}"`);
        }
      }
    }

    // 4–6: hygiene.
    if (ok) ok = this.checkHygiene(output, call, fail);

    // 7: Source Map anti-pattern.
    if (ok) {
      const synthetic = output.ast.flatMap((root) =>
        collectNodes(root, (node) => node.origin?.kind === "synthetic"),
      );
      const allAtOrigin =
        synthetic.length > 0 &&
        synthetic.every(
          (node) => node.span.line === 1 && node.span.column === 0 && call.span.line !== 1,
        );
      if (allAtOrigin) fail("JS0600", "生成节点的位置全部指向文件开头，无法生成有效 Source Map");
    }

    return ok;
  }

  private checkHygiene(
    output: NormalizedOutput,
    call: MacroCall,
    fail: (code: string, message: string) => void,
  ): boolean {
    let ok = true;

    const inputNodes: ASTNode[] = [];
    const input = call.input as Record<string, unknown>;
    for (const value of Object.values(input)) {
      if (isNode(value)) inputNodes.push(value);
      else if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) inputNodes.push(item);
      }
    }

    // 5: a side-effecting input node must not appear more than once by value.
    const sideEffects = inputNodes.filter((node) => hasSideEffect(node));
    const outputSignatures = new Map<string, number>();
    for (const root of output.ast) {
      for (const node of collectNodes(root, () => true)) {
        const sig = signature(node);
        outputSignatures.set(sig, (outputSignatures.get(sig) ?? 0) + 1);
      }
    }
    for (const node of sideEffects) {
      if ((outputSignatures.get(signature(node)) ?? 0) > 1) {
        fail("JS0500", "宏输出多次复制了可能带副作用的表达式，可能改变求值次数");
        ok = false;
      }
    }

    // 6: unsafe transformations are rejected.
    for (const root of output.ast) {
      for (const node of collectNodes(root, () => true)) {
        if (node.metadata?.unsafe === true) {
          fail("JS0502", "宏使用了不安全的转换");
          ok = false;
        }
      }
    }

    // 4: synthetic identifier references must resolve to a binding.
    const bound = new Set<string>([...GLOBAL_NAMES, ...this.extraBindings]);
    for (const root of output.ast) {
      walk(root, (node) => {
        const add = (value: unknown) => {
          if (isNode(value) && value.type === "Identifier") bound.add(String(value.name));
        };
        if (node.type === "VariableDeclarator") add(node.id);
        if (
          node.type === "FunctionDeclaration" ||
          node.type === "FunctionExpression" ||
          node.type === "ClassDeclaration"
        ) {
          add(node.id);
        }
        if (
          node.type === "ArrowFunctionExpression" ||
          node.type === "FunctionExpression" ||
          node.type === "FunctionDeclaration"
        ) {
          for (const param of (node.params ?? []) as ASTNode[]) {
            walk(param, (child) => {
              if (child.type === "Identifier") bound.add(String(child.name));
            });
          }
        }
        if (node.type === "CatchClause") add(node.param);
      });
    }
    // Import declarations introduce their own bindings; skip their identifiers.
    const importNodes = new WeakSet<ASTNode>();
    for (const root of output.ast) {
      for (const declaration of collectNodes(
        root,
        (candidate) => candidate.type === "ImportDeclaration",
      )) {
        for (const child of collectNodes(declaration, () => true)) importNodes.add(child);
      }
    }
    for (const root of output.ast) {
      for (const node of collectNodes(root, () => true)) {
        if (
          node.type !== "Identifier" ||
          node.origin?.kind !== "synthetic" ||
          importNodes.has(node)
        ) {
          continue;
        }
        const name = String(node.name);
        // Skip property keys, member properties and object keys.
        if (isPropertyPosition(root, node)) continue;
        if (!bound.has(name)) {
          fail("JS0501", `生成节点中存在未绑定标识符 "${name}"`);
          ok = false;
        }
      }
    }

    return ok;
  }
}

/** True if an identifier node is used as a key/property rather than a reference. */
function isPropertyPosition(root: ASTNode, target: ASTNode): boolean {
  let result = false;
  const visit = (node: ASTNode) => {
    if (result) return;
    if (isNode(node.property) && node.property === target && node.computed === false) {
      result = true;
      return;
    }
    if (isNode(node.key) && node.key === target && node.computed === false) {
      result = true;
      return;
    }
    if (node.type === "JSXAttribute" && isNode(node.name) && node.name === target) {
      result = true;
      return;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item);
      } else if (isNode(value)) {
        visit(value);
      }
    }
  };
  visit(root);
  return result;
}

/** Check 8: no macro imports or unexpanded macro calls remain before emit. */
export function validateNoResidualMacros(
  program: ASTNode,
  macroImportNodes: ReadonlySet<ASTNode>,
  bindingNames: ReadonlySet<string>,
  diagnostics: DiagnosticAPI,
  file: string,
  skip?: (node: ASTNode) => boolean,
): boolean {
  let ok = true;
  for (const node of macroImportNodes) {
    if (collectNodes(program, (candidate) => candidate === node).length > 0) {
      diagnostics.report({
        code: "JS0601",
        level: "error",
        message: "输出中残留未消除的宏导入",
        file,
        span: node.span,
      });
      ok = false;
    }
  }
  const macroImportNodesSet = new Set(macroImportNodes);
  const isInsideMacroImport = (target: ASTNode): boolean => {
    for (const importNode of macroImportNodesSet) {
      if (collectNodes(importNode, (candidate) => candidate === target).length > 0) return true;
    }
    return false;
  };
  const isDeclarationName = (target: ASTNode, parent?: ASTNode): boolean => {
    if (!parent) return false;
    if (parent.type === "VariableDeclarator" && parent.id === target) return true;
    if (
      (parent.type === "FunctionDeclaration" ||
        parent.type === "FunctionExpression" ||
        parent.type === "ClassDeclaration") &&
      parent.id === target
    )
      return true;
    return false;
  };
  const visit = (node: ASTNode, parent?: ASTNode): void => {
    if (isNode(node) === false) return;
    if (skip?.(node)) return;
    if (node.type === "Identifier" && bindingNames.has(String(node.name))) {
      if (
        !isInsideMacroImport(node) &&
        !isPropertyPosition(program, node) &&
        !isDeclarationName(node, parent)
      ) {
        diagnostics.report({
          code: "JS0601",
          level: "error",
          message: `输出中残留宏绑定引用 "${String(node.name)}"`,
          file,
          span: node.span,
        });
        ok = false;
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (
        key === "loc" ||
        key === "span" ||
        key === "origin" ||
        key === "metadata" ||
        key === "comments"
      )
        continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item, node);
      } else if (isNode(value)) {
        visit(value, node);
      }
    }
  };
  visit(program);
  return ok;
}
