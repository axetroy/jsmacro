export class AsyncLocalStorage<T> {
  private store: T | undefined;
  run<R>(store: T, callback: (...args: unknown[]) => R, ...args: unknown[]): R {
    const prev = this.store;
    this.store = store;
    try {
      return callback(...args);
    } finally {
      this.store = prev;
    }
  }
  getStore(): T | undefined {
    return this.store;
  }
}
