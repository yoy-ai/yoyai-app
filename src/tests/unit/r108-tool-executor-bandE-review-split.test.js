/**
 * r108 â€” tool-executor.js Band E review family split contract (AME Cycle 109)
 *
 * Contract: the review_code switch arm (Upgraded Code Reviewer: AST + Lint + AI)
 * moved byte-for-byte from ToolExecutor._executeToolCore into
 * src/tool-handlers/executor-review-family.js (applyReviewFamily mixin),
 * per C107 Band B blueprint (Band E, 3,685B zone at pin a960428f).
 *
 * Zone definition â€” SHARED with the C109 surgery script (C106 lesson: surgery
 * zone and guard test zone must use the SAME inclusive/exclusive definition):
 *   zone = the line containing 'case "review_code": {' (INCLUSIVE)
 *   through the line '      }' that returns brace depth to zero (INCLUSIVE),
 *   i.e. immediately before the blank line + '// â”€â”€ Real Devil's Advocate'
 *   banner (both EXCLUSIVE).
 *
 * Guards:
 *   G1  mixin zone is byte-identical to the .bak arm â€” Band E had ZERO inline
 *       require() calls, so NO substitution is permitted at all
 *   G2  the case label ALSO stays in tool-executor.js dispatch â€” r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require TE)
 *   G4b runtime behaviour via direct mixin require with STUB deps (hermetic â€”
 *       never a real provider call): empty-args review returns stub review,
 *       null static analysis; unknown tool hits the default arm
 *   G5  family body literals really left the main file
 *   G6  deps injection: _getProjectIntel / generateTextWithFallback passed by
 *       reference from TE module scope, never re-required/redefined in mixin
 *   G7  TE byte band â€” post-split size stays split (anti-regrowth; r105/r106
 *       G7 rebased to this same band this cycle)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-review-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c109-bandE-split-20261020.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

function findLine(lines, needle, from) {
  const i = lines.findIndex((l, k) => k >= (from || 0) && l.includes(needle));
  if (i < 0) throw new Error("line not found: " + needle);
  return i;
}

// Zone extraction per the SHARED definition above.
function zoneOf(sourceText) {
  const lines = sourceText.split("\n");
  const start = findLine(lines, 'case "review_code": {');
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    depth += (lines[i].match(/{/g) || []).length - (lines[i].match(/}/g) || []).length;
    if (i > start && depth <= 0) return lines.slice(start, i + 1).join("\n");
  }
  throw new Error("zone end not found");
}

testBak("G1: mixin zone is byte-identical to the .bak arm (zero substitution)", () => {
  expect(mixin).toContain(zoneOf(bak));
});

test("G2: review_code case label stays in tool-executor.js dispatch", () => {
  expect(te).toContain('case "review_code":');
});

test("G3: thin delegator + mixin require + apply call wired in TE", () => {
  expect(te).toContain("this._caseReviewFamily(toolName, args)");
  expect(te).toContain('require("./tool-handlers/executor-review-family")');
  expect(te).toContain("applyReviewFamily(ToolExecutor, { _getProjectIntel, generateTextWithFallback })");
});

test("G4a: mixin applies at runtime â€” prototype method exists", () => {
  const { ToolExecutor } = require(TE);
  expect(typeof ToolExecutor.prototype._caseReviewFamily).toBe("function");
});

test("G4b: hermetic behaviour via stub deps â€” no real provider call", async () => {
  const { applyReviewFamily } = require(MIXIN);
  class Dummy {}
  applyReviewFamily(Dummy, {
    _getProjectIntel: () => null,
    generateTextWithFallback: async () => ({ text: "STUB-REVIEW" }),
  });
  const d = new Dummy();
  const r = await d._caseReviewFamily("review_code", {});
  expect(r.success).toBe(true);
  expect(r.review).toBe("STUB-REVIEW");
  expect(r.focus).toBe("all");
  expect(r.staticAnalysis.ast).toBeNull();
  expect(r.staticAnalysis.lint).toBeNull();
  const miss = await d._caseReviewFamily("no_such_family_tool", {});
  expect(miss).toEqual({ success: false, error: "Tool not implemented: no_such_family_tool" });
});

test("G5: family body literals really left the main file", () => {
  expect(te).not.toContain("You are a senior code reviewer");
  expect(te).not.toContain("STATIC ANALYSIS CONTEXT:");
  expect(te).not.toContain("Upgraded Code Reviewer");
  expect(mixin).toContain("You are a senior code reviewer");
  expect(mixin).toContain("STATIC ANALYSIS CONTEXT:");
});

test("G6: deps by reference â€” never re-required or redefined in mixin", () => {
  expect(mixin).toContain("const _getProjectIntel = deps._getProjectIntel;");
  expect(mixin).toContain("const generateTextWithFallback = deps.generateTextWithFallback;");
  expect(mixin).not.toMatch(/require\([^)]*project-intelligence/);
  expect(mixin).not.toMatch(/require\([^)]*providers/);
});

test("G7: TE byte band â€” split stays split (anti-regrowth)", () => {
  const bytes = fs.statSync(TE).size;
  expect(bytes).toBeGreaterThan(
    30_000 /* [AME C749] [C752] sync-bidi 2ea8b4cf3 window/main converge (TE 32,886B -> 30,722B) rebased floor (was 32_000 C749); */ /* [AME C749] floor re-pin: C748 1a0501171 deliverable dedup gate extract (TE 34,475B -> 32,886B via tool-handlers/executor-deliverable-dedup.js) rebased floor (was 34_000 u647-era); */,
  ); /* [AME u647] floor re-pin: u647 ctor-init family cut (TE 43,159B -> 34,463B via src/tool-executor-ctor-family.js, boss-unlocked u212) rebased floor (was 39_500); */ /* [AME C600] floor re-anchor: PR #1054 merge (TE pins re-anchored to merged size) + C547b/C548 dead-require sweep shrank TE 41,399B->40,009B below the C554 floor; G7s red on every gate since (reverted-merge drift class, cf. C579 G1 loss); re-anchored with headroom (was 41_000); */ /* [AME C554] floor re-pin: C554 prelude band cut (host 60,163B->41,399B) rebased floor (was 59_000); */ /* [AME C520] floor re-pin: C520 dynamic default arm cut (host 60,367B->59,164B) rebased floor (was 59_500); */ /* [AME C517] floor re-pin: C517 Band G planner-critic family cut (host 64,972B->61,966B) rebased floor (was 62_500); */ /* [AME C516] floor re-pin: C516 Band F a11y/approval family cut (host 69,036B->64,972B) rebased floor (was 68_500); */ /* [AME C500] floor re-pin: C500 platform-utils band cut (host 71.5K->~69.1K) rebased floor (was 71_000); */ /* [AME C499] floor re-pin: C499 execute/abort/telemetry family cut (host 78.9K->71.5K) rebased floor (was 78,000); */ /* [AME C484] floor re-pin: C483 nut-loader (95.1K->86.5K) + C484 enabled-set (86.5K->82.3K) cuts re-based floor (was 87,000) */ // C318 GTS-extract + dead-zone cut rebased this band (was 91000-96500, C318 cut 96206->88291) ;  C111 Band D cut rebased this band (Band D cut, was 96000-98500); // C110 Band C cut rebased this band (was 105500-108400) // C109 Band E cut set this band (r105/r106 G7 rebased to match)
  expect(bytes).toBeLessThan(92_500); // 2026-10-29 window-port re-pin: 9a4889016 _execPS argv hardening grew TE to 92,085B (+110B, cf. u6 m-64380a85 precedent); // C318 ceiling = 90KB red line enforcement (was 96_500); //  u6 m-64380a85 re-pin: 40c5171e governance wiring grew TE to 93,874B past 93.5K (+3K step, cf. C221 engine.js re-pin)
});
