import type {
  ASTNode,
  EvalResult,
  LiteralObject,
  LiteralValue,
  MacroContext,
  PureEvaluator,
} from "../types/index.js";

const UNSUPPORTED = Symbol("unsupported");
const FAILED = Symbol("failed");

type Evaluated = LiteralValue | typeof UNSUPPORTED | typeof FAILED;

function isSerializable(value: unknown): value is LiteralValue {
  if (value === null) return true;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean" || type === "bigint")
    return true;
  if (Array.isArray(value)) return value.every(isSerializable);
  if (type === "object") {
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Object.values(value as Record<string, unknown>).every(isSerializable);
  }
  return false;
}

function literalValue(node: ASTNode): Evaluated {
  if (node.type === "Literal") {
    if (node.regex) return UNSUPPORTED;
    return node.value as LiteralValue;
  }
  if (node.type === "Identifier" && node.name === "undefined") return FAILED;

  if (node.type === "ArrayExpression") {
    const out: LiteralValue[] = [];
    for (const element of (node.elements ?? []) as Array<ASTNode | null>) {
      if (element === null) return UNSUPPORTED;
      if (element.type === "SpreadElement") return UNSUPPORTED;
      const value = literalValue(element);
      if (value === UNSUPPORTED || value === FAILED) return value;
      out.push(value);
    }
    return out;
  }

  if (node.type === "ObjectExpression") {
    const out: Record<string, LiteralValue> = {};
    for (const property of (node.properties ?? []) as ASTNode[]) {
      if (property.kind !== "init" || property.method === true || property.computed === true) {
        return UNSUPPORTED;
      }
      const key = property.key as ASTNode;
      if (key.type !== "Identifier" && key.type !== "Literal") return UNSUPPORTED;
      const keyValue = String(key.type === "Identifier" ? key.name : key.value);
      const value = literalValue(property.value as ASTNode);
      if (value === UNSUPPORTED || value === FAILED) return value;
      out[keyValue] = value;
    }
    return out;
  }

  if (node.type === "TemplateLiteral") {
    const quasis = (node.quasis ?? []) as ASTNode[];
    const expressions = (node.expressions ?? []) as ASTNode[];
    const quasiRaw = (element: ASTNode | undefined) =>
      String((element?.value as { raw?: string } | undefined)?.raw ?? "");
    let result = quasiRaw(quasis[0]);
    for (let i = 0; i < expressions.length; i += 1) {
      const value = literalValue(expressions[i]!);
      if (value === UNSUPPORTED || value === FAILED) return value;
      result += String(value) + quasiRaw(quasis[i + 1]);
    }
    return result;
  }

  if (node.type === "UnaryExpression") {
    const argument = literalValue(node.argument as ASTNode);
    if (argument === UNSUPPORTED || argument === FAILED) return argument;
    try {
      switch (node.operator) {
        case "-":
          return -(argument as number);
        case "+":
          return +(argument as number);
        case "!":
          return !argument;
        case "~":
          return ~(argument as number);
        case "typeof":
          return typeof argument;
        default:
          return UNSUPPORTED;
      }
    } catch {
      return FAILED;
    }
  }

  if (node.type === "BinaryExpression") {
    const left = literalValue(node.left as ASTNode);
    if (left === UNSUPPORTED || left === FAILED) return left;
    const right = literalValue(node.right as ASTNode);
    if (right === UNSUPPORTED || right === FAILED) return right;
    try {
      switch (node.operator) {
        case "+":
          return (left as number) + (right as number);
        case "-":
          return (left as number) - (right as number);
        case "*":
          return (left as number) * (right as number);
        case "/":
          return (left as number) / (right as number);
        case "%":
          return (left as number) % (right as number);
        case "**":
          return (left as number) ** (right as number);
        case "==":
          return (left as unknown) == (right as unknown);
        case "!=":
          return (left as unknown) != (right as unknown);
        case "===":
          return (left as unknown) === (right as unknown);
        case "!==":
          return (left as unknown) !== (right as unknown);
        case "<":
          return (left as number | bigint | string) < (right as number | bigint | string);
        case "<=":
          return (left as number | bigint | string) <= (right as number | bigint | string);
        case ">":
          return (left as number | bigint | string) > (right as number | bigint | string);
        case ">=":
          return (left as number | bigint | string) >= (right as number | bigint | string);
        case "&":
          return (left as number) & (right as number);
        case "|":
          return (left as number) | (right as number);
        case "^":
          return (left as number) ^ (right as number);
        case "<<":
          return (left as number) << (right as number);
        case ">>":
          return (left as number) >> (right as number);
        case ">>>":
          return (left as number) >>> (right as number);
        case "in":
          return typeof right === "object" && right !== null && String(left) in right;
        default:
          return UNSUPPORTED;
      }
    } catch {
      return UNSUPPORTED;
    }
  }

  if (node.type === "LogicalExpression") {
    const left = literalValue(node.left as ASTNode);
    if (left === UNSUPPORTED || left === FAILED) return left;
    if (node.operator === "&&" && !left) return left;
    if (node.operator === "||" && left) return left;
    if (node.operator === "??" && left !== null && left !== undefined) return left;
    return literalValue(node.right as ASTNode);
  }

  if (node.type === "MemberExpression" && node.computed === false) {
    const object = literalValue(node.object as ASTNode);
    if (object === UNSUPPORTED || object === FAILED) return object;
    const property = String((node.property as ASTNode).name);
    if (typeof object !== "object" || object === null) return UNSUPPORTED;
    if (!Object.prototype.hasOwnProperty.call(object, property)) return UNSUPPORTED;
    return (object as LiteralObject)[property]!;
  }

  return UNSUPPORTED;
}

/**
 * Pure, synchronous, side-effect-free evaluation of a literal expression.
 * Built-in evaluator wins; plugin evaluators are tried in registration order.
 */
export function evaluateExpression(
  expr: ASTNode,
  evaluators: readonly PureEvaluator[] = [],
  ctx?: MacroContext,
): EvalResult {
  const builtin = literalValue(expr);
  if (builtin !== UNSUPPORTED) {
    if (builtin === FAILED || !isSerializable(builtin)) {
      return { kind: "failed", node: expr, reason: "结果不可序列化" };
    }
    return { kind: "value", value: builtin };
  }

  for (const evaluator of evaluators) {
    if (!evaluator.test(expr)) continue;
    const result = evaluator.evaluate(expr, ctx as MacroContext);
    if (result.kind !== "unsupported") return result;
  }

  return { kind: "unsupported", node: expr, reason: "表达式不是纯字面量，无法在编译期求值" };
}
