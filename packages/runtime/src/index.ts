/**
 * Macro runtime: loads and executes macro modules directly in the current
 * Node process. No VM, no Worker, no capability gates and no resource limits
 * (ADR-015). Macro code never ships to the runtime bundle.
 */

export type MacroOutput = unknown;

/** Thrown when a macro throws or its promise rejects. */
export class MacroExecutionError extends Error {
  override readonly cause: unknown;
  readonly macroId: string;

  constructor(cause: unknown, macroId: string) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "MacroExecutionError";
    this.cause = cause;
    this.macroId = macroId;
  }
}

/** The sole predicate for the synchronous fast path (ADR-020). */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/** Invoke a macro lifecycle method, awaiting thenables only. */
export function callMacroLifecycle<T>(
  fn: (...args: any[]) => T | PromiseLike<T>,
  args: any[],
  macroId: string,
): T | Promise<T> {
  let raw: T | PromiseLike<T>;
  try {
    raw = fn(...args);
  } catch (error) {
    throw new MacroExecutionError(error, macroId);
  }
  if (isThenable(raw)) {
    return Promise.resolve(raw).catch((error) => {
      throw new MacroExecutionError(error, macroId);
    });
  }
  return raw as T;
}

/** Execute a macro's `expand` method in-process. */
export function runMacro(
  macro: { id?: string; kind?: string; expand: (...args: any[]) => any },
  ctx: unknown,
  input: unknown,
): MacroOutput | Promise<MacroOutput> {
  const id = macro.id ?? `macro(${macro.kind ?? "unknown"})`;
  return callMacroLifecycle(macro.expand, [ctx, input], id);
}

/** Load a macro/plugin module with Node's native module cache. */
export async function loadModule(
  specifier: string,
  from?: string,
): Promise<Record<string, unknown>> {
  const { pathToFileURL } = await import("node:url");
  const { createRequire } = await import("node:module");
  const require = createRequire(from ?? process.cwd() + "/__jsmacro__.js");
  let resolved: string;
  try {
    resolved = require.resolve(specifier);
  } catch {
    resolved = specifier;
  }
  const url =
    resolved.startsWith("file:") || /^[a-z]+:/i.test(resolved)
      ? resolved
      : pathToFileURL(resolved).href;
  const mod = (await import(url)) as Record<string, unknown>;
  return mod.default && typeof mod.default === "object"
    ? { ...(mod.default as Record<string, unknown>), ...mod }
    : mod;
}

export default { isThenable, callMacroLifecycle, runMacro, loadModule, MacroExecutionError };
