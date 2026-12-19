import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, matchGlob } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import type { JSMacroConfig } from "@jsmacro/core";

export interface RollupJSMacroOptions {
  configFile?: string;
  include?: string[];
}

interface RollupPluginContext {
  addWatchFile?: (id: string) => void;
}

interface RollupPlugin {
  name: string;
  buildStart?(this: RollupPluginContext): void;
  resolveId?(this: RollupPluginContext, source: string): Promise<string | null> | string | null;
  load?(this: RollupPluginContext, id: string): Promise<string | null> | string | null;
  transform(
    this: RollupPluginContext,
    code: string,
    id: string,
  ): Promise<{ code: string; map: unknown } | null>;
}

const VIRTUAL_ID = "\0jsmacro:virtual";

/** Rollup adapter; delegates all macro semantics to Core. */
export default function jsmacro(options: RollupJSMacroOptions = {}): RollupPlugin {
  const configPath = resolve(options.configFile ?? "jsmacro.config.js");
  let loaded: { config: JSMacroConfig; root: string } | undefined;
  const include = options.include ?? ["**/*.{js,jsx,mjs,cjs}"];

  const ensureConfig = async () => {
    if (loaded) return loaded;
    const mod = (await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`)) as {
      default?: JSMacroConfig;
    };
    loaded = { config: mod.default ?? {}, root: dirname(configPath) };
    return loaded;
  };

  const isMacroSource = (source: string, config: JSMacroConfig): boolean =>
    source === "jsmacro" || (config.aliases ?? []).includes(source);

  const isIncluded = (id: string): boolean => {
    const path = id.split("?")[0]!;
    if (path.includes("node_modules")) return false;
    const relativePath = relative(process.cwd(), path).replace(/\\/g, "/");
    return include.some(
      (pattern) => matchGlob(pattern, path.replace(/\\/g, "/")) || matchGlob(pattern, relativePath),
    );
  };

  return {
    name: "@jsmacro/adapter-rollup",
    buildStart() {
      // Watch rebuilds pick up config and macro module changes.
      loaded = undefined;
    },
    async resolveId(source) {
      if (source === VIRTUAL_ID) return source;
      const { config } = await ensureConfig();
      if (isMacroSource(source, config)) return VIRTUAL_ID;
      return null;
    },
    load(id) {
      if (id === VIRTUAL_ID) return "export {};";
      return null;
    },
    async transform(code, id) {
      if (id === VIRTUAL_ID || !isIncluded(id)) return null;
      this.addWatchFile?.(configPath);
      const { config, root } = await ensureConfig();
      const absolute = id.split("?")[0]!;
      const path = relative(root, absolute).replace(/\\/g, "/");
      const result = await compile({
        projectRoot: root,
        config,
        parser: createParserAdapter(),
        inputs: [{ path: path || absolute, sourceId: absolute, text: code }],
      });
      const output = result.files[0];
      if (!output?.code || result.diagnostics.some((diagnostic) => diagnostic.level === "error")) {
        throw new Error(result.report || `JSMacro 编译失败: ${path}`);
      }
      return {
        code: output.code,
        map: output.sourceMap ? JSON.parse(output.sourceMap) : null,
      };
    },
  };
}

export { jsmacro };
