import { createHash } from "node:crypto";

/** Stable JSON stringify: object keys sorted alphabetically, undefined omitted. */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const encode = (input: unknown): unknown => {
    if (input === undefined) return undefined;
    if (input === null || typeof input !== "object") return input;
    if (typeof (input as { toJSON?: unknown }).toJSON === "function") {
      return encode((input as { toJSON(): unknown }).toJSON());
    }
    if (seen.has(input)) return "[Circular]";
    seen.add(input);
    if (Array.isArray(input)) return input.map(encode);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input as Record<string, unknown>).sort()) {
      const encoded = encode((input as Record<string, unknown>)[key]);
      if (encoded !== undefined) out[key] = encoded;
    }
    return out;
  };

  const encoded = encode(value);
  return encoded === undefined ? "undefined" : JSON.stringify(encoded);
}

/** SHA-256 hash of a string, encoded as hex. */
export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** SHA-256 hash of a stable-serialised value. */
export function hashValue(value: unknown): string {
  return sha256(stableStringify(value));
}
