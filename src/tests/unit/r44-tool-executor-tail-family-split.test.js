/**
 * r44 — tool-executor.js tail-family split contract (AME Cycle 39)
 *
 * Contract: two switch-arm families (git_*+run_tests, email/calendar) moved
 * byte-for-byte from ToolExecutor._executeToolCore into
 * src/tool-handlers/executor-tail-family.js (applyExecutorTailFamily mixin).
 *
 * Guards:
 *   G1  zone bytes are byte-identical to the .bak snapshot arms (lossless)
 *   G2  every case label from the .bak snapshot STILL exists in the live
 *       tool-executor.js dispatch — r14 ghost-guard / dispatch-parity scan
 *       the MAIN file only; labels must not exclusively live in the mixin
 *       (vacuous-degradation guard, Cycle 18 lesson)
 *   G3  thin delegators + mixin require + apply call are wired in TE
 *   G4  prototype methods exist at runtime (require both modules)
 *   G5  no family body literals remain duplicated in TE (body really moved)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-tail-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c39-tail-split-20261018.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");
// The .bak is a one-shot migration artifact inside backups/, which gets pruned.
// Hard-reading it here crashed the ENTIRE suite (ENOENT at require time) the
// moment the file aged out — taking G3–G6 down with it even though they don't
// need it. Read defensively and explicitly skip the two snapshot-dependent
// guards below (G1/G2) when it is absent, so the skip is visible, not silent.
const HAS_BAK = fs.existsSync(BAK);
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

// ── helpers ──────────────────────────────────────────────────────────────
function zoneBetweenLines(text, startAnchor, endAnchor) {
  const lines = text.split("\n");
  const s = lines.indexOf(startAnchor);
  const e = lines.indexOf(endAnchor);
  if (s === -1) throw new Error("start anchor missing: " + startAnchor);
  if (e === -1) throw new Error("end anchor missing: " + endAnchor);
  if (e <= s) throw new Error("end anchor before start");
  return lines.slice(s, e).join("\n");
}
function caseLabels(text) {
  return new Set([...text.matchAll(/case "([a-z_][a-z0-9_]*)":/g)].map((m) => m[1]));
}

describe("r44: tool-executor tail-family split (AME C39)", () => {
  const SWITCH_OPEN = "    switch (toolName) {";
  const DEF = "      default:";

  testBak("G1: mixin zones are byte-identical to .bak arms (lossless move)", () => {
    // Z1 from the backup: git_status case .. line before research_topic
    const bakZ1 = zoneBetweenLines(bak, '      case "git_status": {', '      case "research_topic": {');
    // Z1 embedded in the mixin: same start anchor .. line before its default arm
    const mixZ1 = zoneBetweenLines(mixin, '      case "git_status": {', "      default:");
    expect(mixZ1).toBe(bakZ1);

    // Z3 from the backup: email banner .. line before create_pdf banner
    const bakZ3 = zoneBetweenLines(
      bak,
      "      // ── AI Email & Calendar Assistant ──────────────────────────────",
      "      // ── create_pdf (alias to _createPdf) ─────────────────────",
    );
    // Z3 embedded in the mixin: same banner .. line before ITS default arm
    // (search the default AFTER the banner so we skip Z1's default)
    const mixinLines = mixin.split("\n");
    const bannerIdx = mixinLines.indexOf("      // ── AI Email & Calendar Assistant ──────────────────────────────");
    const defIdx = mixinLines.indexOf("      default:", bannerIdx + 1);
    expect(bannerIdx).toBeGreaterThan(-1);
    expect(defIdx).toBeGreaterThan(bannerIdx);
    const mixZ3 = mixinLines.slice(bannerIdx, defIdx).join("\n");
    expect(mixZ3).toBe(bakZ3);
  });

  testBak("G2: every .bak case label still exists in live TE dispatch (no ghost-label drift)", () => {
    const bakCases = caseLabels(bak);
    const teCases = caseLabels(te);
    expect(bakCases.size).toBeGreaterThan(80);
    const lost = [...bakCases].filter((c) => !teCases.has(c));
    expect(lost).toEqual([]);
  });

  test("G3: thin delegators + mixin wiring present in TE", () => {
    expect(te).toContain('require("./tool-handlers/executor-tail-family")');
    expect(te).toContain("applyExecutorTailFamily(ToolExecutor, { _yoyPyBin })");
    expect(te).toContain("this._caseGitTestsFamily(toolName, args)");
    expect(te).toContain("this._caseEmailCalendarFamily(toolName, args)");
    // labels used by the delegators (r14/dispatch-parity keep seeing them)
    for (const lbl of [
      "git_status",
      "git_diff",
      "git_commit",
      "git_log",
      "run_tests",
      "email_read",
      "email_submit_draft",
      "calendar_today",
      "calendar_create_event",
    ]) {
      expect(te).toContain(`case "${lbl}":`);
    }
    // excluded-on-purpose arms stay in TE (live-let refs)
    for (const lbl of ["plan_project", "review_code", "challenge_decision", "research_topic"]) {
      expect(te).toContain(`case "${lbl}":`);
    }
  });

  test("G4: prototype methods exist at runtime", () => {
    const { ToolExecutor } = require(TE);
    expect(typeof ToolExecutor).toBe("function");
    expect(typeof ToolExecutor.prototype._caseGitTestsFamily).toBe("function");
    expect(typeof ToolExecutor.prototype._caseEmailCalendarFamily).toBe("function");
    const { applyExecutorTailFamily } = require(MIXIN);
    expect(typeof applyExecutorTailFamily).toBe("function");
  });

  test("G5: family bodies really moved (no leftover in TE)", () => {
    expect(te).not.toContain("git_log failed: ");
    expect(te).not.toContain("Approval Gateway module not available");
    expect(te).not.toContain("Calendar Intelligence module not available");
    // _yoyPyBin stays in TE (deps closure), mixin must not own a copy
    expect(te).toContain("function _yoyPyBin() {");
    expect(mixin).not.toContain("function _yoyPyBin() {");
    expect(mixin).toContain("const _yoyPyBin = deps._yoyPyBin;");
  });

  test("G6: mixin has no relative './' require of TE-internal modules (relocation-safe)", () => {
    const mixinRequires = [...mixin.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    for (const r of mixinRequires) {
      expect(r.startsWith("./")).toBe(false);
    }
  });
});
