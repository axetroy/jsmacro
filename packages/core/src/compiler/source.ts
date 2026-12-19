import { readFileSync, existsSync } from "node:fs";
import { resolve as resolvePath, relative } from "node:path";
import fg from "fast-glob";
import { SourceMapGenerator } from "source-map";
import type { SourceAPI, SourceFile, SourceMapBuilder, SourceSpan } from "../types/index.js";
import { sha256 } from "../utils/hash.js";

/** Create the compile-time read-only filesystem view for a macro call. */
export function createSourceAPI(projectRoot: string, currentFile: SourceFile): SourceAPI {
  const root = resolvePath(projectRoot);
  const safeResolve = (path: string) => resolvePath(root, path);

  return {
    projectRoot: root,
    currentFile,
    readFile(path: string): string | undefined {
      const target = safeResolve(path);
      if (!existsSync(target)) return undefined;
      try {
        return readFileSync(target, "utf8");
      } catch {
        return undefined;
      }
    },
    listFiles(glob: string): string[] {
      try {
        return fg
          .sync(glob, { cwd: root, onlyFiles: true, dot: false })
          .map((path) => relative(root, resolvePath(root, path)).replace(/\\/g, "/"))
          .sort();
      } catch {
        return [];
      }
    },
    fileHash(path: string): string | undefined {
      const content = this.readFile(path);
      return content === undefined ? undefined : sha256(content);
    },
  };
}

/** Source Map builder collecting generated→original mappings. */
export class SourceMapBuilderImpl implements SourceMapBuilder {
  private readonly generator: SourceMapGenerator;
  private readonly count = new Map<string, number>();

  constructor(readonly sourceId: string) {
    this.generator = new SourceMapGenerator({ file: sourceId });
  }

  addMapping(generated: { line: number; column: number }, original: SourceSpan): void {
    this.count.set(original.sourceId, (this.count.get(original.sourceId) ?? 0) + 1);
    this.generator.addMapping({
      generated: { line: Math.max(1, generated.line), column: Math.max(0, generated.column) },
      original: { line: Math.max(1, original.line), column: Math.max(0, original.column) },
      source: original.sourceId,
    });
  }

  mappingCount(): number {
    let total = 0;
    for (const value of this.count.values()) total += value;
    return total;
  }

  toJSON(): unknown {
    return this.generator.toJSON();
  }

  toString(): string {
    return this.generator.toString();
  }
}
