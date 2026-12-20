<template>
  <div class="pg">
    <div class="pg-toolbar">
      <select v-model="example" @change="loadExample" class="pg-select">
        <option v-for="key in Object.keys(examples)" :key="key" :value="key">{{ labels[key] }}</option>
      </select>
      <button class="pg-btn" @click="run" :disabled="busy">{{ busy ? "Compiling..." : "Compile" }}</button>
      <span v-if="status" class="pg-status" :class="statusType">{{ status }}</span>
    </div>
    <div class="pg-panes">
      <div class="pg-pane">
        <div class="pg-pane-head">
          <span>Source</span>
          <span class="pg-lang">js</span>
        </div>
        <textarea v-model="source" spellcheck="false" class="pg-editor"></textarea>
      </div>
      <div class="pg-pane">
        <div class="pg-pane-head">
          <span>Compiled output</span>
          <span class="pg-lang">js</span>
        </div>
        <textarea v-model="output" readonly spellcheck="false" class="pg-editor pg-output"></textarea>
      </div>
    </div>
    <pre v-if="error" class="pg-error">{{ error }}</pre>
  </div>
</template>

<script setup>
import { ref, onMounted } from "vue";

const examples = {
  basic: "const value = 1;\nconsole.log(value);",
  json: 'import { json } from "@jsmacro/macros";\nconst data = json({ a: 1, b: 2 });\nconsole.log(data);',
  match: 'import { match } from "@jsmacro/macros";\nconst x = 1;\nconst r = match(x, { 1: () => "one", default: () => "other" });\nconsole.log(r);',
};

const labels = {
  basic: "Basic",
  json: "json macro",
  match: "match macro",
};

const source = ref(examples.basic);
const output = ref("");
const error = ref("");
const status = ref("");
const statusType = ref("");
const busy = ref(false);
const example = ref("basic");

function loadExample() {
  source.value = examples[example.value];
}

async function run() {
  busy.value = true;
  error.value = "";
  status.value = "";
  output.value = "Compiling...";
  const t0 = performance.now();
  try {
    const { compile } = await import("../packages/core/src/compiler/compiler");
    const { createParserAdapter } = await import("../packages/parser-estree/src/index");
    const result = await compile({
      projectRoot: "/",
      config: {},
      parser: createParserAdapter(),
      inputs: [{ path: "main.js", sourceId: "main.js", text: source.value }],
    });
    const file = result.files[0];
    output.value = file?.code ?? result.report ?? "No output";
    const dt = (performance.now() - t0).toFixed(0);
    status.value = "Done in " + dt + " ms";
    statusType.value = "ok";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    output.value = "";
    status.value = "Failed";
    statusType.value = "fail";
  } finally {
    busy.value = false;
  }
}

onMounted(run);
</script>

<style scoped>
.pg {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: var(--vp-c-bg-soft);
}
.pg-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
}
.pg-select {
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font-size: 13px;
}
.pg-btn {
  padding: 6px 14px;
  border-radius: 6px;
  border: 1px solid var(--vp-button-brand-border);
  background: var(--vp-button-brand-bg);
  color: var(--vp-button-brand-text);
  font-size: 13px;
  cursor: pointer;
  transition: opacity 0.15s;
}
.pg-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.pg-status {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
}
.pg-status.ok {
  color: var(--vp-c-green-1);
  background: var(--vp-c-green-soft);
}
.pg-status.fail {
  color: var(--vp-c-red-1);
  background: var(--vp-c-red-soft);
}
.pg-panes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0;
}
@media (max-width: 768px) {
  .pg-panes {
    grid-template-columns: 1fr;
  }
}
.pg-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.pg-pane + .pg-pane {
  border-left: 1px solid var(--vp-c-divider);
}
.pg-pane-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 14px;
  font-size: 12px;
  font-weight: 600;
  color: var(--vp-c-text-2);
  background: var(--vp-c-bg);
  border-bottom: 1px solid var(--vp-c-divider);
}
.pg-lang {
  font-family: ui-monospace, monospace;
  font-size: 11px;
  opacity: 0.7;
}
.pg-editor {
  width: 100%;
  min-height: 360px;
  border: none;
  resize: vertical;
  padding: 14px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  line-height: 1.6;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  outline: none;
}
.pg-output {
  background: var(--vp-c-bg);
}
.pg-error {
  margin: 0;
  padding: 12px 14px;
  background: var(--vp-c-red-soft);
  color: var(--vp-c-red-1);
  font-size: 13px;
  white-space: pre-wrap;
  border-top: 1px solid var(--vp-c-divider);
}
</style>