---
layout: page
title: Playground
sidebar: false
aside: false
---

# Playground

<div class="playground">
  <div class="pane">
    <h3>Source</h3>
    <textarea v-model="source" spellcheck="false"></textarea>
  </div>
  <div class="pane">
    <h3>Compiled output</h3>
    <textarea v-model="output" readonly spellcheck="false"></textarea>
  </div>
</div>
<p v-if="error" class="error">{{ error }}</p>
<div class="actions">
  <button @click="run">Compile</button>
  <select v-model="example" @change="loadExample">
    <option value="basic">Basic</option>
    <option value="json">json macro</option>
    <option value="match">match macro</option>
  </select>
</div>

<script setup>
import { ref, onMounted } from "vue";
import { compile } from "../packages/core/src/compiler/compiler";

const examples = {
  basic: `const value = 1;\nconsole.log(value);`,
  json: `import { json } from "@jsmacro/macros";\nconst data = json({ a: 1, b: 2 });\nconsole.log(data);`,
  match: `import { match } from "@jsmacro/macros";\nconst x = 1;\nconst r = match(x, { 1: () => "one", default: () => "other" });\nconsole.log(r);`,
};

const source = ref(examples.basic);
const output = ref("");
const error = ref("");
const example = ref("basic");

function loadExample() {
  source.value = examples[example.value];
}

async function run() {
  error.value = "";
  output.value = "Compiling...";
  try {
    const { createParserAdapter } = await import("../packages/parser-estree/src/index");
    const result = await compile({
      projectRoot: "/",
      config: {},
      parser: createParserAdapter(),
      inputs: [{ path: "main.js", sourceId: "main.js", text: source.value }],
    });
    const file = result.files[0];
    output.value = file?.code ?? result.report ?? "No output";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    output.value = "";
  }
}

onMounted(run);
</script>

<style>
.playground {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  width: 100%;
}
.pane textarea {
  width: 100%;
  min-height: 320px;
  font-family: ui-monospace, monospace;
  font-size: 13px;
}
.error {
  color: #c00;
  white-space: pre-wrap;
  margin-top: 8px;
}
.actions {
  margin-top: 8px;
  display: flex;
  gap: 8px;
  align-items: center;
}
.VPPage { padding: 0 !important; }
.VPDoc { max-width: 100% !important; padding: 0 24px; }
.VPDoc .content { max-width: 100% !important; }
</style>