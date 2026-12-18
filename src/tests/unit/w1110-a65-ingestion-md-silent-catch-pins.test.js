/**
 * W1110-A65 pin: ingestion-coordinator MarkItDown enrichment silent-catch trail
 * Lane: fix/ingestion-coordinator-silent-catch-w1110
 *
 * Context: processFile() had two EMPTY catches (PDF L174 / office L196 on main)
 * around optional MarkItDown enrichment. When markitdown is missing/blocked,
 * ingestion silently fell back with zero trail — "why is this PDF not
 * structure-enriched" was undiagnosable from logs.
 *
 * Fix (zero behavior change): sentinel comment + bounded logger.debug trail.
 * Fallbacks (pdf-parse rawText / fflate rawText) are preserved — no rethrow,
 * no early return. These pins lock both properties.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const FILE = path.join(__dirname, "..", "..", "..", "src", "runtime", "file-agent", "ingestion-coordinator.js");
const src = () => fs.readFileSync(FILE, "utf8");

test("A65-1: PDF enrichment catch keeps anti-silent sentinel trail (markitdown unavailable → debug log)", () => {
  const s = src();
  assert.match(
    s,
    /MarkItDown PDF enrichment unavailable for \$\{path\.basename\(filePath\)\} — keeping pdf-parse rawText/,
    "PDF catch must log WHY enrichment was skipped (anti-neutering sentinel)",
  );
  assert.match(
    s,
    /intentional best-effort: MarkItDown enrichment is optional for PDFs/,
    "PDF sentinel comment must stay",
  );
});

test("A65-2: office enrichment catch keeps anti-silent sentinel trail", () => {
  const s = src();
  assert.match(
    s,
    /MarkItDown \$\{extracted\.documentKind\?\.toUpperCase\(\) \?\? "OFFICE"\} enrichment unavailable/,
    "office catch must log WHY enrichment was skipped (anti-neutering sentinel)",
  );
  assert.match(
    s,
    /intentional best-effort: MarkItDown enrichment is optional for office docs/,
    "office sentinel comment must stay",
  );
});

test("A65-3: best-effort fallback preserved — no rethrow, no early return, pipeline continues", () => {
  const s = src();
  // Neither enriched-catch may rethrow or return — the whole point is the
  // pipeline keeps the worker rawText fallback and continues.
  const catchBodies = [...s.matchAll(/catch \(_mdErr\) \{([\s\S]*?)\n    \}/g)].map((m) => m[1]);
  assert.ok(catchBodies.length >= 2, `expected >=2 _mdErr catch bodies, found ${catchBodies.length}`);
  for (const body of catchBodies) {
    assert.ok(!/\bthrow\b/.test(body), "_mdErr catch must not rethrow");
    assert.ok(!/\breturn\b/.test(body), "_mdErr catch must not early-return");
    assert.match(body, /logger\.debug/, "catch must emit bounded debug trail");
  }
  // Enrichment assignment only on success — fallback rawText path unchanged
  assert.match(s, /mdResult\.success && mdResult\.markdown/, "enrichment still gated on success");
});

test("A65-4: syntax floor — file parses (V8)", () => {
  // node:test has no direct parse API; require a fresh copy check via child
  const { execFileSync } = require("node:child_process");
  execFileSync(process.execPath, ["--check", FILE], { timeout: 120000, stdio: "pipe" });
});
