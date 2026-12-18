/**
 * r106 — tool-executor.js Band B code-intelligence family split contract (AME Cycle 107)
 *
 * Contract: eight switch arms (analyze_project / query_project / impact_analysis /
 * search_code / check_syntax / edit_file / module_map / project_report) moved
 * byte-for-byte from ToolExecutor._executeToolCore into
 * src/tool-handlers/executor-code-intel-family.js (applyCodeIntelFamily mixin),
 * per C105b recon blueprint (Band B).
 *
 * Zone definition — SHARED with the C107 surgery script (C106 lesson: surgery
 * zone and guard test zone must use the SAME inclusive/exclusive definition):
 *   zone = the line containing 'case "analyze_project": {' (INCLUSIVE)
 *   through the line immediately BEFORE the line containing
 *   '// case_file — consolidated' (that comment line EXCLUSIVE).
 *
 * Guards:
 *   G1  mixin switch zone pinned by sha256 (was: byte-for-byte against the
 *       pre-split .bak; that artifact is pruned by backups/ retention, which had
 *       silently degraded this guard to test.skip — debt 2026-11-13)
 *   G2  all eight case labels ALSO stay in tool-executor.js dispatch — r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require both)
 *   G4b runtime behaviour: analyze_project dirPath guard intact (no side effects)
 *   G5  family body literals really left the main file
 *   G6  deps injection: _getProjectIntel / _getReportEngine passed by reference,
 *       never redefined
 *   G7  TE byte band — post-split size stays split (anti-regrowth; r105 G7 was
 *       rebased to the same band this cycle)
 */
const { createHash } = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-code-intel-family.js");
const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");

// [debt 2026-11-13] The zone is pinned by sha256 instead of against
// backups/tool-executor.js.pre-c107-bandB-split-20261020.bak. That .bak is a
// one-shot migration artifact under backups/, which retention prunes (r44
// lesson) — once it aged out this guard degraded to test.skip and the
// "arms byte-identical" contract silently stopped being enforced. A hash pin
// cannot age out, so the guard can no longer go vacuous.
// [debt 2026-11-16, beat 1014] re-pinned again: 9 raw fs call sites in the zone
// routed through module-scope _fs* single owners (#3232 idiom, eslint 10->0).
// Arm behaviour unchanged; the pin still means "no unintentional drift".
// [debt 2026-11-13, PR beat] re-pinned ON PURPOSE: the zone was de-duplicated
// (5 hand-copied pi-call try/catch bodies -> one _piCall owner; 4 no-op catches
// -> one bounded _opt note owner). The pin still means "no unintentional drift
// in the family bodies" — it was re-pinned only after the change was verified
// against the covering suites, never to make a red test green.
// [debt 2026-11-17, beat 0714] re-pinned ON PURPOSE: PR #3538 routed this
// family's fs calls through the boundary-fs owner (nlfs moved, not muted):
// module-top _fs* owners rewritten fs.* -> boundary.*, and the single in-zone
// literal fs.copyFileSync(resolved, bak) -> boundary.copy(resolved, bak).
// Arm bodies otherwise byte-unchanged (zone diff reviewed line-by-line);
// absence guard still 1 require (path-suggest). Same-PR re-pin doctrine.
const ZONE_SHA256 = "cb1bbf0f66fc055698fa97839ece340464feea29a406417a729bf84a7195b228";

const EIGHT = [
  "analyze_project",
  "query_project",
  "impact_analysis",
  "search_code",
  "check_syntax",
  "edit_file",
  "module_map",
  "project_report",
];

function findLine(lines, needle, from) {
  const i = lines.findIndex((l, k) => k >= (from || 0) && l.includes(needle));
  if (i === -1) throw new Error("anchor missing: " + needle);
  return i;
}

describe("r106: tool-executor Band B code-intelligence split (AME C107)", () => {
  test("G1: mixin switch zone matches its sha256 pin (no .bak dependency)", () => {
    // Zone definition (unchanged, C106 lesson: one shared definition):
    // the line after 'switch (toolName) {' through the line before '      default:'.
    const mixLines = mixin.split("\n");
    const m0 = findLine(mixLines, "switch (toolName) {");
    const m1 = findLine(mixLines, "      default:", m0 + 1);
    const zoneText = mixLines.slice(m0 + 1, m1).join("\n");

    expect(createHash("sha256").update(zoneText).digest("hex")).toBe(ZONE_SHA256);

    // absence guard (kept): only the pinned path-suggest require may appear in
    // the zone — a new inline require() here is how arm bodies drift.
    expect((zoneText.match(/require\(/g) || []).length).toBe(1);
    expect(zoneText).toContain('require("../runtime/path-suggest")');
  });

  test("G2: all eight case labels stay in main-file dispatch (C39 vacuous rule)", () => {
    for (const label of EIGHT) {
      expect(te).toMatch(new RegExp('case "' + label + '":'));
    }
  });

  test("G3: thin delegator + mixin require + apply wired in TE", () => {
    expect(te).toContain("return await this._caseCodeIntelFamily(toolName, args);");
    expect(te).toContain('const { applyCodeIntelFamily } = require("./tool-handlers/executor-code-intel-family");');
    expect(te).toContain("applyCodeIntelFamily(ToolExecutor, { _getProjectIntel, _getReportEngine });");
  });

  test("G4a: mixin applies at runtime — prototype method exists", () => {
    const { ToolExecutor } = require(TE);
    const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "r106-smoke") });
    expect(typeof ex._caseCodeIntelFamily).toBe("function");
  });

  test("G4b: analyze_project dirPath guard behaviour intact", async () => {
    const { ToolExecutor } = require(TE);
    const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "r106-smoke") });
    const r = await ex._caseCodeIntelFamily("analyze_project", {});
    expect(r).toEqual({ success: false, error: "dirPath is required" });
    const d = await ex._caseCodeIntelFamily("no_such_family_tool", {});
    expect(d).toEqual({ success: false, error: "Tool not implemented: no_such_family_tool" });
  });

  test("G5: family body literals really left the main file", () => {
    expect(te).not.toContain("Inline edit via edit_file tool");
    expect(te).not.toContain("Report Engine not available");
    expect(te).not.toContain("Shrink guard: file has");
    expect(mixin).toContain("Inline edit via edit_file tool");
    expect(mixin).toContain("Report Engine not available");
    expect(mixin).toContain("Shrink guard: file has");
  });

  test("G6: deps injection — _getProjectIntel/_getReportEngine by reference, never redefined", () => {
    expect(mixin).toContain("deps._getProjectIntel");
    expect(mixin).toContain("deps._getReportEngine");
    expect(mixin).not.toContain("function _getProjectIntel(");
    expect(mixin).not.toContain("function _getReportEngine(");
    // the live helpers keep their single definitions in TE top-level
    expect(te).toContain("function _getProjectIntel() {");
    expect(te).toContain("function _getReportEngine() {");
  });

  test("G7: TE byte band — split stays split (anti-regrowth)", () => {
    const bytes = Buffer.byteLength(te, "utf8");
    expect(bytes).toBeGreaterThan(
      30_000 /* [AME C749] [C752] sync-bidi 2ea8b4cf3 window/main converge (TE 32,886B -> 30,722B) rebased floor (was 32_000 C749); */ /* [AME C749] floor re-pin: C748 1a0501171 deliverable dedup gate extract (TE 34,475B -> 32,886B via tool-handlers/executor-deliverable-dedup.js) rebased floor (was 34_000 u647-era); */,
    ); /* [AME u647] floor re-pin: u647 ctor-init family cut (TE 43,159B -> 34,463B via src/tool-executor-ctor-family.js, boss-unlocked u212) rebased floor (was 39_500); */ /* [AME C600] floor re-anchor: PR #1054 merge (TE pins re-anchored to merged size) + C547b/C548 dead-require sweep shrank TE 41,399B->40,009B below the C554 floor; G7s red on every gate since (reverted-merge drift class, cf. C579 G1 loss); re-anchored with headroom (was 41_000); */ /* [AME C554] floor re-pin: C554 prelude band cut (host 60,163B->41,399B) rebased floor (was 59_000); */ /* [AME C520] floor re-pin: C520 dynamic default arm cut (host 60,367B->59,164B) rebased floor (was 59_500); */ /* [AME C517] floor re-pin: C517 Band G planner-critic family cut (host 64,972B->61,966B) rebased floor (was 62_500); */ /* [AME C516] floor re-pin: C516 Band F a11y/approval family cut (host 69,036B->64,972B) rebased floor (was 68_500); */ /* [AME C500] floor re-pin: C500 platform-utils band cut (host 71.5K->~69.1K) rebased floor (was 71_000); */ /* [AME C499] floor re-pin: C499 execute/abort/telemetry family cut (host 78.9K->71.5K) rebased floor (was 78,000); */ /* [AME C484] floor re-pin: C483 nut-loader (95.1K->86.5K) + C484 enabled-set (86.5K->82.3K) cuts re-based floor (was 87,000) */ // C318 GTS-extract + dead-zone cut rebased this band (was 91000-96500, C318 cut 96206->88291) ;  C111 Band D cut rebased this band (Band D cut, was 96000-98500); // C110 Band C cut rebased this band (was 105500-108400) // C109 Band E cut rebased this band (was 108500-111000)
    expect(bytes).toBeLessThan(92_500); // 2026-10-29 window-port re-pin: 9a4889016 _execPS argv hardening grew TE to 92,085B (+110B, cf. u6 m-64380a85 precedent); // C318 ceiling = 90KB red line enforcement (was 96_500); //  u6 m-64380a85 re-pin: 40c5171e governance wiring grew TE to 93,874B past 93.5K (+3K step, cf. C221 engine.js re-pin)
  });
});
