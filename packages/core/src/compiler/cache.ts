import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import type { DiagnosticAPI, MacroArtifact } from "../types/index.js";
import { hashValue, sha256 } from "../utils/hash.js";

export const CACHE_FORMAT_VERSION = 1;

/** File compilation cache key (caching.md §2). */
export interface FileCacheKey {
  filePath: string;
  sourceHash: string;
  configHash: string;
  registryHash: string;
  dependencies: { files: Record<string, string>; env: Record<string, string> };
  stateHash?: string;
  macroExtra?: Record<string, string>;
  version: number;
}

/** Cached compilation result (cache-serialization.md §2). */
export interface FileCacheEntry {
  version: number;
  filePath: string;
  outputHash: string;
  code: string;
  sourceMap?: string;
  artifacts?: MacroArtifact[];
}

/** Single-layer file compilation cache. */
export class FileCache {
  private readonly dir: string;

  constructor(
    dir: string,
    private readonly diagnostics: DiagnosticAPI,
    readonly enabled = true,
  ) {
    this.dir = resolvePath(dir);
  }

  private corrupt(keyHash: string, reason: string): void {
    const file = join(this.dir, "files", `${keyHash}.json`);
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      // Ignore deletion failures; a recompile still proceeds.
    }
    this.diagnostics.report({
      code: "JS0701",
      level: "warning",
      message: `缓存损坏，已重新编译 (${reason})`,
      file: "<cache>",
      span: { sourceId: "<cache>", start: 0, end: 0, line: 1, column: 0 },
    });
  }

  keyHash(key: FileCacheKey): string {
    return sha256(hashValue(key));
  }

  read(key: FileCacheKey): FileCacheEntry | undefined {
    if (!this.enabled) return undefined;
    const hash = this.keyHash(key);
    const file = join(this.dir, "files", `${hash}.json`);
    if (!existsSync(file)) return undefined;
    let entry: FileCacheEntry;
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      // Unreadable cache entries are skipped without reporting (cache-serialization.md §4.1).
      if (code === "EACCES" || code === "EPERM" || code === "EBUSY") return undefined;
      this.corrupt(hash, "文件读取失败");
      return undefined;
    }
    try {
      entry = JSON.parse(raw) as FileCacheEntry;
    } catch {
      this.corrupt(hash, "JSON 解析失败");
      return undefined;
    }
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.code !== "string" ||
      typeof entry.filePath !== "string" ||
      typeof entry.outputHash !== "string"
    ) {
      this.corrupt(hash, "缺少必需字段");
      return undefined;
    }
    if (entry.version !== CACHE_FORMAT_VERSION) {
      this.corrupt(hash, `版本不匹配 (${entry.version})`);
      return undefined;
    }
    if (sha256(entry.code) !== entry.outputHash) {
      this.corrupt(hash, "输出 hash 不匹配");
      return undefined;
    }
    return entry;
  }

  write(key: FileCacheKey, value: Omit<FileCacheEntry, "version" | "outputHash">): void {
    if (!this.enabled) return;
    const hash = this.keyHash(key);
    const folder = join(this.dir, "files");
    mkdirSync(folder, { recursive: true });
    const entry: FileCacheEntry = {
      ...value,
      version: CACHE_FORMAT_VERSION,
      filePath: key.filePath,
      outputHash: sha256(value.code),
    };
    writeFileSync(join(folder, `${hash}.json`), JSON.stringify(entry), "utf8");
  }
}
