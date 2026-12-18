/**
 * W1110-A105 — mlx-handlers silent-catch sentinel pin
 *
 * Locks the three W1110 sentinel comments in src/ipc/mlx-handlers.js so they
 * cannot silently regress to bare catch or off-vocabulary comments:
 *   L24  get-hardware-info GPU probe  — was "non-critical" (off-vocab word:
 *        audit-silent-catch.cjs accepts non-fatal, best-effort, optional ...
 *        NOT "non-critical", so it scored EMPTY) → now non-fatal + optional
 *   L48  mlx-install send closure      — was a bare catch (EMPTY, zero
 *        evidence if renderer teardown races a progress ping) → now
 *        non-fatal + best-effort
 *   L62  mlx-start-server send closure — same shape as L48 → same fix
 *
 * Comment-only change: zero behaviour delta. Behaviour contracts (error
 * envelopes, Apple-Silicon guards, inert-bridge fail-closed shapes) are
 * pinned by the pre-existing mlx-handlers-ipc-smoke.test.js (14 tests);
 * this file pins the SENTINEL LEXICON ONLY — the catch bodies must contain
 * no statements (comment-only), and each comment must carry at least one
 * on-vocabulary sentinel word per the audit regex:
 *   /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i
 */
"use strict";

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "ipc", "mlx-handlers.js");
const SENTINEL_RE = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

// The three catch sites, keyed by their guarded call (unique per site).
const SITES = [
  {
    id: "A105-1 gpu-probe",
    anchor: "getGPUInfo",
    body: "non-fatal: GPU probe is optional — CPU/RAM/platform report still returns",
  },
  {
    id: "A105-2 install-send",
    anchor: "installMLX(send)",
    body: "non-fatal: progress ping is best-effort — renderer may be mid-teardown",
  },
  {
    id: "A105-3 start-send",
    anchor: "startServer(modelHF, send)",
    body: "non-fatal: progress ping is best-effort — renderer may be mid-teardown",
  },
];

describe("W1110-A105: mlx-handlers sentinel pins", () => {
  let src;
  beforeAll(() => {
    src = fs.readFileSync(SRC, "utf8");
  });

  test("A105-0 file surface — module still exports registerMlxHandlers and stays 92-line scale", () => {
    expect(src).toContain("module.exports = { registerMlxHandlers };");
    // comment-only fix must not balloon the file (92 → 93 lines after fix)
    expect(src.split("\n").length).toBeLessThan(100);
  });

  for (const site of SITES) {
    test(site.id + " — sentinel comment present, on-vocabulary, comment-only body", () => {
      // 1. the sentinel comment exists in the source
      expect(src).toContain(site.body);
      // 2. its vocabulary passes the audit regex (guards against future
      //    comment edits that keep prose but drop sentinel words)
      expect(site.body).toMatch(SENTINEL_RE);
      // 3. the catch carrying it is comment-only — either an inline single-line
      //    catch comment, or a standalone comment-only line (no statements)
      const line = src.split("\n").find((l) => l.includes(site.body));
      expect(line).toBeTruthy();
      const inline = /catch\s*\{\s*\/\*/.test(line);
      const standalone = /^\s*\/\*.*\*\/\s*$/.test(line);
      expect(inline || standalone).toBe(true);
      // 4. anchor (the guarded call) still in file — pin binds to the right site
      expect(src).toContain(site.anchor);
    });
  }

  test("A105-4 fleet regression guard — zero bare catch braces remain in this file", () => {
    const bare = src.match(/catch\s*\{\s*\}/g) || [];
    expect(bare).toEqual([]);
  });

  test("A105-5 off-vocabulary regression guard — 'non-critical' must not return", () => {
    expect(src).not.toMatch(/non-critical/);
  });
});
