import { resolve } from "node:path";
import { loadAdapterConfig, isAdapterIncluded, compileAdapterFile } from "@jsmacro/core";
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
    loaded = await loadAdapterConfig(configPath);
    return loaded;
  };

  const isMacroSource = (source: string, config: JSMacroConfig): boolean =>
    source === "jsmacro" || (config.aliases ?? []).includes(source);

  const isIncluded = (id: string): boolean => isAdapterIncluded(id, include);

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
      const compiled = await compileAdapterFile({
        root,
        config,
        parser: createParserAdapter(),
        absolute,
        code,
      });
      return {
        code: compiled.code,
        map: compiled.sourceMap ? JSON.parse(compiled.sourceMap) : null,
      };
    },
  };
}

export { jsmacro };
