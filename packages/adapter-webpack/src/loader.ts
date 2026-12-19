import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compile } from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import type { JSMacroConfig } from "@jsmacro/core";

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
  const fail = (error: unknown): never => {
    const normalized = error instanceof Error ? error : new Error(String(error));
    if (finish) {
      finish(normalized);
      return undefined as never;
    }
    if (this.callback) {
      this.callback(normalized);
      return undefined as never;
    }
    throw normalized;
  };

  try {
    const options = this.getOptions?.() ?? {};
    const configPath = resolve(process.cwd(), options.configFile ?? "jsmacro.config.js");
    const mod = (await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`)) as {
      default?: JSMacroConfig;
    };
    const config = mod.default ?? {};
    const root = dirname(configPath);
    const relativePath = relative(root, this.resourcePath).replace(/\\/g, "/");
    const result = await compile({
      projectRoot: root,
      config,
      parser: createParserAdapter(),
      inputs: [
        {
          path: relativePath || this.resourcePath,
          sourceId: this.resourcePath,
          text: source,
        },
      ],
    });
    const output = result.files[0];
    if (!output?.code || result.diagnostics.some((diagnostic) => diagnostic.level === "error")) {
      return fail(new Error(result.report || `JSMacro 编译失败: ${this.resourcePath}`));
    }
    const map = output.sourceMap ? JSON.parse(output.sourceMap) : (inputMap ?? null);
    if (finish) {
      finish(null, output.code, map);
      return undefined;
    }
    if (this.callback) {
      this.callback(null, output.code, map);
      return undefined;
    }
    return output.code;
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
