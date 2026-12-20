---
layout: page
title: Playground
sidebar: false
aside: false
---

# Playground

<div class="playground-frame">
  <iframe
    src="https://stackblitz.com/github/axetroy/jsmacro?embed=1&file=examples/basic/jsmacro.config.js&view=editor"
    title="jsmacro playground"
    allow="cross-origin-isolated"
  ></iframe>
</div>

<p class="playground-hint">
  If the embed does not load, open the project directly on
  <a href="https://stackblitz.com/github/axetroy/jsmacro" target="_blank" rel="noopener">StackBlitz</a>.
</p>

<style>
.playground-frame {
  width: 100%;
  height: calc(100vh - 120px);
  min-height: 600px;
}
.playground-frame iframe {
  width: 100%;
  height: 100%;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
}
.playground-hint {
  margin-top: 8px;
  font-size: 13px;
  color: var(--vp-c-text-2);
}
/* Full-width page: remove the doc container constraints */
.VPPage {
  padding: 0 !important;
}
.VPDoc {
  max-width: 100% !important;
  padding: 0 24px;
}
.VPDoc .content {
  max-width: 100% !important;
}
</style>