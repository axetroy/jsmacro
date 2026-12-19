import type { ASTNode, ScopeRef } from "../types/index.js";
import { isNode } from "../ast/traverse.js";

export interface ScopeFrame {
  id: string;
  kind: ScopeRef["kind"];
  parent?: ScopeFrame;
  bindings: Set<string>;
}

/** Collect declaration names from a binding pattern. */
function patternNames(node: ASTNode, out: Set<string>): void {
  if (!isNode(node)) return;
  if (node.type === "Identifier") {
    out.add(String(node.name));
    return;
  }
  if (node.type === "RestElement" || node.type === "AssignmentPattern") {
    patternNames(node.argument as ASTNode, out);
    return;
  }
  if (node.type === "ArrayPattern") {
    for (const element of (node.elements ?? []) as Array<ASTNode | null>) {
      if (element) patternNames(element, out);
    }
    return;
  }
  if (node.type === "ObjectPattern") {
    for (const property of (node.properties ?? []) as ASTNode[]) {
      if (property.type === "RestElement") patternNames(property.argument as ASTNode, out);
      else patternNames(property.value as ASTNode, out);
    }
  }
}

/** Lexical scope index for one program. */
export class ScopeIndex {
  readonly root: ScopeFrame;
  private readonly scopeOf = new WeakMap<ASTNode, ScopeFrame>();
  private counter = 0;

  constructor(program: ASTNode) {
    this.root = this.frame("program");
    this.analyze(program, this.root);
  }

  private frame(kind: ScopeRef["kind"], parent?: ScopeFrame): ScopeFrame {
    this.counter += 1;
    return { id: `scope-${this.counter}`, kind, parent, bindings: new Set() };
  }

  scopeOfNode(node: ASTNode): ScopeFrame {
    return this.scopeOf.get(node) ?? this.root;
  }

  /** True when `name` is bound by a local declaration in this scope chain. */
  isShadowed(name: string, scope: ScopeFrame): boolean {
    let current: ScopeFrame | undefined = scope;
    while (current) {
      if (current.bindings.has(name)) return true;
      current = current.parent;
    }
    return false;
  }

  toRef(frame: ScopeFrame): ScopeRef {
    return {
      id: frame.id,
      kind: frame.kind,
      bindings: new Set(frame.bindings),
      ...(frame.parent ? { parent: this.toRef(frame.parent) } : {}),
    };
  }

  private declare(statement: ASTNode, frame: ScopeFrame, includeVar: boolean): void {
    if (!isNode(statement)) return;
    if (statement.type === "VariableDeclaration") {
      if (!includeVar && statement.kind === "var") return;
      for (const decl of (statement.declarations ?? []) as ASTNode[]) {
        patternNames(decl.id as ASTNode, frame.bindings);
      }
    } else if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") {
      if (statement.id) patternNames(statement.id as ASTNode, frame.bindings);
    }
  }

  private analyze(node: ASTNode, scope: ScopeFrame): void {
    this.scopeOf.set(node, scope);

    switch (node.type) {
      case "Program": {
        for (const child of (node.body ?? []) as ASTNode[]) this.declare(child, scope, true);
        break;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const childScope = this.frame("function", scope);
        if (isNode(node.id)) patternNames(node.id, childScope.bindings);
        for (const param of (node.params ?? []) as ASTNode[])
          patternNames(param, childScope.bindings);
        const body = node.body as ASTNode;
        if (isNode(body)) {
          if (body.type === "BlockStatement") {
            for (const child of (body.body ?? []) as ASTNode[])
              this.declare(child, childScope, true);
          }
          this.analyze(body, childScope);
        }
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const childScope = this.frame("class", scope);
        if (isNode(node.id)) patternNames(node.id, childScope.bindings);
        this.analyze(node.body as ASTNode, childScope);
        return;
      }
      case "BlockStatement": {
        const childScope = this.frame("block", scope);
        for (const child of (node.body ?? []) as ASTNode[]) this.declare(child, childScope, false);
        for (const child of (node.body ?? []) as ASTNode[]) {
          if (isNode(child)) this.analyze(child, childScope);
        }
        return;
      }
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const childScope = this.frame("block", scope);
        if (isNode(node.init)) this.declare(node.init, childScope, false);
        if (isNode(node.left)) this.declare(node.left, childScope, false);
        for (const [key, value] of Object.entries(node)) {
          if (key === "loc" || key === "span" || key === "origin") continue;
          if (Array.isArray(value)) {
            for (const item of value) if (isNode(item)) this.analyze(item, childScope);
          } else if (isNode(value)) {
            this.analyze(value, childScope);
          }
        }
        return;
      }
      case "CatchClause": {
        const childScope = this.frame("block", scope);
        if (isNode(node.param)) patternNames(node.param, childScope.bindings);
        this.analyze(node.body as ASTNode, childScope);
        return;
      }
      case "ImportDeclaration":
      case "ImportSpecifier":
      case "ImportDefaultSpecifier":
      case "ImportNamespaceSpecifier":
        // Import bindings are tracked separately in the resolver and must not
        // count as lexical shadowing for macro calls.
        return;
      default:
        break;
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
        for (const item of value) if (isNode(item)) this.analyze(item, scope);
      } else if (isNode(value)) {
        this.analyze(value, scope);
      }
    }
  }
}
