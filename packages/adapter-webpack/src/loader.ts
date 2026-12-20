import { resolve } from "node:path";
import { loadAdapterConfig, compileAdapterFile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";

export interface WebpackLoaderOptions {
  configFile?: string;
}

interface WebpackLoaderContext {
  resourcePath: string;
  getOptions?: () => WebpackLoaderOptions;
  async?: () => ((error: Error | null, content?: string, map?: unknown) => void) | undefined;
  callback?: (error: Error | null, content?: string, map?: unknown) => void;
}

/** Webpack loader: compiles one already-transpiled JS module with JSMacro Core. */
export default async function jsmacroLoader(
  this: WebpackLoaderContext,
  source: string,
  inputMap?: unknown,
): Promise<string | undefined> {
  const finish = this.async?.() ?? undefined;
  const fail = (error: unknown): undefined => {
    const normalized = error instanceof Error ? error : new Error(String(error));
    if (finish) {
      finish(normalized);
      return undefined;
    }
    if (this.callback) {
      this.callback(normalized);
      return undefined;
    }
    throw normalized;
  };

  try {
    const options = this.getOptions?.() ?? {};
    const configPath = resolve(process.cwd(), options.configFile ?? "jsmacro.config.js");
    const { config, root } = await loadAdapterConfig(configPath);
    const absolute = this.resourcePath;
    let compiled;
    try {
      compiled = await compileAdapterFile({
        root,
        config,
        parser: createParserAdapter(),
        absolute,
        code: source,
      });
    } catch (error) {
      return fail(error);
    }
    const map = compiled.sourceMap ? JSON.parse(compiled.sourceMap) : (inputMap ?? null);
    if (finish) {
      finish(null, compiled.code, map);
      return undefined;
    }
    if (this.callback) {
      this.callback(null, compiled.code, map);
      return undefined;
    }
    return compiled.code;
  } catch (error) {
    if (finish || this.callback) {
      if (finish) finish(error instanceof Error ? error : new Error(String(error)));
      else this.callback?.(error instanceof Error ? error : new Error(String(error)));
      return undefined;
    }
    throw error;
  }
}

export { jsmacroLoader };
