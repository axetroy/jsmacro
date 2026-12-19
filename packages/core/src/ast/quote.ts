import type {
  ASTNode,
  DiagnosticAPI,
  NodeContext,
  Program,
  QuoteAPI,
  SourceSpan,
} from "../types/index.js";
import type { ParserAdapter } from "../compiler/parser.js";
import { collectNodes, isNode } from "./traverse.js";

interface QuoteOptions {
  parser: ParserAdapter;
  macroId: string;
  span: SourceSpan;
  sourceId: string;
  diagnostics: DiagnosticAPI;
  plugins: readonly string[];
}

/** Build the template text with opaque placeholder identifiers for holes. */
function buildTemplate(
  strings: TemplateStringsArray,
  prefix: string,
): { text: string; holes: string[] } {
  const holes: string[] = [];
  let text = strings[0] ?? "";
  for (let i = 1; i < strings.length; i += 1) {
    const hole = `${prefix}_${i - 1}`;
    holes.push(hole);
    text += hole + (strings[i] ?? "");
  }
  return { text, holes };
}

/** Replace placeholder identifiers with interpolated AST nodes. */
function applyHoles(
  root: ASTNode,
  holes: string[],
  values: unknown[],
  expected: NodeContext,
  options: QuoteOptions,
): ASTNode {
  const holeSet = new Set(holes);
  const encountered = new Map<string, ASTNode>();

  for (const node of collectNodes(root, () => true)) {
    if (node.type !== "Identifier" || !holeSet.has(String(node.name))) continue;
    encountered.set(String(node.name), node);
  }

  holes.forEach((hole, index) => {
    const target = encountered.get(hole);
    const value = values[index];
    if (!target || !isNode(value)) return;
    if (value.context !== expected) {
      const code =
        expected === "expression" ? "JS0400" : expected === "statement" ? "JS0401" : "JS0402";
      options.diagnostics.error(
        code,
        `Quote 插值槽需要 ${expected} 节点，实际得到 ${value.context}`,
        { span: options.span },
      );
    }
    // Replace by identity in the tree.
    replaceIn(root, target, value);
  });
  return root;
}

function replaceIn(root: ASTNode, target: ASTNode, replacement: ASTNode): boolean {
  for (const [key, value] of Object.entries(root)) {
    if (Array.isArray(value)) {
      const index = value.indexOf(target);
      if (index !== -1) {
        value.splice(index, 1, replacement);
        return true;
      }
      for (const item of value)
        if (isNode(item) && replaceIn(item, target, replacement)) return true;
    } else if (isNode(value)) {
      if (value === target) {
        (root as Record<string, unknown>)[key] = replacement;
        return true;
      }
      if (replaceIn(value, target, replacement)) return true;
    }
  }
  return false;
}

/** Create the four-entry Quote API bound to a macro call. */
export function createQuote(options: QuoteOptions): QuoteAPI {
  const parse = (text: string): Program =>
    options.parser.parse(text, {
      sourceId: options.sourceId,
      filePath: options.sourceId,
      sourceType: "module",
      plugins: options.plugins,
      config: {} as never,
    });

  const make = (
    strings: TemplateStringsArray,
    values: unknown[],
    expected: NodeContext,
    _wrap: boolean,
  ): ASTNode => {
    const prefix = `__jsmacro_hole_${Math.random().toString(36).slice(2)}`;
    const { text, holes } = buildTemplate(strings, prefix);
    const wrapped =
      expected === "expression"
        ? `const __quote_result__ = (${text});`
        : expected === "statement" || expected === "declaration"
          ? `function __quote_wrapper__() { ${text} }`
          : text;
    let program: Program;
    try {
      program = parse(wrapped);
    } catch (error) {
      return options.diagnostics.error(
        "JSM/002",
        `Quote 模板解析失败: ${error instanceof Error ? error.message : String(error)}`,
        { span: options.span },
      );
    }

    if (expected === "statement" || expected === "declaration") {
      const wrapper = program.body[0] as ASTNode | undefined;
      const block = wrapper?.body as ASTNode | undefined;
      const body = (block?.body as ASTNode[] | undefined) ?? [];
      const first = body[0];
      if (!first) {
        return options.diagnostics.error("JS0401", "Quote 模板没有产生语句", {
          span: options.span,
        });
      }
      return applyHoles(first, holes, values, expected, options);
    }
    if (expected === "expression") {
      const declaration = program.body[0];
      const declarations = (declaration as ASTNode | undefined)?.declarations as
        ASTNode[] | undefined;
      const declarator = declarations?.[0];
      const expression = declarator?.init as ASTNode | undefined;
      if (!expression) {
        return options.diagnostics.error("JS0400", "Quote 模板没有产生表达式", {
          span: options.span,
        });
      }
      return applyHoles(expression, holes, values, "expression", options);
    }
    return applyHoles(program as ASTNode, holes, values, "program", options);
  };

  const quote = ((strings: TemplateStringsArray, ...values: unknown[]) =>
    make(strings, values, "expression", true)) as QuoteAPI;
  quote.statement = (strings: TemplateStringsArray, ...values: unknown[]) =>
    make(strings, values, "statement", false);
  quote.declaration = (strings: TemplateStringsArray, ...values: unknown[]) =>
    make(strings, values, "declaration", false);
  quote.program = (strings: TemplateStringsArray, ...values: unknown[]) =>
    make(strings, values, "program", false) as Program;
  return quote;
}
