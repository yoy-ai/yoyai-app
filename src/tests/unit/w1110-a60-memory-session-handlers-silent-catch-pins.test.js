// W1110-A60 pins — memory-session-handlers empty-catch census + factory-reset truth.
// 2026-11-13 debt beat: the old census matched one exact byte string only — an
// unspaced or differently-bound empty catch scored clean while swallowing the very
// same error. The census now uses ONE pattern, the vocabulary debt-scan.py counts.
// The brace-balance assertion is retired: `node --check` (caller + CI) is the single
// owner of syntax. Counting `{`/`}` in text cannot know about strings, templates or
// this file's own `"{}"` index writes, so it was a second, weaker syntax mechanism.
const fs = require("fs");
const path = require("path");
const assert = require("node:assert");

const FILE = path.join(__dirname, "..", "..", "ipc", "memory-session-handlers.js");
const src = fs.readFileSync(FILE, "utf8");

// Single owner: identical vocabulary to debt-scan.py's silent_catch signal.
const EMPTY_CATCH = /catch\s*\([^)]*\)\s*\{\s*(?:\/\/[^\n]*)?\s*\}/g;

test("A60-1: sentinel comments present (anti-neutering, post-#1703 shape)", () => {
  // clear-chat best-effort family (rewritten by #1703 E01 fix, short-form comments)
  assert.match(src, /\/\* topic clear best-effort \*\//, "clear-chat topic-clear sentinel missing");
  assert.match(src, /\/\* canonical file already removed \*\//, "clear-chat saveHistory sentinel missing");
  assert.match(src, /\/\* AWM reset best-effort \*\//, "clear-chat AWM-reset sentinel missing");
});

test("A60-1b: factory-reset no-lie contract intact (frFailures trail, #1703)", () => {
  // #1703 replaced silent best-effort with real tracking: failures collected and
  // surfaced via one bounded warn — pin the trail so it cannot be neutered back.
  assert.ok(src.includes("frFailures.push({ path:"), "frFailures collection missing");
  assert.ok(
    src.includes("[factory-reset] ${frFailures.length} memory file(s) NOT deleted"),
    "factory-reset warn trail missing",
  );
  assert.ok(src.includes('if (e.code !== "ENOENT") frFailures.push'), "ENOENT-tolerant unlink guard missing");
});

test("A60-2: zero empty catch blocks remain (census = scorer vocabulary)", () => {
  const bare = src.match(EMPTY_CATCH) || [];
  assert.strictEqual(bare.length, 0, `empty catch blocks remain: ${bare.length} -> ${bare.join(" | ")}`);
});
