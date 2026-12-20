import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import type { Diagnostic, DiagnosticAPI } from "../types/index.js";
import {
  loadMacroPackageFromManifest,
  resolvePackageManifestPath,
  type JSMacroPackageManifest,
  type LoadedMacroPackage,
} from "./package.js";

/** Diamond dependency handling strategy (package-dependency.md §3.2). */
export type PackageDependencyStrategy = "fail" | "highest" | "isolate";

/** A resolved dependency edge of a macro package. */
export interface ResolvedPackageDependency {
  name: string;
  range: string;
  /** Installed (and selected) version of the dependency. */
  version: string;
  rootDir: string;
  satisfied: boolean;
}

/** A loaded macro package after dependency resolution. */
export interface ResolvedMacroPackage extends LoadedMacroPackage {
  /** Unique `name@version` key used for dependency lookup. */
  key: string;
  dependencies: ResolvedPackageDependency[];
}

/** A diamond dependency conflict: one package required at multiple installed versions. */
export interface DiamondConflict {
  name: string;
  versions: string[];
  dependents: Array<{ package: string; version: string; dependencyVersion: string }>;
}

/** Options accepted by `resolveMacroPackages`. */
export interface ResolveMacroPackagesOptions {
  /** Project root or a `package.json` path used as resolution base. */
  from?: string;
  projectRoot?: string;
  coreVersion?: string;
  strategy?: PackageDependencyStrategy;
  diagnostics?: DiagnosticAPI;
  /** Check installed versions against the project lockfile (default true). */
  checkLockfile?: boolean;
}

/** Result of resolving macro packages and their dependency graph. */
export interface MacroPackageResolution {
  strategy: PackageDependencyStrategy;
  /** Packages in topological order (dependencies before dependents). */
  packages: ResolvedMacroPackage[];
  conflicts: DiamondConflict[];
  diagnostics: Diagnostic[];
  /** caller `name@version` → dependency package name → resolved version (for `ctx.invoke`). */
  dependencyVersions: Map<string, Map<string, string>>;
  lockfile: {
    path?: string;
    mismatches: Array<{ name: string; installed: string; locked: string[] }>;
  };
}

/** Minimal package shape accepted by the standalone diamond detector. */
export interface DiamondPackageInput {
  packageName: string;
  version: string;
  dependencies?: Array<{ name: string; version: string }>;
}

const PACKAGE_SPAN = { sourceId: "<packages>", start: 0, end: 0, line: 1, column: 0 };

/** Split `name@range` (scoped names supported) into package name and semver range. */
export function parseMacroDependency(specifier: string): { name: string; range: string } {
  const trimmed = specifier.trim();
  const index = trimmed.lastIndexOf("@");
  if (index > 0) {
    const range = trimmed.slice(index + 1).trim();
    return { name: trimmed.slice(0, index), range: range || "*" };
  }
  return { name: trimmed, range: "*" };
}

function normalizeProjectRoot(options: ResolveMacroPackagesOptions): string {
  if (options.projectRoot) return resolve(options.projectRoot);
  if (!options.from) return process.cwd();
  const from = resolve(options.from);
  try {
    if (existsSync(from) && statSync(from).isDirectory()) return from;
  } catch {
    // treat as file path
  }
  return dirname(from);
}

function normalizeFromFile(options: ResolveMacroPackagesOptions, projectRoot: string): string {
  if (!options.from) return join(projectRoot, "package.json");
  const from = resolve(options.from);
  try {
    if (existsSync(from) && statSync(from).isDirectory()) return join(from, "package.json");
    if (!existsSync(from) && !from.endsWith(".json")) return join(from, "package.json");
  } catch {
    // fall through
  }
  return from;
}

function readProjectIdentity(projectRoot: string): { package: string; version: string } {
  const manifest = join(projectRoot, "package.json");
  if (existsSync(manifest)) {
    try {
      const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
        name?: string;
        version?: string;
      };
      return {
        package: pkg.name ?? "<project>",
        version: pkg.version ?? "0.0.0",
      };
    } catch {
      // use defaults
    }
  }
  return { package: "<project>", version: "0.0.0" };
}

function compareVersions(a: string, b: string): number {
  const va = semver.valid(a);
  const vb = semver.valid(b);
  if (va && vb) return semver.compare(va, vb);
  if (va) return -1;
  if (vb) return 1;
  return a.localeCompare(b);
}

function pickHighestVersion(versions: readonly string[]): string {
  return [...versions].sort(compareVersions)[versions.length - 1]!;
}

/**
 * Standalone diamond detection over already-resolved package edges.
 * Versions are compared by installed version, not by semver range strings.
 */
export function detectDiamondDependency(
  packages: readonly DiamondPackageInput[],
): DiamondConflict[] {
  const groups = new Map<
    string,
    { versions: Set<string>; dependents: DiamondConflict["dependents"] }
  >();
  for (const pkg of packages) {
    for (const dependency of pkg.dependencies ?? []) {
      let group = groups.get(dependency.name);
      if (!group) {
        group = { versions: new Set(), dependents: [] };
        groups.set(dependency.name, group);
      }
      group.versions.add(dependency.version);
      if (
        !group.dependents.some(
          (item) =>
            item.package === pkg.packageName &&
            item.version === pkg.version &&
            item.dependencyVersion === dependency.version,
        )
      ) {
        group.dependents.push({
          package: pkg.packageName,
          version: pkg.version,
          dependencyVersion: dependency.version,
        });
      }
    }
  }
  const conflicts: DiamondConflict[] = [];
  for (const [name, group] of groups) {
    if (group.versions.size > 1) {
      conflicts.push({
        name,
        versions: [...group.versions].sort(compareVersions),
        dependents: group.dependents,
      });
    }
  }
  return conflicts;
}

interface GraphNode {
  loaded: LoadedMacroPackage;
  key: string;
  edges: Array<ResolvedPackageDependency & { targetKey: string }>;
  dependents: DiamondConflict["dependents"];
  blocked: boolean;
}

interface LoadedEdge {
  node?: GraphNode;
  name: string;
  range: string;
  satisfied: boolean;
}

function parsePnpmPackageKey(raw: string): { name: string; version: string } | undefined {
  let key = raw.trim().replace(/^\/+/, "");
  const paren = key.indexOf("(");
  if (paren !== -1) key = key.slice(0, paren);
  const at = key.lastIndexOf("@");
  if (at <= 0) return undefined;
  const name = key.slice(0, at);
  const version = key.slice(at + 1);
  if (!/^\d+\.\d+\.\d+/.test(version)) return undefined;
  return { name, version };
}

function addLockedVersion(
  map: Map<string, Set<string>>,
  name: string | undefined,
  version: string | undefined,
): void {
  if (!name || !version) return;
  const clean = version.split("(")[0]!.trim();
  if (!/^\d+\.\d+\.\d+/.test(clean)) return;
  let set = map.get(name);
  if (!set) {
    set = new Set();
    map.set(name, set);
  }
  set.add(clean);
}

function parsePackageLock(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let data: {
    packages?: Record<string, { version?: string }>;
    dependencies?: Record<string, unknown>;
  };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new Error("invalid lockfile JSON");
  }
  if (data.packages && typeof data.packages === "object") {
    const marker = "node_modules/";
    for (const [key, value] of Object.entries(data.packages)) {
      const index = key.lastIndexOf(marker);
      if (index === -1) continue;
      const name = key.slice(index + marker.length);
      addLockedVersion(out, name, value?.version);
    }
  }
  const walk = (deps: Record<string, unknown> | undefined): void => {
    if (!deps) return;
    for (const [name, raw] of Object.entries(deps)) {
      const entry = raw as { version?: string; dependencies?: Record<string, unknown> };
      addLockedVersion(out, name, entry?.version);
      walk(entry?.dependencies);
    }
  };
  walk(data.dependencies);
  return out;
}

function parsePnpmLock(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const keyMatch = /^\s{2,}['"]?(\/?[^:'"#][^'"]*?)['"]?:\s*$/.exec(line);
    if (!keyMatch) continue;
    const rawKey = keyMatch[1]!.trim();
    const parsed = parsePnpmPackageKey(rawKey);
    if (parsed) {
      addLockedVersion(out, parsed.name, parsed.version);
      continue;
    }
    const candidateName = rawKey;
    // Importer dependency entry: look ahead for `version: x.y.z`.
    for (let lookahead = index + 1; lookahead < Math.min(lines.length, index + 4); lookahead += 1) {
      const versionMatch = /^\s+version:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(lines[lookahead]!);
      if (versionMatch) {
        addLockedVersion(out, candidateName, versionMatch[1]);
        break;
      }
      if (/^\s{0,3}\S/.test(lines[lookahead]!)) break;
    }
  }
  return out;
}

function parseYarnLock(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let pending: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\S/.test(line) && line.trim().endsWith(":")) {
      const header = line.trim().slice(0, -1);
      pending = header
        .split(",")
        .map((part) => part.trim().replace(/^["']|["']$/g, ""))
        .map((entry) => {
          const at = entry.lastIndexOf("@");
          return at > 0 ? entry.slice(0, at) : entry;
        })
        .filter(Boolean);
      continue;
    }
    const versionMatch = /^\s+version\s+"([^"]+)"/.exec(line);
    if (versionMatch && pending.length > 0) {
      for (const name of pending) addLockedVersion(out, name, versionMatch[1]);
      pending = [];
    }
  }
  return out;
}

/** Read installed package versions recorded in the project's lockfile. */
export function readLockfileVersions(projectRoot: string): {
  lockfile?: string;
  versions: Map<string, Set<string>>;
} {
  const candidates: Array<{ file: string; parser: (text: string) => Map<string, Set<string>> }> = [
    { file: "package-lock.json", parser: parsePackageLock },
    { file: "npm-shrinkwrap.json", parser: parsePackageLock },
    { file: "pnpm-lock.yaml", parser: parsePnpmLock },
    { file: "yarn.lock", parser: parseYarnLock },
  ];
  for (const candidate of candidates) {
    const path = join(projectRoot, candidate.file);
    if (!existsSync(path)) continue;
    try {
      const text = readFileSync(path, "utf8");
      return { lockfile: path, versions: candidate.parser(text) };
    } catch {
      // ignore unreadable lockfile
    }
  }
  return { versions: new Map() };
}

/** Compare installed macro package versions against the project lockfile. */
export function checkMacroPackageLockfile(
  packages: ReadonlyArray<{ packageName: string; version: string }>,
  projectRoot: string,
): {
  lockfile?: string;
  mismatches: Array<{ name: string; installed: string; locked: string[] }>;
} {
  const { lockfile, versions } = readLockfileVersions(projectRoot);
  const mismatches: Array<{ name: string; installed: string; locked: string[] }> = [];
  if (!lockfile) return { mismatches };
  const seen = new Set<string>();
  for (const pkg of packages) {
    const key = `${pkg.packageName}@${pkg.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const locked = versions.get(pkg.packageName);
    if (!locked || locked.size === 0) continue;
    if (!locked.has(pkg.version)) {
      mismatches.push({
        name: pkg.packageName,
        installed: pkg.version,
        locked: [...locked].sort(),
      });
    }
  }
  return { lockfile, mismatches };
}

/**
 * Resolve macro packages, build the dependency graph, validate `compat` and
 * semver ranges, detect cycles (`JS0803`) and diamonds (`JS0802`), apply the
 * configured strategy and return packages in topological order.
 */
export async function resolveMacroPackages(
  specifiers: readonly string[],
  options: ResolveMacroPackagesOptions = {},
): Promise<MacroPackageResolution> {
  const strategy: PackageDependencyStrategy = options.strategy ?? "fail";
  const projectRoot = normalizeProjectRoot(options);
  const fromFile = normalizeFromFile(options, projectRoot);
  const project = readProjectIdentity(projectRoot);
  const diagnostics: Diagnostic[] = [];

  const report = (code: string, message: string, hint?: string): void => {
    const diagnostic: Diagnostic = {
      code,
      level: "error",
      message,
      file: "<packages>",
      span: PACKAGE_SPAN,
      ...(hint ? { hint } : {}),
    };
    diagnostics.push(diagnostic);
    options.diagnostics?.report(diagnostic);
  };

  const packageDiagnostics: DiagnosticAPI = {
    error(code, message, options) {
      const diagnostic: Diagnostic = {
        code,
        level: "error",
        message,
        file: "<package>",
        span: PACKAGE_SPAN,
        ...(options?.hint ? { hint: options.hint } : {}),
      };
      packageDiagnostics.report(diagnostic);
      throw new Error(message);
    },
    warn(code, message, options) {
      packageDiagnostics.report({
        code,
        level: "warning",
        message,
        file: "<package>",
        span: PACKAGE_SPAN,
        ...(options?.hint ? { hint: options.hint } : {}),
      });
    },
    info(code, message, options) {
      packageDiagnostics.report({
        code,
        level: "info",
        message,
        file: "<package>",
        span: PACKAGE_SPAN,
        ...(options?.hint ? { hint: options.hint } : {}),
      });
    },
    report(diagnostic) {
      diagnostics.push(diagnostic);
      options.diagnostics?.report(diagnostic);
    },
    list() {
      return diagnostics;
    },
    finish() {
      return diagnostics;
    },
  };

  const nodesByPath = new Map<string, GraphNode>();
  const firstByKey = new Map<string, GraphNode>();
  const visiting: GraphNode[] = [];
  const rootNodes: GraphNode[] = [];
  const reportedCycles = new Set<string>();

  const checkRange = (
    name: string,
    version: string,
    range: string,
    dependent: { package: string; version: string },
  ): boolean => {
    if (!range || range === "*" || range.startsWith("workspace:")) return true;
    if (!semver.validRange(range)) {
      report("JS0800", `宏包版本范围非法: "${name}@${range}"`);
      return false;
    }
    if (semver.satisfies(version, range)) return true;
    report(
      "JS0800",
      `宏包 "${dependent.package}@${dependent.version}" 依赖 "${name}@${range}"，但实际安装版本为 ${version}`,
      "升级或降级该宏包以满足声明的版本范围",
    );
    return false;
  };

  const loadEdge = async (
    rawSpec: string,
    from: string,
    dependent: { package: string; version: string },
  ): Promise<LoadedEdge> => {
    const { name, range } = parseMacroDependency(rawSpec);
    const manifestPath = resolvePackageManifestPath(name, from);
    if (!manifestPath) {
      report(
        "JS0800",
        `无法解析宏包 "${rawSpec}"${
          dependent.package === project.package
            ? ""
            : `（被 ${dependent.package}@${dependent.version} 依赖）`
        }`,
      );
      return { name, range, satisfied: false };
    }
    const activeIndex = visiting.findIndex((node) => node.loaded.manifestPath === manifestPath);
    if (activeIndex !== -1) {
      const chain = [...visiting.slice(activeIndex).map((node) => node.loaded.packageName), name];
      const chainKey = chain.join(" → ");
      if (!reportedCycles.has(chainKey)) {
        reportedCycles.add(chainKey);
        report("JS0803", `宏包循环依赖: ${chainKey}`, "检查宏包间依赖图，消除循环");
      }
      return { name, range, satisfied: false };
    }

    let node = nodesByPath.get(manifestPath);
    if (!node) {
      let loaded: LoadedMacroPackage;
      try {
        loaded = await loadMacroPackageFromManifest(manifestPath, {
          coreVersion: options.coreVersion ?? "1.0.0",
          diagnostics: packageDiagnostics,
        });
      } catch (error) {
        report(
          "JS0800",
          `加载宏包 "${name}" 失败: ${error instanceof Error ? error.message : String(error)}`,
        );
        return { name, range, satisfied: false };
      }
      node = {
        loaded,
        key: `${loaded.packageName}@${loaded.version}`,
        edges: [],
        dependents: [],
        blocked: !loaded.compatible,
      };
      nodesByPath.set(manifestPath, node);
      if (!firstByKey.has(node.key)) firstByKey.set(node.key, node);
      if (!node.blocked) {
        visiting.push(node);
        for (const dependencySpec of loaded.manifest.dependencies?.macros ?? []) {
          const edge = await loadEdge(dependencySpec, join(loaded.rootDir, "package.json"), {
            package: loaded.packageName,
            version: loaded.version,
          });
          if (edge.node && !edge.node.blocked) {
            node.edges.push({
              name: edge.node.loaded.packageName,
              range: edge.range,
              version: edge.node.loaded.version,
              rootDir: edge.node.loaded.rootDir,
              targetKey: edge.node.key,
              satisfied: edge.satisfied,
            });
          }
        }
        visiting.pop();
      }
    }

    if (node.blocked) return { node, name, range, satisfied: false };
    const satisfied = checkRange(name, node.loaded.version, range, dependent);
    node.dependents.push({
      package: dependent.package,
      version: dependent.version,
      dependencyVersion: node.loaded.version,
    });
    return { node, name, range, satisfied };
  };

  for (const specifier of specifiers) {
    if (!specifier.trim()) continue;
    const edge = await loadEdge(specifier, fromFile, {
      package: project.package,
      version: project.version,
    });
    if (edge.node && !edge.node.blocked) rootNodes.push(edge.node);
  }

  const allNodes = [...nodesByPath.values()];
  const versionGroups = new Map<
    string,
    Map<string, { node: GraphNode; dependents: DiamondConflict["dependents"] }>
  >();
  for (const node of allNodes) {
    if (node.blocked) continue;
    let byVersion = versionGroups.get(node.loaded.packageName);
    if (!byVersion) {
      byVersion = new Map();
      versionGroups.set(node.loaded.packageName, byVersion);
    }
    let entry = byVersion.get(node.loaded.version);
    if (!entry) {
      entry = { node, dependents: [] };
      byVersion.set(node.loaded.version, entry);
    }
    for (const dependent of node.dependents) {
      if (
        !entry.dependents.some(
          (item) =>
            item.package === dependent.package &&
            item.version === dependent.version &&
            item.dependencyVersion === dependent.dependencyVersion,
        )
      ) {
        entry.dependents.push(dependent);
      }
    }
  }

  const conflicts: DiamondConflict[] = [];
  for (const [name, byVersion] of versionGroups) {
    if (byVersion.size <= 1) continue;
    const versions = [...byVersion.keys()].sort(compareVersions);
    const dependents: DiamondConflict["dependents"] = [];
    for (const version of versions) dependents.push(...byVersion.get(version)!.dependents);
    conflicts.push({ name, versions, dependents });
  }
  conflicts.sort((a, b) => a.name.localeCompare(b.name));

  const conflictingNames = new Set(conflicts.map((conflict) => conflict.name));
  const selectedVersions = new Map<string, string>();
  const selectedByKey = new Map<string, GraphNode>();
  const selectedByName = new Map<string, GraphNode>();

  if (strategy === "isolate") {
    for (const node of allNodes) {
      if (node.blocked) continue;
      if (!selectedByKey.has(node.key)) selectedByKey.set(node.key, node);
    }
  } else {
    if (strategy === "fail") {
      for (const conflict of conflicts) {
        const lines = conflict.versions.map((version) => {
          const dependentsForVersion = conflict.dependents.filter(
            (dependent) => dependent.dependencyVersion === version,
          );
          const labels = [
            ...new Set(
              dependentsForVersion.map((dependent) => `${dependent.package}@${dependent.version}`),
            ),
          ];
          return `  版本 ${version} 被 ${labels.join("、")} 依赖`;
        });
        report(
          "JS0802",
          `钻石依赖冲突：宏包 ${conflict.name}\n${lines.join("\n")}`,
          `统一 ${conflict.name} 版本，或配置 packageDependencyStrategy: "isolate"`,
        );
      }
    } else {
      for (const conflict of conflicts) {
        selectedVersions.set(conflict.name, pickHighestVersion(conflict.versions));
      }
    }
    for (const node of allNodes) {
      if (node.blocked) continue;
      const name = node.loaded.packageName;
      if (conflictingNames.has(name)) {
        if (strategy === "fail") continue;
        if (selectedVersions.get(name) !== node.loaded.version) continue;
      }
      if (!selectedByKey.has(node.key)) selectedByKey.set(node.key, node);
    }
  }
  for (const node of selectedByKey.values()) {
    if (!selectedByName.has(node.loaded.packageName)) {
      selectedByName.set(node.loaded.packageName, node);
    }
  }

  const targetFor = (node: GraphNode): GraphNode | undefined => {
    if (strategy === "isolate") return selectedByKey.get(node.key);
    return selectedByName.get(node.loaded.packageName);
  };

  const orderedNodes: GraphNode[] = [];
  const visited = new Set<GraphNode>();
  const temp = new Set<GraphNode>();
  const visit = (node: GraphNode): void => {
    if (visited.has(node) || temp.has(node)) return;
    temp.add(node);
    for (const edge of node.edges) {
      const target = firstByKey.get(edge.targetKey);
      if (!target) continue;
      const selected = targetFor(target);
      if (selected) visit(selected);
    }
    temp.delete(node);
    visited.add(node);
    orderedNodes.push(node);
  };
  for (const root of rootNodes) {
    const selected = targetFor(root);
    if (selected) visit(selected);
  }
  for (const node of selectedByKey.values()) visit(node);

  const dependencyVersions = new Map<string, Map<string, string>>();
  for (const node of orderedNodes) {
    const deps = new Map<string, string>();
    for (const edge of node.edges) {
      const target = firstByKey.get(edge.targetKey);
      const selected = target ? targetFor(target) : undefined;
      if (selected) deps.set(selected.loaded.packageName, selected.loaded.version);
    }
    dependencyVersions.set(node.key, deps);
  }

  const packages: ResolvedMacroPackage[] = orderedNodes.map((node) => ({
    ...node.loaded,
    key: node.key,
    dependencies: node.edges.map((edge) => {
      const target = firstByKey.get(edge.targetKey);
      const selected = target ? targetFor(target) : undefined;
      return {
        name: edge.name,
        range: edge.range,
        version: selected?.loaded.version ?? edge.version,
        rootDir: selected?.loaded.rootDir ?? edge.rootDir,
        satisfied: edge.satisfied,
      };
    }),
  }));

  let lockfile: MacroPackageResolution["lockfile"] = { mismatches: [] };
  if (options.checkLockfile !== false) {
    const checked = checkMacroPackageLockfile(packages, projectRoot);
    lockfile = {
      ...(checked.lockfile ? { path: checked.lockfile } : {}),
      mismatches: checked.mismatches,
    };
    for (const mismatch of checked.mismatches) {
      report(
        "JS0800",
        `宏包 "${mismatch.name}" 安装版本 ${mismatch.installed} 与锁文件不一致（锁文件记录: ${mismatch.locked.join(", ")}）`,
        "更新锁文件或重新安装依赖以锁定宏包版本",
      );
    }
  }

  return {
    strategy,
    packages,
    conflicts,
    diagnostics,
    dependencyVersions,
    lockfile,
  };
}

/** Re-exported for convenience when defining macro package fixtures. */
export type { JSMacroPackageManifest, LoadedMacroPackage };
