import { describe, expect, it } from "vitest";
import { jsmacro } from "../src/index.js";

describe("vite adapter", () => {
  it("creates a plugin", () => {
    const plugin = jsmacro();
    expect(plugin.name).toBe("@jsmacro/adapter-vite");
    expect(typeof plugin.transform).toBe("function");
  });
});
