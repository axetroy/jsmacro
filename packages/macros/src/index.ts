export { json } from "./macros/json.macro.js";
export { match } from "./macros/match.macro.js";
export { devOnly } from "./macros/devOnly.macro.js";
export { prodOnly } from "./macros/prodOnly.macro.js";
export { html } from "./macros/html.macro.js";
export { css } from "./macros/css.macro.js";
export { sql } from "./macros/sql.macro.js";
export { routes } from "./macros/routes.macro.js";
export { glob } from "./macros/glob.macro.js";
export { registry } from "./macros/registry.macro.js";

import { json } from "./macros/json.macro.js";
import { match } from "./macros/match.macro.js";
import { devOnly } from "./macros/devOnly.macro.js";
import { prodOnly } from "./macros/prodOnly.macro.js";
import { html } from "./macros/html.macro.js";
import { css } from "./macros/css.macro.js";
import { sql } from "./macros/sql.macro.js";
import { routes } from "./macros/routes.macro.js";
import { glob } from "./macros/glob.macro.js";
import { registry } from "./macros/registry.macro.js";

/** All official macros keyed by their virtual export name. */
export const builtinMacros = {
  json,
  match,
  devOnly,
  prodOnly,
  html,
  css,
  sql,
  routes,
  glob,
  registry,
};
