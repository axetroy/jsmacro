<template>
  <div class="pg">
    <div class="pg-toolbar">
      <select v-model="example" @change="onExampleChange" class="pg-select" aria-label="Example">
        <option v-for="key in exampleKeys" :key="key" :value="key">{{ labels[key] }}</option>
      </select>
      <button class="pg-btn pg-btn-primary" @click="run" :disabled="busy" aria-label="Compile">
        {{ busy ? "Compiling..." : "Compile" }}
      </button>
      <button class="pg-btn" @click="reset" aria-label="Reset">Reset</button>
      <button class="pg-btn" @click="copyOutput" :disabled="!outputText" aria-label="Copy output">Copy output</button>
      <button class="pg-btn" @click="downloadOutput" :disabled="!outputText" aria-label="Download output">Download</button>
      <button class="pg-btn" @click="share" aria-label="Share link">Share</button>
      <span v-if="status" class="pg-status" :class="statusType">{{ status }}</span>
      <span class="pg-spacer"></span>
      <label class="pg-toggle">
        <input type="checkbox" v-model="autoCompile" />
        <span>Auto</span>
      </label>
      <button class="pg-icon-btn" @click="settingsOpen = !settingsOpen" title="Settings" aria-label="Settings">⚙</button>
      <button class="pg-icon-btn" @click="macroOpen = !macroOpen" title="Custom macro" aria-label="Custom macro">{ }</button>
    </div>

    <div v-if="settingsOpen" class="pg-settings">
      <label class="pg-field">
        <span>Mode</span>
        <select v-model="settings.mode" class="pg-select">
          <option value="development">development</option>
          <option value="production">production</option>
        </select>
      </label>
      <label class="pg-field"><span>Sourcemap</span><input type="checkbox" v-model="settings.sourcemap" /></label>
      <label class="pg-field"><span>Cache</span><input type="checkbox" v-model="settings.cache" /></label>
      <label class="pg-field">
        <span>Diagnostics</span>
        <select v-model="settings.diagFormat" class="pg-select">
          <option value="codeframe">codeframe</option>
          <option value="unix">unix</option>
          <option value="json">json</option>
        </select>
      </label>
    </div>

    <div v-if="macroOpen" class="pg-macro">
      <div class="pg-macro-head">
        <span>Custom macro (JS, must return a macro object)</span>
        <input v-model="macroName" class="pg-select" placeholder="name" aria-label="Macro name" />
        <button class="pg-btn" @click="registerMacro">Register</button>
        <span v-if="macroStatus" class="pg-status" :class="macroStatusType">{{ macroStatus }}</span>
      </div>
      <div ref="macroHost" class="pg-macro-editor"></div>
    </div>

    <div class="pg-panes">
      <div class="pg-pane">
        <div class="pg-pane-head">
          <span>Source</span>
          <span class="pg-lang">js</span>
        </div>
        <div ref="sourceHost" class="pg-editor-host"></div>
      </div>
      <div class="pg-pane">
        <div class="pg-pane-head">
          <div class="pg-tabs">
            <button v-for="t in tabs" :key="t" class="pg-tab" :class="{ active: activeTab === t }" @click="activeTab = t">
              {{ t }}
            </button>
          </div>
          <span class="pg-lang">js</span>
        </div>
        <div ref="outputHost" class="pg-editor-host"></div>
      </div>
    </div>

    <div v-if="diagnostics.length" class="pg-diags">
      <div class="pg-diags-head">Diagnostics ({{ diagnostics.length }})</div>
      <pre class="pg-diag" v-for="(d, i) in diagnostics" :key="i">{{ formatDiag(d) }}</pre>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from "vue";

const examples = {
  basic: "const value = 1;\nconsole.log(value);",
  json: 'import { json } from "jsmacro";\nconst cfg = json({ api: "x", timeout: 5000 });\nconsole.log(cfg);',
  match: 'import { match } from "jsmacro";\nconst status = "Ready";\nconst label = match(status, { Ready: () => "ready", Busy: () => "busy", default: () => "unknown" });\nconsole.log(label);',
  devOnly: 'import { devOnly } from "jsmacro";\nconst log = devOnly(() => console.log("debug info"));\nconsole.log("done", log);',
  prodOnly: 'import { prodOnly } from "jsmacro";\nconst endpoint = prodOnly(() => "https://api.example.com");\nconsole.log(endpoint);',
  htmlCss: 'import { html, css } from "jsmacro";\nconst title = "Hello";\nconst color = "red";\nconst view = html`<h1>${title}</h1>`;\nconst style = css`.card { color: ${color}; }`;\nconsole.log(view, style);',
  sql: 'import { sql } from "jsmacro";\nconst id = 42;\nconst query = sql`SELECT * FROM users WHERE id = ${id}`;\nconsole.log(query);',
  tagged: 'import { html } from "jsmacro";\nconst view = html`<div class="box">${"x"}</div>`;\nconsole.log(view);',
  glob: 'import { glob } from "jsmacro";\n// 注意：浏览器环境文件系统被 shim，返回 []\nconst files = glob("**/*.ts");\nconsole.log(files);',
  routes: 'import { routes } from "jsmacro";\n// 注意：浏览器环境文件系统被 shim\nconst r = routes("./pages");\nconsole.log(r);',
  registry: 'import { registry } from "jsmacro";\nconst r = registry();\nconsole.log(r);',
  custom: 'import { twice } from "jsmacro";\nconst x = twice(21);\nconsole.log(x);',
};

const labels = {
  basic: "Basic",
  json: "json",
  match: "match",
  devOnly: "devOnly",
  prodOnly: "prodOnly",
  htmlCss: "html + css",
  sql: "sql",
  tagged: "tagged template",
  glob: "glob (shimmed)",
  routes: "routes (shimmed)",
  registry: "registry",
  custom: "custom macro",
};

const exampleKeys = Object.keys(examples);

const source = ref(examples.basic);
const outputText = ref("");
const error = ref("");
const status = ref("");
const statusType = ref("");
const busy = ref(false);
const example = ref("basic");
const activeTab = ref("Output");
const tabs = ["Output", "Report"];
const diagnostics = ref([]);
const reportText = ref("");
const sourceMapText = ref("");
const settingsOpen = ref(false);
const macroOpen = ref(false);
const macroName = ref("twice");
const macroCode = ref("return defineMacro({\n  id: \"m/twice\",\n  kind: \"call\",\n  expand(ctx, input) {\n    const arg = input.arguments[0];\n    if (!arg) return ctx.diagnostics.error(\"M/001\", \"twice() 需要一个数字参数\", { span: input.span });\n    const r = ctx.evaluate(arg);\n    if (r.kind !== \"value\" || typeof r.value !== \"number\") return ctx.diagnostics.error(\"M/001\", \"参数必须是数字\", { span: input.span });\n    return ctx.ast.literal(r.value * 2);\n  },\n});");
const macroStatus = ref("");
const macroStatusType = ref("");
const autoCompile = ref(false);
const settings = ref({ mode: "development", sourcemap: false, cache: false, diagFormat: "codeframe" });

const customMacros = ref({});

const sourceHost = ref(null);
const outputHost = ref(null);
const macroHost = ref(null);
let sourceView = null;
let outputView = null;
let macroView = null;
let debounceTimer = null;

function isDark() {
  return document.documentElement.classList.contains("dark");
}

let monaco = null;

function getSource() {
  return sourceView ? sourceView.getValue() : source.value;
}

function setOutput(text) {
  if (outputView) outputView.setValue(text);
}

function setMacroDoc(text) {
  if (macroView) macroView.setValue(text);
}

function getMacroCode() {
  return macroView ? macroView.getValue() : macroCode.value;
}

async function initMonaco() {
  // dynamic load
  if (window.MonacoEnvironment == null) {
    window.MonacoEnvironment = {
      getWorker() {
        // Provide a no-op worker to avoid null errors; language services are limited.
        const blob = new Blob(["self.onmessage=function(){}"], { type: "application/javascript" });
        return new Worker(URL.createObjectURL(blob));
      },
    };
  }
  monaco = await import("monaco-editor");
  const sourceEl = document.createElement("div");
  sourceEl.style.height = "100%";
  sourceEl.style.width = "100%";
  document.body.appendChild(sourceEl);
  const outputEl = document.createElement("div");
  outputEl.style.height = "100%";
  outputEl.style.width = "100%";
  document.body.appendChild(outputEl);
  const macroEl = document.createElement("div");
  macroEl.style.height = "100%";
  macroEl.style.width = "100%";
  document.body.appendChild(macroEl);
  sourceView = monaco.editor.create(sourceEl, {
    value: source.value,
    language: "javascript",
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 13,
    readOnly: false,
  });
  sourceView.onDidChangeModelContent(() => {
    source.value = sourceView.getValue();
    if (autoCompile.value) scheduleRun();
  });
  outputView = monaco.editor.create(outputEl, {
    value: "",
    language: "javascript",
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 13,
    readOnly: true,
  });
  if (macroHost.value) {
    macroView = monaco.editor.create(macroEl, {
      value: macroCode.value,
      language: "javascript",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 12,
      readOnly: false,
    });
  }
  // Move editors into the component's containers.
  if (sourceHost.value) sourceHost.value.appendChild(sourceEl);
  if (outputHost.value) outputHost.value.appendChild(outputEl);
  if (macroHost.value) macroHost.value.appendChild(macroEl);

  // Adapt Monaco theme to VitePress dark/light mode.
  const applyTheme = () => {
    const dark = document.documentElement.classList.contains("dark");
    monaco.editor.setTheme(dark ? "vs-dark" : "vs");
  };
  applyTheme();
  const themeObserver = new MutationObserver(applyTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
}

function loadExample() {
  source.value = examples[example.value];
  if (sourceView) sourceView.setValue(source.value);
}

function onExampleChange() {
  loadExample();
  if (autoCompile.value) scheduleRun();
}

function formatDiag(d) {
  return (d.code ? d.code + " " : "") + (d.message || JSON.stringify(d));
}

async function run() {
  busy.value = true;
  error.value = "";
  status.value = "";
  outputText.value = "Compiling...";
  setOutput("Compiling...");
  reportText.value = "";
  diagnostics.value = [];
  const t0 = performance.now();
  try {
    const { compile } = await import("../../../packages/core/src/compiler/compiler");
    const { createParserAdapter } = await import("../../../packages/parser-estree/src/index");
    const { builtinMacros } = await import("../../../packages/macros/src/index");
    const { defineMacro } = await import("../../../packages/core/src/public");
    const twice = defineMacro({
      id: "m/twice",
      kind: "call",
      expand(ctx, input) {
        const argument = input.arguments[0];
        if (!argument) return ctx.diagnostics.error("M/001", "twice() 需要一个数字参数", { span: input.span });
        const result = ctx.evaluate(argument);
        if (result.kind !== "value" || typeof result.value !== "number") {
          return ctx.diagnostics.error("M/001", "twice() 的参数必须是数字字面量", { span: input.span });
        }
        return ctx.ast.literal(result.value * 2);
      },
    });
    const macros = { ...builtinMacros, twice, ...customMacros.value };
    // inject custom macros already registered
    const result = await compile({
      projectRoot: "/",
      config: {
        macros,
        cache: { enabled: settings.value.cache },
        sourcemap: settings.value.sourcemap,
        mode: settings.value.mode,
        diagnostics: { format: settings.value.diagFormat },
      },
      parser: createParserAdapter(),
      inputs: [{ path: "main.js", sourceId: "main.js", text: getSource() }],
    });
    const file = result.files[0];
    outputText.value = file?.code ?? "No output";
    if (activeTab.value === "Report") {
      setOutput(reportText.value + (sourceMapText.value ? "\n\n--- sourcemap ---\n" + sourceMapText.value : ""));
    } else {
      setOutput(outputText.value);
    }
    reportText.value = result.report ?? "";
    sourceMapText.value = file?.sourceMap ?? "";
    diagnostics.value = result.diagnostics ?? [];
    const dt = (performance.now() - t0).toFixed(0);
    status.value = "Done in " + dt + " ms";
    statusType.value = "ok";
    persist();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    outputText.value = "";
    setOutput("");
    status.value = "Failed";
    statusType.value = "fail";
  } finally {
    busy.value = false;
  }
}

function scheduleRun() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    if (autoCompile.value) run();
  }, 600);
}

function reset() {
  loadExample();
  outputText.value = "";
  setOutput("");
  reportText.value = "";
  sourceMapText.value = "";
  diagnostics.value = [];
  error.value = "";
  status.value = "";
}

async function copyOutput() {
  try {
    await navigator.clipboard.writeText(outputText.value);
    status.value = "Copied";
    statusType.value = "ok";
  } catch {
    status.value = "Copy failed";
    statusType.value = "fail";
  }
}

function downloadOutput() {
  const blob = new Blob([outputText.value], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "output.js";
  a.click();
  URL.revokeObjectURL(url);
}

function share() {
  try {
    const payload = btoa(unescape(encodeURIComponent(getSource())));
    const url = location.origin + location.pathname + "#" + payload;
    navigator.clipboard.writeText(url);
    status.value = "Link copied";
    statusType.value = "ok";
  } catch {
    status.value = "Share failed";
    statusType.value = "fail";
  }
}

function registerMacro() {
  macroStatus.value = "";
  try {
    const code = getMacroCode();
    const { defineMacro } = window.__jsmacro || {};
    // defineMacro is not globally available; load from core
    // We'll dynamically import inside
    (async () => {
      const { defineMacro } = await import("../../../packages/core/src/public");
      const fn = new Function("defineMacro", code);
      const macro = fn(defineMacro);
      if (!macro || !macro.id) throw new Error("Macro must have an id");
      const name = macroName.value || macro.id.split("/").pop();
      customMacros.value = { ...customMacros.value, [name]: macro };
      macroStatus.value = "Registered: " + name;
      macroStatusType.value = "ok";
    })();
  } catch (e) {
    macroStatus.value = e instanceof Error ? e.message : String(e);
    macroStatusType.value = "fail";
  }
}

function persist() {
  try {
    localStorage.setItem("jsmacro-pg-source", getSource());
    localStorage.setItem("jsmacro-pg-example", example.value);
    localStorage.setItem("jsmacro-pg-settings", JSON.stringify(settings.value));
  } catch {}
}

function restore() {
  // URL hash first
  if (location.hash && location.hash.length > 1) {
    try {
      const src = decodeURIComponent(escape(atob(location.hash.slice(1))));
      source.value = src;
      if (sourceView) sourceView.setValue(src);
      return;
    } catch {}
  }
  try {
    const s = localStorage.getItem("jsmacro-pg-source");
    if (s) {
      source.value = s;
      if (sourceView) sourceView.setValue(s);
    }
    const e = localStorage.getItem("jsmacro-pg-example");
    if (e && examples[e]) { example.value = e; }
    const st = localStorage.getItem("jsmacro-pg-settings");
    if (st) settings.value = { ...settings.value, ...JSON.parse(st) };
  } catch {}
}

onMounted(async () => {
  await new Promise((r) => setTimeout(r, 50));
  try {
    await initMonaco();
  } catch (e) {
    console.error("MONACO FAIL", e);
  }
  restore();
  run();
});

onBeforeUnmount(() => {
  sourceView?.dispose();
  outputView?.dispose();
  macroView?.dispose();
});

watch(macroOpen, async (open) => {
  if (open) {
    await new Promise((r) => setTimeout(r, 50));
    if (!macroView && macroHost.value) {
      const macroEl = document.createElement("div");
      macroEl.style.height = "100%";
      macroEl.style.width = "100%";
      document.body.appendChild(macroEl);
      const m = await import("monaco-editor");
      macroView = m.editor.create(macroEl, {
        value: getMacroCode(),
        language: "javascript",
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 12,
        readOnly: false,
      });
      macroHost.value.appendChild(macroEl);
    }
  }
});
watch(activeTab, (t) => {
  if (t === "Report") {
    setOutput(reportText.value + (sourceMapText.value ? "\n\n--- sourcemap ---\n" + sourceMapText.value : ""));
  } else {
    setOutput(outputText.value);
  }
});
watch(settings, () => { persist(); if (autoCompile.value) scheduleRun(); }, { deep: true });
watch(autoCompile, (v) => { if (v) run(); });
</script>

<style scoped>
.pg { border: 1px solid var(--vp-c-divider); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg-soft); }
.pg-toolbar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--vp-c-divider); background: var(--vp-c-bg); flex-wrap: wrap; }
.pg-select { padding: 6px 10px; border-radius: 6px; border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); color: var(--vp-c-text-1); font-size: 13px; }
.pg-btn { padding: 6px 12px; border-radius: 6px; border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); color: var(--vp-c-text-1); font-size: 13px; cursor: pointer; transition: opacity 0.15s; }
.pg-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.pg-btn-primary { border-color: var(--vp-button-brand-border); background: var(--vp-button-brand-bg); color: var(--vp-button-brand-text); }
.pg-status { font-size: 12px; padding: 2px 8px; border-radius: 999px; }
.pg-status.ok { color: var(--vp-c-green-1); background: var(--vp-c-green-soft); }
.pg-status.fail { color: var(--vp-c-red-1); background: var(--vp-c-red-soft); }
.pg-spacer { flex: 1; }
.pg-icon-btn { padding: 4px 8px; border-radius: 6px; border: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); cursor: pointer; font-size: 16px; }
.pg-toggle { display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--vp-c-text-2); }
.pg-settings, .pg-macro { display: flex; gap: 16px; padding: 10px 14px; border-bottom: 1px solid var(--vp-c-divider); background: var(--vp-c-bg); flex-wrap: wrap; align-items: center; }
.pg-macro { flex-direction: column; align-items: stretch; gap: 8px; }
.pg-macro-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pg-field { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--vp-c-text-2); }
.pg-panes { display: grid; grid-template-columns: 1fr 1fr; gap: 0; }
@media (max-width: 768px) { .pg-panes { grid-template-columns: 1fr; } }
.pg-pane { display: flex; flex-direction: column; min-width: 0; }
.pg-pane + .pg-pane { border-left: 1px solid var(--vp-c-divider); }
.pg-pane-head { display: flex; justify-content: space-between; align-items: center; padding: 8px 14px; font-size: 12px; font-weight: 600; color: var(--vp-c-text-2); background: var(--vp-c-bg); border-bottom: 1px solid var(--vp-c-divider); }
.pg-tabs { display: flex; gap: 4px; }
.pg-tab { padding: 2px 8px; border-radius: 4px; border: 1px solid transparent; background: transparent; color: var(--vp-c-text-2); font-size: 12px; cursor: pointer; }
.pg-tab.active { background: var(--vp-c-bg-soft); border-color: var(--vp-c-divider); color: var(--vp-c-text-1); }
.pg-lang { font-family: ui-monospace, monospace; font-size: 11px; opacity: 0.7; }
.pg-editor-host { height: 380px; border: 1px solid var(--vp-c-divider); }
.pg-diags { border-top: 1px solid var(--vp-c-divider); padding: 10px 14px; background: var(--vp-c-bg); }
.pg-diags-head { font-size: 12px; font-weight: 600; color: var(--vp-c-text-2); margin-bottom: 6px; }
.pg-diag { margin: 0 0 6px; padding: 8px; background: var(--vp-c-red-soft); color: var(--vp-c-red-1); font-size: 12px; white-space: pre-wrap; border-radius: 6px; }
.pg-macro-editor { height: 160px; border: 1px solid var(--vp-c-divider); }
</style>