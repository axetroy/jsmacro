import { resolve } from "node:path";
import { loadAdapterConfig, isAdapterIncluded, compileAdapterFile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import type { JSMacroConfig } from "@jsmacro/core";

export interface ViteJSMacroOptions {
  configFile?: string;
  include?: string[];
  hmr?: boolean;
}

interface ViteModuleGraph {
  idToModuleMap?: Map<string, unknown>;
  invalidateModule?: (module: unknown) => void;
  invalidateAll?: () => void;
}

interface ViteDevServer {
  moduleGraph?: ViteModuleGraph;
  watcher?: {
    add?: (path: string) => void;
    on?: (event: string, listener: (file: string) => void) => void;
  };
}

interface VitePlugin {
  name: string;
  enforce: "post";
  configResolved?: (config: { root?: string }) => void;
  configureServer?: (server: ViteDevServer) => void;
  handleHotUpdate?: (context: { file: string; server: ViteDevServer }) => unknown[] | undefined;
  transform(code: string, id: string): Promise<{ code: string; map: unknown } | null>;
}

function invalidateModules(server: ViteDevServer): unknown[] {
  const graph = server.moduleGraph;
  if (!graph) return [];
  if (graph.invalidateAll) {
    graph.invalidateAll();
    return graph.idToModuleMap ? [...graph.idToModuleMap.values()] : [];
  }
  const modules = graph.idToModuleMap ? [...graph.idToModuleMap.values()] : [];
  for (const module of modules) graph.invalidateModule?.(module);
  return modules;
}

/** Vite adapter. Only hands modules to Core; compilation semantics live in Core. */
export default function jsmacro(options: ViteJSMacroOptions = {}): VitePlugin {
  const configPath = resolve(options.configFile ?? "jsmacro.config.js");
  let loaded: { config: JSMacroConfig; root: string } | undefined;
  const include = options.include ?? ["**/*.{js,jsx,mjs,cjs}"];
  const hmr = options.hmr !== false;

  const invalidateConfig = (): void => {
    loaded = undefined;
  };

  const ensureConfig = async () => {
    if (loaded) return loaded;
    loaded = await loadAdapterConfig(configPath);
    return loaded;
  };

  const isIncluded = (id: string): boolean => isAdapterIncluded(id, include);

  return {
    name: "@jsmacro/adapter-vite",
    enforce: "post",
    configResolved(config) {
      // The configuration file directory remains the project root; a custom
      // Vite root does not move macro/config resolution.
      if (config.root) loaded = undefined;
    },
    configureServer(server) {
      if (!hmr) return;
      server.watcher?.add?.(configPath);
      server.watcher?.on?.("change", (file) => {
        if (resolve(file) === configPath) invalidateConfig();
      });
    },
    handleHotUpdate(context) {
      if (!hmr) return undefined;
      if (resolve(context.file) !== configPath) return undefined;
      invalidateConfig();
      return invalidateModules(context.server);
    },
    async transform(code, id) {
      if (!isIncluded(id)) return null;
      const { config, root } = await ensureConfig();
      const absolute = id.replace(/^file:\/\//, "").split("?")[0]!;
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
