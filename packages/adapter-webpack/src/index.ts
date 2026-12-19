import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export { default as jsmacroLoader } from "./loader.js";
export type { WebpackLoaderOptions } from "./loader.js";

export interface WebpackJSMacroOptions {
  configFile?: string;
  /** Optional override for the loader module path (mainly for tests). */
  loaderPath?: string;
  /** Only transform resources matching this pattern; defaults to JS/JSX. */
  test?: RegExp;
}

interface LoaderItem {
  loader?: string;
  options?: unknown;
}

interface NormalModuleLike {
  resource?: string;
}

interface NormalModuleHooks {
  beforeLoaders?: {
    tap(name: string, fn: (loaders: LoaderItem[], module: NormalModuleLike) => void): void;
  };
}

interface WebpackCompiler {
  hooks: {
    compilation: { tap(name: string, fn: (compilation: unknown) => void): void };
  };
}

function defaultLoaderPath(): string {
  const require = createRequire(import.meta.url);
  for (const candidate of ["./loader.cjs", "./loader.js", "@jsmacro/adapter-webpack/loader"]) {
    try {
      return require.resolve(candidate);
    } catch {
      // Try the next candidate; the loader is emitted next to index.*.
    }
  }
  const here = fileURLToPath(import.meta.url);
  return resolve(dirname(here), "loader.cjs");
}

/** Webpack plugin: injects the JSMacro loader before the loaders of JS modules. */
export class JSMacroPlugin {
  constructor(private readonly options: WebpackJSMacroOptions = {}) {}

  apply(compiler: WebpackCompiler): void {
    const configFile = this.options.configFile ?? "jsmacro.config.js";
    const loaderPath = this.options.loaderPath ?? defaultLoaderPath();
    const test = this.options.test ?? /\.[cm]?jsx?($|\?)/;
    const require = createRequire(import.meta.url);
    let NormalModule:
      | {
          getCompilationHooks(compilation: unknown): NormalModuleHooks;
        }
      | undefined;
    try {
      NormalModule = (require("webpack") as { NormalModule?: typeof NormalModule }).NormalModule;
    } catch {
      // Without webpack installed, the plugin simply does nothing.
    }
    compiler.hooks.compilation.tap("JSMacroPlugin", (compilation) => {
      const hooks = NormalModule?.getCompilationHooks(compilation);
      if (!hooks?.beforeLoaders) return;
      hooks.beforeLoaders.tap("JSMacroPlugin", (loaders, module) => {
        const resource = module.resource;
        if (!resource || resource.includes("node_modules") || !test.test(resource)) return;
        if (loaders.some((item) => item.loader === loaderPath)) return;
        loaders.unshift({
          loader: loaderPath,
          options: { configFile },
        });
      });
    });
  }
}

export default JSMacroPlugin;
