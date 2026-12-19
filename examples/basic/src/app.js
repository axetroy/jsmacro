import { optimize, json, match, devOnly, html, sql } from "jsmacro";

const total = optimize(10 * 20 + 30);
const config = json({ api: "https://example.com", timeout: 5000 });
const label = match("Ready", {
  Ready: () => "ready",
  Busy: () => "busy",
  default: () => "unknown",
});
const debugLog = devOnly(() => console.log("debug only"));
const view = html`<h1>${label}</h1>`;
const query = sql`SELECT id FROM users WHERE id = ${total}`;

export { total, config, label, debugLog, view, query };
