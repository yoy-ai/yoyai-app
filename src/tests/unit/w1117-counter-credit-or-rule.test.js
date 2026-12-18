/**
 * [2026-11-17 15:27 debt beat] Pin: counter credit in audit-silent-catch.cjs
 * is container-OR-property, through the ONE shared _isProblemCounterRef owner.
 *
 * Lineage: the 2026-11-17 00:38 beat drafted this pin against an UNMERGED
 * narrow shape and died mid-flight (worktree ame-beat0038-maincheck, 01:04).
 * Its table was re-adjudicated against MEASURED main semantics before this
 * suite was written — three of its DOES_NOT_CREDIT rows credit on main and
 * are pinned AS credits below (each marked RE-ADJUDICATED with the reason).
 * The audit's own doc comment cites `this.emitErrors += 1` as a credited
 * shape, which independently confirms property-first OR is intended.
 *
 * History the OR rule resolves (both directions were MEASURED, not argued):
 *  - container-only (pre-#3347 shape) de-credits `result.statFailures++`
 *    (#3314 moved counters onto result objects; 3 sites re-scored SILENT:
 *    224 -> 227 FAIL on main of that day);
 *  - property-only (the 00:38 draft) false-accuses
 *    `_registryLookupFailures.capability += 1` (holder named for the problem
 *    class, property generic) — 207 -> 209 FAIL, caught by A/B before any PR.
 * Neither part alone is the rule; the ++ and compound branches MUST share one
 * owner or they drift again — that drift is what this suite pins.
 *
 * Every verdict below was probed against origin/main (0b166c778) via the
 * exported isCounterCapture before being written down. If you change the
 * rule, change the table AND re-run `node scripts/audit-silent-catch.cjs`
 * against the tree so the baseline moves with you.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
// CJS require, not an ESM import: the audit's `require.main !== module` guard
// uses a top-level `return` (legal CJS, illegal under vite's ESM transform) —
// same discipline as tests/unit/helpers/silent-catch-ast.js.
const _require = createRequire(import.meta.url);
const exported = _require("../../../scripts/audit-silent-catch.cjs");
const { isCounterCapture } = exported;
const espree = _require("espree");

function nodeFor(src) {
  return espree.parse(src, { ecmaVersion: "latest" }).body[0].expression;
}

// Verdicts MEASURED on main. Mutations that must turn this table red:
//  - drop the CONTAINER fallback  -> C3, C8 red (container-only matchers)
//  - drop the PROPERTY check      -> C4, C9, C10, C11, C12 red
//  - drop the compound branch     -> C1, C2, C7, C8, C9, C11, C12, C13 red
//  - accept plain `=`             -> N5, N6, N7 red
//  - accept decrements            -> N4, N9 red
const CREDITS = [
  ["corruptFiles += 1", "bare identifier, compound += (original #3314 shape)"],
  ["laneBRecallErrors.corruptFiles += 1", "container AND property both match"],
  [
    "_registryLookupFailures.capability += 1",
    "C3: container matches, property generic (the 00:38 A/B case: property-only false-accuses this)",
  ],
  ["result.statFailures++", "C4: property matches, container generic (#3314: container-only de-credits this)"],
  ["recallErrors.count++", "container matches on ++ (#3347 case)"],
  ["skippedIssues |= flagBit", "compound |= counts like +="],
  ["skippedIssues &= flagBit", "compound &= counts like +="],
  [
    "laneBRecallErrors.files += 1",
    "C8 RE-ADJUDICATED: 00:38 draft said no-credit; main OR credits on container alone — the pin that kills property-only",
  ],
  [
    "this.failures += 1",
    "C9 RE-ADJUDICATED: property matches; `this.emitErrors += 1` is the audit's own documented credited shape",
  ],
  ["outer.inner.failures += 1", "C10: property matches two levels deep (object need not be an identifier)"],
  ["holder.failureCount += 1", "C11: property identifier match on generic holder"],
  [
    'obj["failureCount"] += 1',
    "C12: property via string-literal value, not identifier (prop.name || prop.value extraction)",
  ],
  ["skippedIssues |= flagBit;", "trailing-semicolon source line still parses to the same expression"],
];

const DOES_NOT_CREDIT = [
  ["count.total += 1", "neither part matches"],
  ["count++", "generic bare identifier"],
  ["holder[nameVar] += 1", "computed property is an identifier but matches no problem word, holder generic"],
  ["failures = 1", "N4: plain assignment is not a capture — compound operator REQUIRED"],
  ["failures--", "N5: decrement is not a capture"],
  ["skippedIssues = skippedIssues + 1", "N6: += spelled out is still plain `=` to the AST"],
  ["obj.fail = obj.fail + 1", "N7: RHS arithmetic does not make `=` compound"],
  ["plainCall()", "a CallExpression is not a counter form"],
  ["this.counter--", "N9: member decrement with generic property"],
];

describe("w1117: counter credit is container OR property via one owner", () => {
  it("exports isCounterCapture (no vacuous pass if the export is dropped)", () => {
    expect(typeof isCounterCapture).toBe("function");
  });

  it.each(CREDITS)("%s credits (%s)", (src) => {
    expect(isCounterCapture(nodeFor(src))).toBe(true);
  });

  it.each(DOES_NOT_CREDIT)("%s does not credit (%s)", (src) => {
    expect(isCounterCapture(nodeFor(src))).toBe(false);
  });
});
