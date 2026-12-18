/**
 * A regex that is correct but quadratic is a denial-of-service with a passing test suite. ESLint flagged this one;
 * the timing experiment proved it: a data URL with no comma (2,000 ";x" pairs) took > 20 s of backtracking on the
 * main process. These tests assert BOTH semantics and linearity, so a future "tidy-up" of the regex fails here.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { _decodeInlineDataUrl } = require_(path.join(ROOT, "src/ai/document-extractor.js"));

const time = (fn) => {
  const t0 = process.hrtime.bigint();
  const out = fn();
  return { out, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
};

describe("data URL parsing is linear", () => {
  it("a valid data URL still decodes", () => {
    const payload = Buffer.from("hello").toString("base64");
    const r = _decodeInlineDataUrl(`data:text/plain;base64,${payload}`);
    expect(r).toBeTruthy();
    // the decoder returns the BYTES (Uint8Array). Never read `.buffer`: for a pooled Buffer that is the whole
    // shared 8 KB slab, which is how a test can "decode" unrelated source text and still look plausible.
    expect(Buffer.from(r).toString()).toBe("hello");
  });

  it("a long data URL with NO comma finishes fast instead of backtracking", () => {
    const s = "data:" + ";x".repeat(50000); // 150 KB, no comma — the shape that hung the process
    const { ms } = time(() => _decodeInlineDataUrl(s));
    expect(ms).toBeLessThan(200);
  });

  it("a long data URL with many params then a comma finishes fast", () => {
    const s = "data:image/png" + ";a=b".repeat(50000) + "," + "A".repeat(1000);
    const { out, ms } = time(() => _decodeInlineDataUrl(s));
    expect(ms).toBeLessThan(200);
    expect(out).toBeTruthy();
  });
});
