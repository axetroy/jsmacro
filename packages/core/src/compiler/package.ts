import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import semver from "semver";
import type {
  CompilerPlugin,
  DiagnosticAPI,
  KindHandler,
  MacroDefinition,
  MacrosConfig,
} from "../types/index.js";
import { loadModule } from "@jsmacro/runtime";

/** `package.json#jsmacro` manifest (package-spec.md §1). */
export interface JSMacroPackageManifest {
  entry?: string;
  exports?: Record<string, { kind: string; file: string; phase?: string }>;
  compat?: string;
  kinds?: Record<string, string>;
  plugin?: string;
  diagnosticPrefix?: string;
  dependencies?: { files?: string[]; env?: string[]; macros?: string[] };
}

export interface LoadedMacroPackage {
  packageName: string;
  version: string;
  /** Absolute directory of the macro package (where its package.json lives). */
  rootDir: string;
  /** Absolute path to the package.json containing the jsmacro manifest. */
  manifestPath: string;
  manifest: JSMacroPackageManifest;
  macros: MacrosConfig;
  kinds: KindHandler[];
  plugins: CompilerPlugin[];
  /** False when `compat` does not match the running Core version (JS0800). */
  compatible: boolean;
  /** Absolute module files loaded for this package (for registryHash closures). */
  moduleFiles: {
    macros: Record<string, string>;
    kinds: string[];
    plugins: string[];
  };
}

export interface LoadMacroPackageOptions {
  from?: string;
  coreVersion?: string;
  diagnostics?: DiagnosticAPI;
}

function toRequireBase(from?: string): string {
  const fallback = join(process.cwd(), "__jsmacro__.js");
  if (!from) return fallback;
  try {
    if (existsSync(from)) {
      const stat = statSync(from);
      if (stat.isDirectory()) return join(from, "package.json");
      return from;
    }
  } catch {
    // Fall through and treat `from` as a file path.
  }
  return from;
}

/**
 * Resolve the `package.json` path of an installed package using Node's
 * module resolution search paths (nested `node_modules` included).
 */
export function resolvePackageManifestPath(specifier: string, from?: string): string | undefined {
  const require = createRequire(toRequireBase(from));
  try {
    for (const dir of require.resolve.paths(specifier) ?? []) {
      const candidate = join(dir, ...specifier.split("/"), "package.json");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // Fall through to require.resolve.
  }
  try {
    return require.resolve(`${specifier}/package.json`);
  } catch {
    // Package exports may block ./package.json; fall back to the entry walk.
  }
  try {
    let directory = dirname(require.resolve(specifier));
    while (directory !== dirname(directory)) {
      const candidate = join(directory, "package.json");
      if (existsSync(candidate)) return candidate;
      directory = dirname(directory);
    }
  } catch {
    // Not resolvable.
  }
  return undefined;
}

function report(diagnostics: DiagnosticAPI | undefined, code: string, message: string): void {
  diagnostics?.report({
    code,
    level: "error",
    message,
    file: "<package>",
    span: { sourceId: "<package>", start: 0, end: 0, line: 1, column: 0 },
  });
}

/** Load a macro package from an explicit `package.json` path. */
export async function loadMacroPackageFromManifest(
  manifestPath: string,
  options: LoadMacroPackageOptions = {},
): Promise<LoadedMacroPackage> {
  const absolute = resolve(manifestPath);
  const rootDir = dirname(absolute);
  const pkg = JSON.parse(readFileSync(absolute, "utf8")) as {
    name?: string;
    version?: string;
    jsmacro?: JSMacroPackageManifest;
  };
  const manifest = pkg.jsmacro;
  if (!manifest) throw new Error(`宏包 "${pkg.name ?? rootDir}" 缺少 jsmacro 清单字段`);
  const packageName = pkg.name ?? basename(rootDir);
  const version = pkg.version ?? "0.0.0";

  let compatible = true;
  if (options.coreVersion && manifest.compat) {
    if (!semver.satisfies(options.coreVersion, manifest.compat)) {
      report(
        options.diagnostics,
        "JS0800",
        `宏包 "${packageName}" 要求 Core ${manifest.compat}，当前为 ${options.coreVersion}`,
      );
      compatible = false;
    }
  }
  if (!compatible) {
    return {
      packageName,
      version,
      rootDir,
      manifestPath: absolute,
      manifest,
      macros: {},
      kinds: [],
      plugins: [],
      compatible: false,
      moduleFiles: { macros: {}, kinds: [], plugins: [] },
    };
  }

  const macros: MacrosConfig = {};
  const moduleFiles: LoadedMacroPackage["moduleFiles"] = { macros: {}, kinds: [], plugins: [] };
  const resolveModuleFile = (file: string): string =>
    file.startsWith(".") || file.startsWith("/") || /^[a-z]+:/i.test(file)
      ? resolve(rootDir, file)
      : file;
  // Manifest-level dependencies apply to every exported macro; file paths are
  // relative to the macro package root (package-spec.md §1).
  const packageFiles = (manifest.dependencies?.files ?? []).map((file) =>
    resolve(rootDir, file).replace(/\\/g, "/"),
  );
  const packageEnv = manifest.dependencies?.env ?? [];
  const withManifestDependencies = (macro: MacroDefinition): MacroDefinition => {
    if (packageFiles.length === 0 && packageEnv.length === 0) return macro;
    return {
      ...macro,
      dependencies: {
        ...(macro.dependencies ?? {}),
        files: [...(macro.dependencies?.files ?? []), ...packageFiles],
        env: [...new Set([...(macro.dependencies?.env ?? []), ...packageEnv])],
      },
    };
  };
  for (const [name, definition] of Object.entries(manifest.exports ?? {})) {
    const mod = await loadModule(definition.file, absolute);
    const macro = (mod[name] ?? mod.default) as MacroDefinition | undefined;
    if (!macro || typeof macro.expand !== "function") {
      report(
        options.diagnostics,
        "JS0800",
        `宏包 "${packageName}" 的导出 "${name}" 不是合法宏定义`,
      );
      continue;
    }
    macros[name] = withManifestDependencies(macro);
    moduleFiles.macros[name] = resolveModuleFile(definition.file);
  }

  const kinds: KindHandler[] = [];
  for (const kindPath of Object.values(manifest.kinds ?? {})) {
    const mod = await loadModule(kindPath, absolute);
    const handler = (mod.default ?? mod) as KindHandler;
    if (handler && typeof handler.kind === "string") {
      kinds.push(handler);
      moduleFiles.kinds.push(resolveModuleFile(kindPath));
    }
  }

  const plugins: CompilerPlugin[] = [];
  if (manifest.plugin) {
    const mod = await loadModule(manifest.plugin, absolute);
    const plugin = (mod.default ?? mod) as CompilerPlugin;
    if (plugin && typeof plugin.name === "string") {
      plugins.push(plugin);
      moduleFiles.plugins.push(resolveModuleFile(manifest.plugin));
    }
  }

  return {
    packageName,
    version,
    rootDir,
    manifestPath: absolute,
    manifest,
    macros,
    kinds,
    plugins,
    compatible: true,
    moduleFiles,
  };
}

/** Load a macro package through its `jsmacro` manifest. */
export async function loadMacroPackage(
  specifier: string,
  options: LoadMacroPackageOptions = {},
): Promise<LoadedMacroPackage> {
  const manifestPath = resolvePackageManifestPath(specifier, options.from);
  if (!manifestPath) throw new Error(`找不到宏包 "${specifier}" 的 package.json`);
  return loadMacroPackageFromManifest(manifestPath, options);
}
