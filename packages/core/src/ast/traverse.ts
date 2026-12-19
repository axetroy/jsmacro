import type { ASTNode } from "../types/index.js";

/** True when a value looks like a JSMacro AST node. */
export function isNode(value: unknown): value is ASTNode {
  return value !== null && typeof value === "object" && typeof (value as ASTNode).type === "string";
}

/** Iterate immediate child nodes of a node, in source order. */
export function children(node: ASTNode): ASTNode[] {
  const out: ASTNode[] = [];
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
      for (const item of value) if (isNode(item)) out.push(item);
    } else if (isNode(value)) {
      out.push(value);
    }
  }
  return out;
}

/** Walk the tree pre-order. Returning `false` from the visitor skips children. */
export function walk(node: ASTNode, visitor: (node: ASTNode) => boolean | void): void {
  if (visitor(node) === false) return;
  for (const child of children(node)) walk(child, visitor);
}

/** Collect all nodes matching a predicate, in pre-order (source order). */
export function collectNodes(node: ASTNode, predicate: (node: ASTNode) => boolean): ASTNode[] {
  const out: ASTNode[] = [];
  walk(node, (candidate) => {
    if (predicate(candidate)) out.push(candidate);
  });
  return out;
}

/** True when `target` appears anywhere under `root` (by identity). */
export function containsNode(root: ASTNode, target: ASTNode): boolean {
  let found = false;
  walk(root, (node) => {
    if (node === target) {
      found = true;
      return false;
    }
  });
  return found;
}

/**
 * Replace `target` with `replacements` in `root`.
 *
 * When the slot is an array, multiple replacement nodes are spliced in.
 * When it is a single property, only the first replacement is used.
 */
export function replaceNodeInTree(
  root: ASTNode,
  target: ASTNode,
  replacements: ASTNode[],
): boolean {
  if (replacements.length === 0) return false;

  const visit = (node: ASTNode): boolean => {
    for (const [key, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        const index = value.indexOf(target);
        if (index !== -1) {
          value.splice(index, 1, ...replacements);
          return true;
        }
        for (const item of value) {
          if (isNode(item) && visit(item)) return true;
        }
      } else if (isNode(value)) {
        if (value === target) {
          (node as Record<string, unknown>)[key] = replacements[0];
          return true;
        }
        if (visit(value)) return true;
      }
    }
    return false;
  };

  return visit(root);
}

/** Remove a node from its parent array or property. */
export function removeNodeFromTree(root: ASTNode, target: ASTNode): boolean {
  const visit = (node: ASTNode): boolean => {
    for (const [key, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        const index = value.indexOf(target);
        if (index !== -1) {
          value.splice(index, 1);
          return true;
        }
        for (const item of value) {
          if (isNode(item) && visit(item)) return true;
        }
      } else if (isNode(value)) {
        if (value === target) {
          delete (node as Record<string, unknown>)[key];
          return true;
        }
        if (visit(value)) return true;
      }
    }
    return false;
  };
  return visit(root);
}
