#!/usr/bin/env node
import { cac } from "cac";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import fg from "fast-glob";
import pc from "picocolors";
import {
  compile,
  createDebugClient,
  createDebugController,
  DebugProtocol,
  flattenMacrosConfig,
  startDebugServer,
} from "@jsmacro/core";
import { createParserAdapter } from "@jsmacro/parser-estree";
import type { DebugController, JSMacroConfig, RunningDebugServer } from "@jsmacro/core";

interface CliOptions {
  config?: string;
  outDir?: string;
  in?: string;
  mode?: string;
  noCache?: boolean;
  cache?: boolean;
  expand?: string | boolean;
  explainMacros?: boolean;
  traceMacros?: boolean;
  diagnosticsFormat?: "codeframe" | "json" | "unix";
  resume?: boolean;
  checkpoint?: string;
  debug?: boolean;
  debugLevel?: string;
  debugServer?: boolean;
  debugPort?: string | number;
  macroPackages?: string;
  // jsmacro debug client options
  host?: string;
  port?: string | number;
  setBreakpoint?: string;
  macroId?: string;
  condition?: string;
  type?: string;
  clearBreakpoint?: string;
  getBreakpoints?: boolean;
  startDebug?: boolean;
  pause?: boolean;
  stepOver?: boolean;
  stepInto?: boolean;
  stepOut?: boolean;
  getStack?: boolean;
  getVariables?: boolean;
  scopeId?: string;
  getSourceMap?: string;
  getSourcemap?: string;
  evaluate?: string;
  json?: boolean;
}

interface Checkpoint {
  version: string;
  timestamp: string;
  completedFiles: string[];
  failedFiles: string[];
  pendingFiles: string[];
  cacheHashes: Record<string, string>;
  macroRegistry: Record<string, string>;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

const cli = cac("jsmacro");

async function loadConfig(configPath: string): Promise<{ config: JSMacroConfig; root: string }> {
  const absolute = resolve(configPath);
  if (!existsSync(absolute)) throw new Error(`配置文件不存在: ${absolute}`);
  const mod = (await import(`${pathToFileURL(absolute).href}?t=${Date.now()}`)) as {
    default?: JSMacroConfig;
  };
  const config = mod.default;
  if (!config || typeof config !== "object")
    throw new Error("配置文件必须 default export 一个配置对象");
  return { config, root: dirname(absolute) };
}

function gatherInputs(
  root: string,
  options: CliOptions,
  config: JSMacroConfig,
  positional: string[] = [],
): string[] {
  if (positional.length > 0)
    return positional.map((path) => relative(root, resolve(root, path)).replace(/\\/g, "/"));
  if (options.in) {
    const inputDir = options.in;
    return fg
      .sync("**/*.{js,jsx,mjs,cjs}", { cwd: resolve(root, inputDir), dot: false })
      .map((path) => relative(root, resolve(root, inputDir, path)).replace(/\\/g, "/"))
      .sort();
  }
  if (config.input?.length) {
    return fg.sync(config.input, { cwd: root, dot: false }).sort();
  }
  return fg.sync("src/**/*.{js,jsx,mjs,cjs}", { cwd: root, dot: false }).sort();
}

function readCheckpoint(path: string): Checkpoint | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Checkpoint>;
    if (!parsed || typeof parsed !== "object") return undefined;
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const records = (value: unknown): Record<string, string> => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    };
    return {
      version: typeof parsed.version === "string" ? parsed.version : "1.0.0",
      timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : new Date().toISOString(),
      completedFiles: strings(parsed.completedFiles),
      failedFiles: strings(parsed.failedFiles),
      pendingFiles: strings(parsed.pendingFiles),
      cacheHashes: records(parsed.cacheHashes),
      macroRegistry: records(parsed.macroRegistry),
    };
  } catch {
    return undefined;
  }
}

function writeCheckpoint(path: string, checkpoint: Checkpoint): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(checkpoint, null, 2), "utf8");
}

function macroRegistrySnapshot(config: JSMacroConfig): Record<string, string> {
  return Object.fromEntries(
    flattenMacrosConfig(config.macros).map(({ exportName, definition }) => [
      exportName,
      `sha256:${sha256Text(definition.expand.toString())}`,
    ]),
  );
}

async function run(
  command: "build" | "check",
  positional: string[],
  options: CliOptions,
): Promise<number> {
  const configPath = options.config ?? "jsmacro.config.js";
  let loaded: { config: JSMacroConfig; root: string };
  try {
    loaded = await loadConfig(configPath);
  } catch (error) {
    console.error(pc.red(`配置错误: ${error instanceof Error ? error.message : String(error)}`));
    return 2;
  }
  const { config, root } = loaded;
  if (options.mode) config.mode = options.mode;
  const noCache = options.noCache === true || options.cache === false;
  if (noCache) config.cache = { ...config.cache, enabled: false };
  if (options.diagnosticsFormat) {
    config.diagnostics = { ...config.diagnostics, format: options.diagnosticsFormat };
  }
  if (options.macroPackages) {
    config.macroPackages = options.macroPackages
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (options.debug || options.debugServer) {
    config.debug = {
      ...config.debug,
      enabled: true,
      ...(options.debugLevel ? { level: options.debugLevel as "normal" | "detailed" } : {}),
    };
  }

  const checkpointEnabled =
    command === "build" && (options.resume === true || options.checkpoint !== undefined);
  const checkpointPath = options.checkpoint
    ? resolve(root, options.checkpoint)
    : resolve(root, ".jsmacro/checkpoint.json");
  const previousCheckpoint =
    options.resume || options.checkpoint ? readCheckpoint(checkpointPath) : undefined;
  const allInputs = gatherInputs(root, options, config, positional);
  const inputs = allInputs;
  const inputTexts = new Map<string, string>();
  let inputReadFailed = false;
  for (const path of allInputs) {
    try {
      inputTexts.set(path, readFileSync(resolve(root, path), "utf8"));
    } catch (error) {
      inputReadFailed = true;
      console.error(
        pc.red(
          `JS0206 文件读取失败: ${path}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
  }
  const initialCompleted = new Set(previousCheckpoint?.completedFiles ?? []);
  const initialFailed = new Set(previousCheckpoint?.failedFiles ?? []);
  let checkpointState: Checkpoint | undefined;
  if (checkpointEnabled) {
    const cacheHashes: Record<string, string> = { ...(previousCheckpoint?.cacheHashes ?? {}) };
    for (const path of initialCompleted) {
      const text = inputTexts.get(path);
      if (text !== undefined && cacheHashes[path] === undefined)
        cacheHashes[path] = sha256Text(text);
    }
    checkpointState = {
      version: "1.0.0",
      timestamp: new Date().toISOString(),
      completedFiles: [...initialCompleted],
      failedFiles: [...initialFailed],
      pendingFiles: allInputs.filter((path) => !initialCompleted.has(path)),
      cacheHashes,
      macroRegistry: macroRegistrySnapshot(config),
    };
  }
  let checkpointWriteError = false;
  const persistCheckpoint = (): void => {
    if (!checkpointState) return;
    try {
      writeCheckpoint(checkpointPath, checkpointState);
    } catch (error) {
      if (!checkpointWriteError) {
        checkpointWriteError = true;
        console.error(
          pc.red(
            `JS0206 检查点写入失败: ${checkpointPath}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
      }
    }
  };
  const onFileComplete = (summary: { path: string; failed: boolean; cacheHit: boolean }): void => {
    if (!checkpointState) return;
    const completed = new Set(checkpointState.completedFiles);
    const failed = new Set(checkpointState.failedFiles);
    if (summary.failed) {
      completed.delete(summary.path);
      failed.add(summary.path);
    } else {
      failed.delete(summary.path);
      completed.add(summary.path);
      const text = inputTexts.get(summary.path);
      if (text !== undefined) checkpointState.cacheHashes[summary.path] = sha256Text(text);
    }
    checkpointState.completedFiles = [...completed];
    checkpointState.failedFiles = [...failed];
    checkpointState.pendingFiles = allInputs.filter(
      (path) => !completed.has(path) && !failed.has(path),
    );
    checkpointState.timestamp = new Date().toISOString();
    persistCheckpoint();
  };

  let debugController: DebugController | undefined;
  let debugProtocol: DebugProtocol | undefined;
  let debugServer: RunningDebugServer | undefined;
  if (config.debug?.enabled) {
    debugController = createDebugController({
      ...config.debug,
      pauseOnStart: Boolean(options.debugServer),
    });
  }
  if (options.debugServer && debugController) {
    debugProtocol = new DebugProtocol(debugController);
    try {
      debugServer = await startDebugServer(debugProtocol, {
        port: Number(options.debugPort ?? 9229),
      });
    } catch (error) {
      console.error(
        pc.red(`无法启动调试服务器: ${error instanceof Error ? error.message : String(error)}`),
      );
      return 2;
    }
    console.error(
      pc.cyan(`JSMacro 调试服务器已启动: ${debugServer.url} (WebSocket: ${debugServer.wsUrl})`),
    );
  }

  try {
    let result;
    try {
      result = await compile({
        projectRoot: root,
        config,
        parser: createParserAdapter(),
        inputs: inputs
          .filter((path) => inputTexts.has(path))
          .map((path) => ({
            path,
            sourceId: path,
            text: inputTexts.get(path)!,
          })),
        noCache,
        diagnosticsFormat: options.diagnosticsFormat ?? config.diagnostics?.format ?? "codeframe",
        configFile: configPath,
        ...(debugController ? { debug: debugController } : {}),
        ...(config.macroPackages ? { macroPackages: config.macroPackages } : {}),
        ...(checkpointState ? { onFileComplete } : {}),
      });
    } finally {
      if (debugServer) await debugServer.close();
      debugProtocol?.dispose();
    }

    if (result.report) console.log(result.report);

    if (options.explainMacros) {
      console.log("已注册宏:");
      for (const entry of flattenMacrosConfig(config.macros)) {
        console.log(
          `  ${entry.exportName} → ${entry.definition.id ?? `${config.mode ?? "production"}/${entry.exportName}`} (kind: ${entry.definition.kind}, phase: ${entry.definition.phase ?? "transform"})`,
        );
      }
    }
    if (options.traceMacros) {
      console.log(
        `追踪: ${result.trace.files} 文件, ${result.trace.executed} 次宏展开, ${result.trace.cacheHits} 次缓存命中`,
      );
      for (const entry of result.trace.entries) {
        if (entry.cacheHit) {
          console.log(`  [cache] ${entry.file}`);
        } else {
          const chain = entry.chain?.length ? ` chain=${entry.chain.join(">")}` : "";
          console.log(
            `  [macro] ${entry.macroId} ${entry.file}:${entry.line ?? 1}:${entry.column ?? 0} ${entry.durationMs ?? 0}ms hash=${entry.outputHash ?? "-"}${entry.nonStatic ? " (non-static)" : ""}${chain}`,
          );
        }
      }
    }
    if (typeof options.expand === "string" || options.expand === true) {
      const target = typeof options.expand === "string" ? options.expand : result.files[0]?.path;
      const file = result.files.find(
        (item) => item.path === target || item.path.endsWith(target ?? ""),
      );
      if (file?.code) console.log(file.code);
      else console.error(pc.yellow(`未找到可展开的文件: ${target ?? "(无输入)"}`));
    }

    const errors = result.diagnostics.filter((diagnostic) => diagnostic.level === "error");
    let fsWriteFailed = false;
    const reportFsError = (target: string, error: unknown): void => {
      fsWriteFailed = true;
      console.error(
        pc.red(
          `JS0206 产物写入失败: ${target}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    };
    if (command === "build") {
      const outDir = resolve(root, options.outDir ?? "dist");
      try {
        mkdirSync(outDir, { recursive: true });
      } catch (error) {
        reportFsError(outDir, error);
      }
      for (const file of result.files) {
        if (!file.code) continue;
        const target = join(outDir, file.path.replace(/\.[cm]?[jt]sx?$/, ".js"));
        try {
          mkdirSync(dirname(target), { recursive: true });
          let code = file.code;
          if (file.sourceMap && config.sourcemap !== false) {
            const mapName = `${basename(target)}.map`;
            writeFileSync(join(dirname(target), mapName), file.sourceMap, "utf8");
            code += `\n//# sourceMappingURL=${mapName}\n`;
          }
          writeFileSync(target, code, "utf8");
        } catch (error) {
          reportFsError(target, error);
        }
      }
      for (const artifact of result.artifacts) {
        const target = join(outDir, artifact.path);
        try {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, artifact.content, "utf8");
        } catch (error) {
          reportFsError(target, error);
        }
      }
    }

    if (checkpointState && command === "build") {
      checkpointState.failedFiles = result.files
        .filter((file) => file.failed)
        .map((file) => file.path);
      checkpointState.pendingFiles = [];
      checkpointState.timestamp = new Date().toISOString();
      if (errors.length === 0 && !fsWriteFailed) {
        if (existsSync(checkpointPath)) {
          try {
            unlinkSync(checkpointPath);
          } catch {
            // A leftover checkpoint is harmless after a successful build.
          }
        }
      } else {
        persistCheckpoint();
      }
    }

    const hasRuntimeError = errors.some((diagnostic) => diagnostic.code === "JS0102");
    if (errors.length > 0) return hasRuntimeError ? 3 : 1;
    return fsWriteFailed || checkpointWriteError || inputReadFailed ? 1 : 0;
  } catch (error) {
    console.error(
      pc.red(
        `内部错误: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      ),
    );
    return 4;
  }
}

cli
  .command("build [files...]", "编译并输出标准 JS")
  .option("--config <path>", "配置文件路径")
  .option("--outDir <dir>", "输出目录")
  .option("--in <dir>", "输入目录（已转译的 JS）")
  .option("--mode <mode>", "构建模式")
  .option("--no-cache", "禁用文件编译缓存")
  .option("--diagnostics-format <format>", "诊断格式 codeframe|json|unix")
  .option("--resume", "从检查点恢复")
  .option("--checkpoint <path>", "检查点路径")
  .option("--debug", "启用调试模式")
  .option("--debug-level <level>", "调试级别 normal|detailed")
  .option("--debug-server", "启动调试服务器（暂停直到调试器发出控制命令）")
  .option("--debug-port <port>", "调试服务器端口，默认 9229")
  .option("--macro-packages <list>", "逗号分隔的宏包列表（启用依赖解析）")
  .action((files: string[] | undefined, options: CliOptions) => {
    void run("build", files ?? [], options).then((code) => {
      process.exitCode = code;
    });
  });

cli
  .command("check [files...]", "仅展开与诊断，不输出产物")
  .option("--config <path>", "配置文件路径")
  .option("--no-cache", "禁用文件编译缓存")
  .option("--diagnostics-format <format>", "诊断格式 codeframe|json|unix")
  .option("--expand [file]", "输出宏展开后的中间代码")
  .option("--explain-macros", "列出宏注册结果")
  .option("--trace-macros", "显示宏调用与缓存命中")
  .action((files: string[] | undefined, options: CliOptions) => {
    void run("check", files ?? [], options).then((code) => {
      process.exitCode = code;
    });
  });

cli
  .command("[files...]", "默认执行 check（可配合调试开关）")
  .option("--config <path>", "配置文件路径")
  .option("--expand [file]", "输出宏展开后的中间代码")
  .option("--explain-macros", "列出宏注册结果")
  .option("--trace-macros", "显示宏调用与缓存命中")
  .option("--no-cache", "禁用文件编译缓存")
  .option("--diagnostics-format <format>", "诊断格式 codeframe|json|unix")
  .action((files: string[] | undefined, options: CliOptions) => {
    void run("check", files ?? [], options).then((code) => {
      process.exitCode = code;
    });
  });

cli
  .command("debug", "连接调试服务器（jsmacro debug --port 9229）")
  .option("--host <host>", "调试服务器主机", { default: "127.0.0.1" })
  .option("--port <port>", "调试服务器端口", { default: 9229 })
  .option("--set-breakpoint <location>", "设置断点 file:line[:column]")
  .option("--macro-id <id>", "断点限定宏 ID")
  .option("--condition <expression>", "条件断点表达式")
  .option("--type <type>", "断点类型 macroCall|macroExpanded")
  .option("--clear-breakpoint <id>", "清除断点")
  .option("--get-breakpoints", "获取所有断点")
  .option("--start-debug", "通知调试服务器启动调试构建")
  .option("--pause", "暂停宏展开")
  .option("--resume", "恢复宏展开")
  .option("--step-over", "单步越过（下一个宏调用）")
  .option("--step-into", "单步进入（宏内部）")
  .option("--step-out", "单步退出（当前宏）")
  .option("--get-stack", "获取宏调用栈")
  .option("--get-variables", "获取当前宏作用域变量")
  .option("--scope-id <id>", "作用域 ID（配合 --get-variables）")
  .option("--get-source-map <location>", "Source Map 回跳 file:line[:column]")
  .option("--evaluate <expression>", "在当前宏上下文求值表达式")
  .option("--json", "以紧凑 JSON 输出")
  .action((options: CliOptions) => {
    void runDebug(options).then((code) => {
      process.exitCode = code;
    });
  });

function parseLocation(value: string): { file: string; line: number; column?: number } {
  const match = /^(.+?):(\d+)(?::(\d+))?$/.exec(value.trim());
  if (!match) throw new Error(`非法位置 "${value}"，应为 file:line[:column]`);
  const file = match[1]!;
  const line = Number(match[2]);
  const parsed: { file: string; line: number; column?: number } = { file, line };
  if (match[3] !== undefined) parsed.column = Number(match[3]);
  return parsed;
}

async function runDebug(options: CliOptions): Promise<number> {
  const client = createDebugClient({
    host: options.host ?? "127.0.0.1",
    port: Number(options.port ?? 9229),
  });
  try {
    let result: unknown;
    if (options.setBreakpoint) {
      const location = parseLocation(options.setBreakpoint);
      const params: Record<string, unknown> = {
        file: location.file,
        line: location.line,
      };
      if (location.column !== undefined) params.column = location.column;
      if (options.macroId) params.macroId = options.macroId;
      if (options.condition) params.condition = options.condition;
      if (options.type === "macroCall" || options.type === "macroExpanded") {
        params.type = options.type;
      }
      result = await client.request("jsmacro/setBreakpoint", params);
    } else if (options.clearBreakpoint) {
      result = await client.request("jsmacro/clearBreakpoint", {
        breakpointId: options.clearBreakpoint,
      });
    } else if (options.getBreakpoints) {
      result = await client.request("jsmacro/getBreakpoints");
    } else if (options.startDebug) {
      result = await client.request("jsmacro/startDebug", {});
    } else if (options.pause) {
      result = await client.request("jsmacro/pause");
    } else if (options.resume) {
      result = await client.request("jsmacro/resume");
    } else if (options.stepOver) {
      result = await client.request("jsmacro/stepOver");
    } else if (options.stepInto) {
      result = await client.request("jsmacro/stepInto");
    } else if (options.stepOut) {
      result = await client.request("jsmacro/stepOut");
    } else if (options.getStack) {
      result = await client.request("jsmacro/getStack");
    } else if (options.getVariables) {
      result = await client.request("jsmacro/getVariables", {
        ...(options.scopeId ? { scopeId: options.scopeId } : {}),
      });
    } else if (options.getSourceMap || options.getSourcemap) {
      const location = parseLocation(options.getSourceMap ?? options.getSourcemap!);
      result = await client.request("jsmacro/getSourceMap", {
        file: location.file,
        line: location.line,
        ...(location.column !== undefined ? { column: location.column } : {}),
      });
    } else if (options.evaluate) {
      result = await client.request("jsmacro/evaluate", {
        expression: options.evaluate,
        ...(options.scopeId ? { scopeId: options.scopeId } : {}),
      });
    } else {
      result = await client.request("jsmacro/getBreakpoints");
    }
    console.log(JSON.stringify(result, null, options.json ? 0 : 2));
    return 0;
  } catch (error) {
    console.error(pc.red(error instanceof Error ? error.message : String(error)));
    return 2;
  }
}

cli.help();
cli.version("1.0.0");
cli.parse();
