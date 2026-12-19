import type { DiagnosticAPI } from "../types/index.js";
import { isThenable } from "../utils/thenable.js";

/** Outcome of a guarded plugin hook invocation. */
export type HookResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

function hookSpan(file: string) {
  return { sourceId: file, start: 0, end: 0, line: 1, column: 0 };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Invoke a plugin hook with fault isolation (plugin-isolation.md §3):
 * synchronous throws and promise rejections become `JS0900` and the hook is
 * skipped without aborting the build. Thenables are awaited; plain values take
 * the synchronous fast path (ADR-020).
 */
export async function invokeHook<T>(
  diagnostics: DiagnosticAPI,
  pluginName: string,
  hookName: string,
  fn: () => T | PromiseLike<T>,
  file = "<config>",
): Promise<HookResult<T>> {
  try {
    const raw = fn();
    const value = isThenable(raw) ? await raw : raw;
    return { ok: true, value: value as T };
  } catch (error) {
    diagnostics.report({
      code: "JS0900",
      level: "error",
      message: `插件 "${pluginName}" 的 ${hookName} 钩子失败: ${describe(error)}`,
      file,
      span: hookSpan(file),
      hint: "跳过该插件钩子；检查插件实现或捕获异常后自行降级",
    });
    return { ok: false, error };
  }
}
