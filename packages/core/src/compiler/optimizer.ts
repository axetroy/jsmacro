import type { ASTNode, LiteralValue, PureEvaluator } from "../types/index.js";
import { evaluateExpression } from "../ast/evaluate.js";
import { isNode } from "../ast/traverse.js";

/** Build a literal node that keeps the original node's source mapping. */
function literalNode(value: LiteralValue, source: ASTNode): ASTNode {
  return {
    type: "Literal",
    value,
    ...(typeof value === "bigint" ? { raw: `${value.toString()}n` } : {}),
    span: source.span,
    ...(source.loc ? { loc: source.loc } : {}),
    context: source.context,
    origin: source.origin,
  } as ASTNode;
}

/**
 * Conservative AST optimisation: only provably equivalent transformations.
 * No function inlining, no reordering, no minification (ADR architecture §4.3).
 */
export class Optimizer {
  constructor(private readonly evaluators: readonly PureEvaluator[] = []) {}

  optimize(node: ASTNode): ASTNode {
    if (
      node.type === "BinaryExpression" ||
      node.type === "LogicalExpression" ||
      node.type === "UnaryExpression"
    ) {
      const result = evaluateExpression(node, this.evaluators);
      if (result.kind === "value" && result.value !== undefined)
        return literalNode(result.value, node);
    }

    if (node.type === "ConditionalExpression") {
      const test = evaluateExpression(node.test as ASTNode, this.evaluators);
      if (test.kind === "value") {
        return test.value
          ? this.optimize(node.consequent as ASTNode)
          : this.optimize(node.alternate as ASTNode);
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
        for (let i = 0; i < value.length; i += 1) {
          if (isNode(value[i])) value[i] = this.optimize(value[i] as ASTNode);
        }
      } else if (isNode(value)) {
        (node as Record<string, unknown>)[key] = this.optimize(value);
      }
    }
    return node;
  }

  /** Remove unreachable branches guarded by compile-time constants. */
  eliminateDeadBranches(node: ASTNode): ASTNode {
    if (node.type === "IfStatement") {
      const test = evaluateExpression(node.test as ASTNode, this.evaluators);
      if (test.kind === "value") {
        const replacement = test.value
          ? (node.consequent as ASTNode)
          : ((node.alternate as ASTNode | null) ?? {
              type: "EmptyStatement",
              span: node.span,
              ...(node.loc ? { loc: node.loc } : {}),
              context: "statement",
              origin: node.origin,
            });
        return this.eliminateDeadBranches(this.optimize(replacement));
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
        for (let i = 0; i < value.length; i += 1) {
          if (isNode(value[i])) value[i] = this.eliminateDeadBranches(value[i] as ASTNode);
        }
      } else if (isNode(value)) {
        (node as Record<string, unknown>)[key] = this.eliminateDeadBranches(value);
      }
    }
    return node;
  }
}
