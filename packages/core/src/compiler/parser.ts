import type { JSMacroConfig, Program, SourceFile } from "../types/index.js";

/** Contract implemented by parser adapters. Parser internals never leak into macro APIs. */
export interface ParserAdapter {
  readonly name: string;
  parse(text: string, options: ParserOptions): Program;
}

/** Options passed to a parser adapter. */
export interface ParserOptions {
  sourceId: string;
  filePath: string;
  sourceType: "script" | "module";
  plugins: readonly string[];
  config: Readonly<JSMacroConfig>;
}

/** Result of parsing a source file. */
export interface ParsedInput {
  path: string;
  sourceId: string;
  text: string;
}

/** Create a `SourceFile` from input text using an adapter. */
export function parseSource(
  input: ParsedInput,
  adapter: ParserAdapter,
  options: Omit<ParserOptions, "sourceId" | "filePath">,
): SourceFile {
  const program = adapter.parse(input.text, {
    sourceId: input.sourceId,
    filePath: input.path,
    ...options,
  });
  return {
    path: input.path,
    sourceId: input.sourceId,
    text: input.text,
    ast: program,
    hash: "",
  };
}
