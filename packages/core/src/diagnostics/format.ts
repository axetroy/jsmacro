import type { Diagnostic } from "../types/index.js";

export type DiagnosticsFormat = "codeframe" | "json" | "unix";

const ansi = (code: string, enabled: boolean) => (text: string) =>
  enabled ? `\u001b[${code}m${text}\u001b[0m` : text;

/** Render diagnostics using one of the three configured formats. */
export function formatDiagnostics(
  diagnostics: readonly Diagnostic[],
  format: DiagnosticsFormat = "codeframe",
  sources: ReadonlyMap<string, string> = new Map(),
  useColor = false,
): string {
  if (format === "json") return JSON.stringify(diagnostics, null, 2);
  if (format === "unix") {
    return diagnostics
      .map(
        (d) => `${d.file}:${d.span.line}:${d.span.column + 1}: ${d.level}: ${d.code}: ${d.message}`,
      )
      .join("\n");
  }

  const red = ansi("31", useColor);
  const yellow = ansi("33", useColor);
  const cyan = ansi("36", useColor);
  const bold = ansi("1", useColor);
  const lines: string[] = [];
  for (const d of diagnostics) {
    const label =
      d.level === "error"
        ? red(d.level.toUpperCase())
        : d.level === "warning"
          ? yellow(d.level.toUpperCase())
          : cyan(d.level.toUpperCase());
    lines.push(`${label} ${bold(d.code)}: ${d.message}`);
    lines.push(`  --> ${d.file}:${d.span.line}:${d.span.column + 1}`);
    const text = sources.get(d.file === "<unknown>" ? "" : d.file) ?? sources.get(d.span.sourceId);
    if (text) {
      const sourceLine = text.split(/\r?\n/)[d.span.line - 1];
      if (sourceLine !== undefined) {
        lines.push(`   |`);
        lines.push(` ${d.span.line} | ${sourceLine}`);
        lines.push(`   | ${" ".repeat(d.span.column)}^`);
      }
    }
    if (d.expansionChain?.length) {
      lines.push(`   = 展开链: ${d.expansionChain.join(" → ")}`);
    }
    if (d.hint) lines.push(`   = 提示: ${d.hint}`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Summarise diagnostics as `errors, warnings`. */
export function diagnosticSummary(diagnostics: readonly Diagnostic[]): {
  errors: number;
  warnings: number;
} {
  return {
    errors: diagnostics.filter((d) => d.level === "error").length,
    warnings: diagnostics.filter((d) => d.level === "warning").length,
  };
}
