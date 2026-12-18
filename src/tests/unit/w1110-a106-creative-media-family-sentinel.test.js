/**
 * W1110-A106 — creative-media-family silent-catch sentinel pin
 *
 * Locks the three W1110 fixes in src/tool-handlers/creative-media-family.js
 * so they cannot silently regress:
 *   L13  sharp require        — SILENT -> inline sentinel (non-fatal + optional);
 *        honest because !sharp is guarded at call-site with an ai_edit hint
 *   L15  _getPath require     — SILENT -> console.warn added (matches sibling
 *        idiom in this same file: logger L14 and withUtf8Cookie L17 both warn)
 *   L177 JSON.parse fallback  — SILENT -> inline sentinel (expected); honest
 *        because raw text is surfaced in logger.warn immediately below
 *
 * Mixed-form change: two comment-only sentinels + ONE console.warn statement
 * (L15). Behaviour contracts for _editImage are pinned by existing suites;
 * this file pins the SENTINEL LEXICON + the warn idiom only.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "tool-handlers", "creative-media-family.js");
// [2026-11-17 re-pin] debt beat row 7.5: the ai_edit lane (carrying the A106-3
// JSON.parse fallback sentinel) moved VERBATIM to creative-image-operations.js;
// the sentinel is pinned where the code now lives. Family header sentinels
// (A106-1/A106-2) stay pinned on the family file.
const OPS = path.join(__dirname, "..", "..", "tool-handlers", "creative-image-operations.js");
const SENTINEL_RE = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;

const SITES = [
  {
    id: "A106-1 sharp-require",
    body: "non-fatal: sharp is optional — !sharp guarded at call-site with honest ai_edit hint",
    anchor: 'require("sharp")',
  },
  {
    id: "A106-2 getpath-require-warn",
    body: '"[tool-handlers:creative-media-family] paths unavailable, _getPath=null"',
    anchor: 'require("../runtime/paths")',
  },
  {
    id: "A106-3 errtext-fallback",
    body: "expected: non-JSON error body — raw-text fallback, surfaced in logger.warn below",
    anchor: "_editLastError = _errText",
    file: "ops",
  },
];

describe("W1110-A106: creative-media-family sentinel pins", () => {
  let src;
  beforeAll(() => {
    src = fs.readFileSync(SRC, "utf8");
  });

  test("A106-0 file surface — applyMediaFamily export + 426-line scale lock", () => {
    expect(src).toContain("module.exports = { applyMediaFamily };");
    // 3 site edits are in-place; file must not balloon
    expect(src.split("\n").length).toBeLessThan(440);
  });

  for (const site of SITES) {
    test(site.id + " — fix present, on-vocabulary, bound to right site", () => {
      const hay = site.file === "ops" ? fs.readFileSync(OPS, "utf8") : src;
      expect(hay).toContain(site.body);
      if (site.id !== "A106-2 getpath-require-warn") {
        expect(site.body).toMatch(SENTINEL_RE);
      }
      const line = hay.split("\n").find((l) => l.includes(site.body));
      expect(line).toBeTruthy();
      // inline comment must sit inside the catch's own line (not float away)
      if (site.id !== "A106-2 getpath-require-warn") {
        expect(/catch|_errText|sharp = null/.test(line)).toBe(true);
      }
      // [2026-11-27] anchor must tolerate reflow: biome splits a long assignment
      // (`_editLastError =\n  _errText`) and then a byte-exact anchor reports a
      // regression that is purely formatting. Match the same text with any
      // whitespace run between tokens.
      const _anchorRe = new RegExp(
        site.anchor
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/\\s+/g, "\\s+")
          .replace(/ /g, "\\s+"),
      );
      expect(hay).toMatch(_anchorRe);
    });
  }

  test("A106-4 warn idiom parity — all three lazy deps that CAN null must be loud (logger/getPath warn; sharp carries guarded sentinel)", () => {
    const lines = src.split("\n");
    const lazy = lines.filter((l) => /catch\s*\(?e?\)?\s*\{[^}]*=\s*null;/.test(l));
    // every lazy-null catch must either warn or carry an inline sentinel
    for (const l of lazy) {
      const loud = /console\.warn/.test(l) || SENTINEL_RE.test(l.split("//")[0]);
      expect({ line: l.trim().slice(0, 60), loud }).toEqual(expect.objectContaining({ loud: true }));
    }
  });

  test("A106-5 regression guard — zero bare catch braces in this file", () => {
    const bare = src.match(/catch\s*\{\s*\}/g) || [];
    expect(bare).toEqual([]);
  });
});
