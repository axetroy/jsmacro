import type {
  DiagnosticAPI,
  MacroMetadataAPI,
  MacroPhase,
  SharedStateAPI,
} from "../types/index.js";

/** Parse a state dependency declaration (`key` or `owner:key`). */
export function parseStateDependency(declaration: string): { owner?: string; key: string } {
  const colon = declaration.indexOf(":");
  if (colon === -1) return { key: declaration };
  return { owner: declaration.slice(0, colon), key: declaration.slice(colon + 1) };
}

/** Per-compilation shared state store. Keys are namespaced by macro id. */
export class SharedStateStore {
  private readonly store = new Map<string, unknown>();

  constructor(private readonly diagnostics: DiagnosticAPI) {}

  /** Initialize the macro's declared `state` values. */
  seed(macroId: string, initial: Record<string, unknown> | undefined): void {
    if (!initial) return;
    for (const [key, value] of Object.entries(initial)) {
      this.store.set(`${macroId}:${key}`, value);
    }
  }

  rawGet(fullKey: string): unknown {
    return this.store.get(fullKey);
  }

  rawHas(fullKey: string): boolean {
    return this.store.has(fullKey);
  }

  rawSet(fullKey: string, value: unknown): void {
    this.store.set(fullKey, value);
  }

  snapshot(): Readonly<Record<string, unknown>> {
    return Object.fromEntries(this.store);
  }

  /** Create a macro-facing view bound to one macro id and phase. */
  view(
    macroId: string,
    phase: MacroPhase,
    declared: readonly string[] = [],
    diagnosticsOverride?: DiagnosticAPI,
  ): SharedStateAPI {
    const declaredLocal = new Set(
      declared
        .filter((entry) => !parseStateDependency(entry).owner)
        .map((entry) => parseStateDependency(entry).key),
    );
    const store = this.store;
    const diagnostics = diagnosticsOverride ?? this.diagnostics;
    const resolveFullKey = (key: string, owner?: string) => `${owner ?? macroId}:${key}`;

    return {
      get<T>(key: string, owner?: string): T | undefined {
        const fullKey = resolveFullKey(key, owner);
        const has = store.has(fullKey);
        if (
          !has &&
          (owner === undefined ? declaredLocal.has(key) : declared.includes(`${owner}:${key}`))
        ) {
          return diagnostics.error("JS0104", `已声明的共享状态键 "${fullKey}" 缺失`, {
            hint: '确认 phase: "collect" 的 onProgramStart 已写入该键',
          });
        }
        return has ? (store.get(fullKey) as T) : undefined;
      },
      set<T>(key: string, value: T): void {
        if (phase !== "collect") {
          return diagnostics.error(
            "JS0103",
            `共享状态只能在 collect 阶段写入，当前阶段为 ${phase}`,
            { hint: '将写入移动到 phase: "collect" 宏的 onProgramStart' },
          );
        }
        store.set(resolveFullKey(key), value);
      },
      has(key: string, owner?: string): boolean {
        return store.has(resolveFullKey(key, owner));
      },
      delete(key: string, owner?: string): boolean {
        if (phase !== "collect") {
          return diagnostics.error(
            "JS0103",
            `共享状态只能在 collect 阶段删除，当前阶段为 ${phase}`,
          );
        }
        if (owner && owner !== macroId) return false;
        return store.delete(resolveFullKey(key));
      },
      phase,
    } as SharedStateAPI;
  }
}

/** Global, in-memory, session-scoped metadata table. */
export class MetadataStore implements MacroMetadataAPI {
  private readonly store = new Map<string, Map<number, unknown>>();

  constructor(private readonly defaultFileIndex = -1) {}

  private visibleEntries(key: string, _fileIndex: number): Map<number, unknown> | undefined {
    const entries = this.store.get(key);
    if (!entries) return undefined;
    return entries;
  }

  private latest(key: string, fileIndex: number): { index: number; value: unknown } | undefined {
    const entries = this.visibleEntries(key, fileIndex);
    if (!entries) return undefined;
    let result: { index: number; value: unknown } | undefined;
    for (const [index, value] of entries) {
      if (index <= fileIndex && (!result || index > result.index)) {
        result = { index, value };
      }
    }
    return result;
  }

  private hasVisible(key: string, fileIndex: number): boolean {
    return this.latest(key, fileIndex) !== undefined;
  }

  get<T = unknown>(key: string, fileIndex = this.defaultFileIndex): T | undefined {
    return this.latest(key, fileIndex)?.value as T | undefined;
  }

  set<T = unknown>(key: string, value: T, fileIndex = this.defaultFileIndex): void {
    let entries = this.store.get(key);
    if (!entries) {
      entries = new Map();
      this.store.set(key, entries);
    }
    entries.set(fileIndex, value);
  }

  has(key: string, fileIndex = this.defaultFileIndex): boolean {
    return this.latest(key, fileIndex) !== undefined;
  }

  delete(key: string, fileIndex = this.defaultFileIndex): boolean {
    const entries = this.store.get(key);
    if (!entries || !entries.has(fileIndex)) return false;
    entries.delete(fileIndex);
    if (entries.size === 0) this.store.delete(key);
    return true;
  }

  keys(fileIndex = this.defaultFileIndex): string[] {
    return [...this.store.keys()].filter((key) => this.latest(key, fileIndex) !== undefined);
  }

  snapshot(fileIndex = this.defaultFileIndex): Readonly<Record<string, unknown>> {
    const result: Record<string, unknown> = {};
    for (const key of this.store.keys()) {
      const latest = this.latest(key, fileIndex);
      if (latest !== undefined) result[key] = latest.value;
    }
    return result;
  }
}

/** Metadata view bound to one source file's position in the input order. */
export class ScopedMetadataStore implements MacroMetadataAPI {
  constructor(
    private readonly store: MetadataStore,
    private readonly fileIndex: number,
  ) {}

  get<T = unknown>(key: string): T | undefined {
    return this.store.get<T>(key, this.fileIndex);
  }

  set<T = unknown>(key: string, value: T): void {
    this.store.set(key, value, this.fileIndex);
  }

  has(key: string): boolean {
    return this.store.has(key, this.fileIndex);
  }

  delete(key: string): boolean {
    return this.store.delete(key, this.fileIndex);
  }

  keys(): string[] {
    return this.store.keys(this.fileIndex);
  }

  snapshot(): Readonly<Record<string, unknown>> {
    return this.store.snapshot(this.fileIndex);
  }
}
