/** The sole predicate for the synchronous fast path (ADR-020). */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === "function";
}

/**
 * Await only thenables. Synchronous values continue without a microtask.
 * Throws synchronously for sync throws and rejections from `then` getters.
 */
export async function resolveMaybe<T>(value: T | PromiseLike<T>): Promise<T> {
  return isThenable(value) ? await value : (value as T);
}
