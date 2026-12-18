/**
 * W1109 pin test — creative-python-chart-family silent-catch sweep (2 SILENT + 8 EMPTY -> 0)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex), via the
 * shared owner src/tests/unit/helpers/silent-catch-ast.js (folded 2026-11-18
 * from a 59-line local self-copy; helper vocab = canonical script's, incl. the
 * 'nothing left' sentinel — target file has zero additive-vocab sites, verdict
 * identical).
 * Census contract: file findings = 0 (was 10 — 8 EMPTY probe/dedup catches
 * + 2 SILENT safeStem/font-introspection fallbacks). Behaviour contract:
 * dedup-gate failure now leaves a warn trail (tokyo-storm duplicate-PNG guard
 * must be diagnosable when the manifest breaks); engine/font probe chains stay
 * quiet-by-design but are sentinel-documented as expected fallback paths.
 */
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "tool-handlers", "creative-python-chart-family.js");
// Sole AST-audit owner: src/tests/unit/helpers/silent-catch-ast.js (canonical
// audit-silent-catch.cjs vocab, comments:true so sentinel logic is live).
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 creative-chart silent-catch pin", () => {
  test("all catch blocks in creative-python-chart-family.js are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("deliverable-dedup gate failure leaves a warn trail (was fully silent)", () => {
    expect(src).toMatch(/deliverable-dedup check unavailable/);
  });

  // Sentinels/spellings are owned by w1110-creative-chart-family-silent-catch-pins.
  // This file owns the AST census contract only — two files pinning the same
  // strings meant every wording change had to be made twice.
});
