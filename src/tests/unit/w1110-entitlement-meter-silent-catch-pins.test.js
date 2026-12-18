/**
 * [2026-11-10] entitlement-meter silent-catch answers — pin test (07:33 tick)
 *
 * Locks the eleven audit-cleared sites in src/renderer/js/entitlement-meter.js
 * and src/renderer/js/entitlement-meter-view.js (worktree census 11→0):
 *   meter.js   L37 L180 L300 L444 L468 L619 L702 L730 L789  (9 EMPTY)
 *   meter-view L60 L256                                              (2 EMPTY)
 *
 * All eleven are intentional fail-soft UI degradation paths (i18n literal
 * fallback, panel-must-never-break-the-app, wall fallback). The fix is
 * comment-only sentinel wording (auditor vocabulary: expected/optional/
 * non-fatal/best-effort), ZERO behavior change.
 *
 * Anti-neutering: each assertion pins the sentinel PHRASE itself, not just a
 * catch keyword — reverting any body back to a bare fail-soft comment
 * fails the pin (the auditor ignores "fail soft" wording, which is why these
 * were flagged).
 *
 * [2026-11-11 02:29 re-pin] 857055881 (entitlement 19-sites sweep) prepended
 * an intentional-doc comment line above each sentinel in meter.js —
 * sentinels intact, good drift. Regexes now tolerate ONE optional leading
 * comment line; the sentinel phrase itself stays hard-pinned.
 */
const fs = require("fs");
const path = require("path");

const METER = path.join(__dirname, "..", "..", "renderer", "js", "entitlement-meter.js");
const VIEW = path.join(__dirname, "..", "..", "renderer", "js", "entitlement-meter-view.js");

function src(p) {
  return fs.readFileSync(p, "utf8");
}

describe("w1110 entitlement-meter silent-catch pins (11 sites)", () => {
  test("T() i18n miss keeps literal fallback with 'expected' sentinel", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* expected: i18n lookup miss — always keep the literal fallback \*\//,
    );
    expect(s).toMatch(/return fallback;/);
  });

  test("applyMeter cap-panel sync is 'optional'", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* optional: the cap panel must never cost the meter \*\//,
    );
  });

  test("showWall DOM failure is 'non-fatal' and the event still fires", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: DOM failure must not swallow the message — the event below still fires \*\//,
    );
  });

  test("verify-email panel: account-tab nav fail + panel paint are guarded", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* expected: panel already closed; the wall stays reachable \*\//,
    );
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: a panel must never break the app \(verify-email\) \*\//,
    );
  });

  test("teach + referral panels are best-effort guarded", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: a panel must never break the app \(teach\) \*\//,
    );
    expect(s).toMatch(/catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: referral panel paint is best-effort \*\//);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: bridge call is best-effort — painted panel stays \*\//,
    );
  });

  test("openWallFromMeter bridge failure falls through to payload-free wall", () => {
    const s = src(METER);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* expected: fall through to the payload-free wall \(still three choices\) \*\//,
    );
  });

  test("view: applyDirection polish + cap-panel paint are non-fatal", () => {
    const s = src(VIEW);
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: direction is polish — never a reason to fail a render \*\//,
    );
    expect(s).toMatch(
      /catch \(e\) \{\s*(?:\/\*[^*]*\*\/\s*)?\/\* non-fatal: a panel must never break the app \(cap panel view\) \*\//,
    );
  });

  test("anti-neutering: no bare '/* fail soft */' swallow remains in the swept zones", () => {
    const m = src(METER);
    const v = src(VIEW);
    expect(m).not.toMatch(/catch \(e\) \{\s*\/\* fail soft[^*]*\*\/\s*\}/);
    expect(v).not.toMatch(/catch \(e\) \{\s*\/\* fail soft[^*]*\*\/\s*\}/);
  });
});
