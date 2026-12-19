import type { Diagnostic, DiagnosticAPI, DiagnosticOptions, SourceSpan } from "../types/index.js";

const emptySpan: SourceSpan = {
  sourceId: "<unknown>",
  start: 0,
  end: 0,
  line: 1,
  column: 0,
};

/** Thrown internally by `DiagnosticAPI.error()` to abort one expansion. */
export class MacroFatalError extends Error {
  constructor(public readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
    this.name = "MacroFatalError";
  }
}

/** A per-file diagnostic view that also records diagnostics it produced. */
export interface ScopedDiagnostics extends DiagnosticAPI {
  /** Diagnostics reported through this scope, in report order. */
  list(): readonly Diagnostic[];
  hasErrors(): boolean;
}

/** Collects diagnostics for one compilation session. */
export class DiagnosticCollector implements DiagnosticAPI {
  private readonly items: Diagnostic[] = [];
  private readonly max: number;
  private readonly currentFile: () => string;
  private readonly currentSpan: () => SourceSpan;

  constructor(
    options: { max?: number; currentFile?: () => string; currentSpan?: () => SourceSpan } = {},
  ) {
    this.max = options.max ?? 100;
    this.currentFile = options.currentFile ?? (() => "<unknown>");
    this.currentSpan = options.currentSpan ?? (() => emptySpan);
  }

  error(code: string, message: string, options?: DiagnosticOptions): never {
    const diagnostic = this.create("error", code, message, options);
    this.items.push(diagnostic);
    throw new MacroFatalError(diagnostic);
  }

  warn(code: string, message: string, options?: DiagnosticOptions): void {
    this.push("warning", code, message, options);
  }

  info(code: string, message: string, options?: DiagnosticOptions): void {
    this.push("info", code, message, options);
  }

  report(diagnostic: Diagnostic): void {
    if (this.items.length >= this.max) return;
    this.items.push(diagnostic);
  }

  list(): readonly Diagnostic[] {
    return this.items;
  }

  finish(): readonly Diagnostic[] {
    return [...this.items];
  }

  hasErrors(): boolean {
    return this.items.some((item) => item.level === "error");
  }

  /**
   * Create an isolated view for one concurrent file task. Diagnostics are
   * forwarded to this session (so ordering still sorts globally) and recorded
   * locally so the task can tell whether its own file failed.
   */
  scope(file: string, defaultSpan: SourceSpan): ScopedDiagnostics {
    const local: Diagnostic[] = [];
    const create = (
      level: Diagnostic["level"],
      code: string,
      message: string,
      options?: DiagnosticOptions,
    ): Diagnostic => ({
      code,
      level,
      message,
      file,
      span: options?.span ?? defaultSpan,
      ...(options?.macroSpan ? { macroSpan: options.macroSpan } : {}),
      ...(options?.hint ? { hint: options.hint } : {}),
      ...(options?.expansionChain ? { expansionChain: [...options.expansionChain] } : {}),
    });
    const forward = (diagnostic: Diagnostic, force = false): void => {
      if (force) {
        this.items.push(diagnostic);
      } else {
        this.report(diagnostic);
      }
    };
    return {
      error: (code, message, options) => {
        const diagnostic = create("error", code, message, options);
        local.push(diagnostic);
        this.items.push(diagnostic);
        throw new MacroFatalError(diagnostic);
      },
      warn: (code, message, options) => {
        const diagnostic = create("warning", code, message, options);
        local.push(diagnostic);
        forward(diagnostic);
      },
      info: (code, message, options) => {
        const diagnostic = create("info", code, message, options);
        local.push(diagnostic);
        forward(diagnostic);
      },
      report: (diagnostic) => {
        local.push(diagnostic);
        forward(diagnostic);
      },
      list: () => local,
      finish: () => [...local],
      hasErrors: () => local.some((item) => item.level === "error"),
    };
  }

  private push(
    level: Diagnostic["level"],
    code: string,
    message: string,
    options?: DiagnosticOptions,
  ): void {
    if (this.items.length >= this.max) return;
    this.items.push(this.create(level, code, message, options));
  }

  private create(
    level: Diagnostic["level"],
    code: string,
    message: string,
    options?: DiagnosticOptions,
  ): Diagnostic {
    return {
      code,
      level,
      message,
      file: this.currentFile(),
      span: options?.span ?? this.currentSpan(),
      ...(options?.macroSpan ? { macroSpan: options.macroSpan } : {}),
      ...(options?.hint ? { hint: options.hint } : {}),
      ...(options?.expansionChain ? { expansionChain: [...options.expansionChain] } : {}),
    };
  }
}
