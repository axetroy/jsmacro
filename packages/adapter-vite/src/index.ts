import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile, matchGlob } from "@jsmacro/core";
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
    const mod = (await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`)) as {
      default?: JSMacroConfig;
    };
    loaded = { config: mod.default ?? {}, root: dirname(configPath) };
    return loaded;
  };

  const isIncluded = (id: string): boolean => {
    const path = id.split("?")[0]!;
    if (path.includes("node_modules")) return false;
    const relativePath = relative(process.cwd(), path).replace(/\\/g, "/");
    return include.some(
      (pattern) => matchGlob(pattern, path.replace(/\\/g, "/")) || matchGlob(pattern, relativePath),
    );
  };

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
