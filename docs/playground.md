# Playground

Try jsmacro in the browser. Edit the source on the left and see the compiled output on the right.

<div id="jsmacro-playground"></div>

<script setup>
import { ref, onMounted } from "vue";

const source = ref(`const value = 1;
console.log(value);`);
const output = ref("");

onMounted(() => {
  output.value = "// Compiled output appears here.\n" + source.value;
});
</script>

<style>
.playground {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.playground textarea {
  width: 100%;
  min-height: 240px;
  font-family: monospace;
}
</style>

<div class="playground">
  <textarea v-model="source"></textarea>
  <textarea v-model="output" readonly></textarea>
</div>

> Note: a full in-browser compiler is not bundled yet. This page is a placeholder for the interactive playground.