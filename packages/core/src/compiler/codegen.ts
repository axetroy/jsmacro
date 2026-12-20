import { generate as astringGenerate, GENERATOR } from "astring";
import { SourceMapGenerator } from "source-map";
import type { ASTNode, Program } from "../types/index.js";

type Generator = Record<string, (node: any, state: any) => void>;

/** JSX printers appended to astring's standard ESTree generator. */
const jsxGenerator: Generator = {
  JSXIdentifier(node, state) {
    state.write(node.name, node);
  },
  JSXNamespacedName(node, state) {
    this.JSXIdentifier(node.namespace, state);
    state.write(":", node);
    this.JSXIdentifier(node.name, state);
  },
  JSXMemberExpression(node, state) {
    this[node.object.type](node.object, state);
    state.write(".", node);
    this[node.property.type](node.property, state);
  },
  JSXText(node, state) {
    state.write(String(node.value?.raw ?? node.value ?? ""), node);
  },
  JSXExpressionContainer(node, state) {
    state.write("{", node);
    if (node.expression && node.expression.type !== "JSXEmptyExpression") {
      this[node.expression.type](node.expression, state);
    }
    state.write("}", node);
  },
  JSXSpreadChild(node, state) {
    state.write("{...", node);
    this[node.expression.type](node.expression, state);
    state.write("}", node);
  },
  JSXAttribute(node, state) {
    this[node.name.type](node.name, state);
    if (node.value != null) {
      state.write("=", node);
      this[node.value.type](node.value, state);
    }
  },
  JSXSpreadAttribute(node, state) {
    state.write("{...", node);
    this[node.argument.type](node.argument, state);
    state.write("}", node);
  },
  JSXOpeningElement(node, state) {
    state.write("<", node);
    this[node.name.type](node.name, state);
    for (const attribute of node.attributes ?? []) this[attribute.type](attribute, state);
    state.write(node.selfClosing ? "/>" : ">", node);
  },
  JSXClosingElement(node, state) {
    state.write("</", node);
    this[node.name.type](node.name, state);
    state.write(">", node);
  },
  JSXOpeningFragment(node, state) {
    state.write("<", node);
    state.write(">", node);
  },
  JSXClosingFragment(node, state) {
    state.write("</", node);
    state.write(">", node);
  },
  JSXElement(node, state) {
    this.JSXOpeningElement(node.openingElement, state);
    if (!node.openingElement.selfClosing) {
      for (const child of node.children ?? []) this[child.type](child, state);
      this.JSXClosingElement(node.closingElement, state);
    }
  },
  JSXFragment(node, state) {
    this.JSXOpeningFragment(node.openingFragment, state);
    for (const child of node.children ?? []) this[child.type](child, state);
    this.JSXClosingFragment(node.closingFragment, state);
  },
};

/** Code generator supporting the full JS node set plus JSX. */
export class CodeGenerator {
  private readonly generator: Generator;

  constructor(
    private readonly customNodes: ReadonlyMap<
      string,
      { print(node: ASTNode, ctx: { print(node: ASTNode): string }): string }
    > = new Map(),
  ) {
    this.generator = { ...GENERATOR, ...jsxGenerator } as Generator;
    for (const [type, handler] of customNodes) {
      this.generator[type] = (node: ASTNode, state: any) => {
        const text = handler.print(node, { print: (child: ASTNode) => this.print(child) });
        state.write(text, node);
      };
    }
  }

  print(node: ASTNode): string {
    const generator = this.generator;
    return astringGenerate(node, {
      generator: generator as import("astring").Generator,
      indent: "  ",
      lineEnd: "\n",
    });
  }

  generate(
    program: Program,
    options: { sourceMap?: boolean; sourceId?: string } = {},
  ): {
    code: string;
    sourceMap?: string;
  } {
    const sourceId = options.sourceId ?? program.span?.sourceId ?? "<unknown>";
    if (options.sourceMap === false) {
      return { code: this.print(program) };
    }
    const map = new SourceMapGenerator({ file: sourceId });
    const code = astringGenerate(program, {
      generator: this.generator as import("astring").Generator,
      indent: "  ",
      lineEnd: "\n",
      sourceMap: map,
    });
    return { code, sourceMap: map.toString() };
  }
}
