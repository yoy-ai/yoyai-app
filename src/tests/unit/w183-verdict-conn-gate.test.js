/**
 * W183 / C9h — a green verdict may not survive an overridden conn-diag gate.
 *
 * THE BUG (real, found in W182, fixed here):
 *   verdictOf() derived the strongest claim in the whole tool —
 *     'DEPLOYED + VERIFIED - live site == repo. Safe to say "this fix is live".'
 *   — from `code === 0 && uploaded && gateGreen` and NEVER read report.connGate.
 *   conn-gate-preflight.js returns allowed:true + forced:true when
 *   --allow-conn-regression ships a RED gate (lines 327-345), so the documented
 *   escape hatch produced the very claim the gate exists to prevent. That is the
 *   W173 hole (exit code treated as evidence) reopened one layer up.
 *
 * HOW THIS TEST AVOIDS BEING DECORATION:
 *   It does not regex the source for wishful strings. It EXTRACTS the real
 *   verdictOf() out of deploy.js and CALLS it with fabricated reports, so the
 *   truth table below is the function's actual behaviour. Test 12 then runs the
 *   same table against deploy.js.BEFORE — the pre-fix bytes — and requires it to
 *   FAIL. A test that cannot fail on the old code proves nothing (W180 lesson:
 *   three self-corrections in one wave, all "my check was wrong").
 */
// vitest.config.js sets globals:true and vitest is ESM-only, so no require('vitest').
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const DEPLOY = path.join(REPO, "scripts/chat-link-rig/deploy.js");
// W212/P2: pre-fix fixtures are tracked in-repo; resolver is portable + fail-closed
// (CHATLINK_EVIDENCE_ROOT > src/tests/fixtures/chatlink > legacy workspace path).
const { resolveEvidenceFixture } = require("../fixtures/chatlink/evidence-fixture");
const { extractVerdictOf } = require("./helpers/verdict-extract");
const BEFORE = resolveEvidenceFixture("W183", "deploy.js.BEFORE");

const src = fs.readFileSync(DEPLOY, "utf8");

// The factory BINDS report: extractVerdictOf(src)(report) returns verdictOf.
// Calling the factory with no report leaves `report` undefined inside the closure
// (self-correction #1 in W183: 7 behavioural tests failed with 'Cannot read
//  properties of undefined (reading \'deploy\')' before this was fixed).
const factory = extractVerdictOf(src);
const call = (report, code, ran) => factory(report)(code, ran);

/** Fabricate the report shapes deploy.js actually builds. */
function mkReport({ uploaded, gateExit, conn }) {
  const report = { preflight: [], deploy: null, gate: null, localGate: null, connGate: null };
  report.deploy = uploaded ? { status: "SUCCESS", exit: 0 } : { status: "DRY_RUN", exit: null };
  report.gate = typeof gateExit === "number" ? { exit: gateExit, base: "x", summary: "" } : null;
  report.connGate = conn || null;
  return report;
}

const GREEN_CONN = {
  allowed: true,
  blocked: false,
  forced: false,
  verdict: "PASS",
  exitCode: 0,
  tally: { PASS: 11, FAIL: 0, INFO: 2 },
};
const FORCED_CONN = {
  allowed: true,
  blocked: false,
  forced: true,
  verdict: "FAIL",
  exitCode: 1,
  tally: { PASS: 9, FAIL: 2, INFO: 2 },
};

describe("W183 / C9h — verdict must consult report.connGate", () => {
  // ------------------------------------------------------------------ structural
  describe("structural: the conn gate is read, and the green branch is guarded", () => {
    it("1. verdictOf reads report.connGate exactly once and derives forced/verdict", () => {
      expect(src.split("const cg = report.connGate || null;").length - 1).toBe(1);
      expect(src).toContain("const connForced = !!(cg && cg.forced === true);");
      expect(src).toContain("const connVerdict = cg && typeof cg.verdict === 'string' ? cg.verdict : null;");
    });

    it("2. the green branch is guarded by !connForced (defence in depth, not only ordering)", () => {
      // W185 note: pinning the WHOLE condition string made this a false red the
      // moment a second guard (!localForced) was appended to the same condition —
      // the guard was still there, the assertion was just brittle. Bind instead to
      // the actual green claim: take the 'if (' that guards the DEPLOYED + VERIFIED
      // return and require it to carry !connForced.
      const claimAt = src.indexOf("text: 'DEPLOYED + VERIFIED");
      expect(claimAt).toBeGreaterThan(-1);
      const openAt = src.lastIndexOf("if (", claimAt);
      expect(openAt).toBeGreaterThan(-1);
      const condition = src.slice(openAt, src.indexOf("{", openAt));
      expect(condition).toContain("uploaded && gateGreen");
      expect(condition).toContain("!connForced");
    });

    it("3. a forced+uploaded+greenGate branch exists AND precedes the green branch", () => {
      const forced = "if (connForced && uploaded && gateGreen) {";
      expect(src.split(forced).length - 1).toBe(1);
      expect(src.indexOf(forced)).toBeLessThan(src.indexOf("uploaded && gateGreen && !connForced"));
    });

    it("4. the forced+notUploaded branch precedes the PREFLIGHT_ONLY branch", () => {
      const a = "if (connForced && !uploaded) {";
      const b = "if (base.ran === 'PREFLIGHT_ONLY' || dep.status === 'DRY_RUN' || dep.status === 'NOT_RUN') {";
      expect(src.split(a).length - 1).toBe(1);
      expect(src.split(b).length - 1).toBe(1);
      expect(src.indexOf(a)).toBeLessThan(src.indexOf(b));
    });

    it("5. finish() carries an order-independent refusal, and claim is reassignable", () => {
      expect(src.split("let claim = verdictOf(code, ran);").length - 1).toBe(1);
      const fin = src.indexOf("function finish(code, ran) {");
      const guard = src.indexOf("REFUSING A GREEN CLAIM");
      expect(fin).toBeGreaterThan(-1);
      expect(guard).toBeGreaterThan(fin);
      expect(src).toContain("if (claim && claim.level === 'ok' && cgInFinish && cgInFinish.forced === true) {");
    });

    it("6. the verdict publishes which state the conn gate was in", () => {
      expect(src).toContain("base.connGate = connGateState;");
      expect(src).toContain(
        "const connGateState = !cg ? 'not-run' : (connForced ? 'overridden' : (cg.allowed ? 'green' : 'red'));",
      );
    });
  });

  // ------------------------------------------------------------------ behaviour
  describe("behaviour: the real verdictOf truth table", () => {
    it("7. CONTROL — a clean deploy is still allowed to claim the fix is live", () => {
      const v = call(mkReport({ uploaded: true, gateExit: 0, conn: GREEN_CONN }), 0, "DEPLOY");
      expect(v.level).toBe("ok");
      expect(v.text).toContain("DEPLOYED + VERIFIED");
      expect(v.text).toContain("Safe to say");
      expect(v.connGate).toBe("green");
    });

    it("8. THE BUG — forced regression + live gate green must NOT produce the green claim", () => {
      const v = call(mkReport({ uploaded: true, gateExit: 0, conn: FORCED_CONN }), 0, "DEPLOY");
      expect(v.level).toBe("bad");
      expect(v.text).toContain("DEPLOYED OVER A PRODUCT REGRESSION");
      expect(v.text).not.toContain("Safe to say");
      expect(v.text).not.toContain("DEPLOYED + VERIFIED");
      expect(v.connGate).toBe("overridden");
      // the operator must be able to see WHICH verdict was overridden
      expect(v.text).toContain("FAIL");
    });

    it("9. dry-run over a red card must not borrow PREFLIGHT CLEAN (it uploaded nothing)", () => {
      const v = call(mkReport({ uploaded: false, gateExit: null, conn: FORCED_CONN }), 0, "PREFLIGHT_ONLY");
      expect(v.level).toBe("bad");
      expect(v.text).toContain("NOTHING WAS UPLOADED, BUT THE CARD IS REGRESSED");
      expect(v.text).not.toContain("PREFLIGHT CLEAN");
      expect(v.text).not.toContain("DEPLOYED");
    });

    it("10. CONTROL — a clean dry-run still says PREFLIGHT CLEAN (no false red)", () => {
      const v = call(mkReport({ uploaded: false, gateExit: null, conn: GREEN_CONN }), 0, "PREFLIGHT_ONLY");
      expect(v.level).toBe("ok");
      expect(v.text).toContain("PREFLIGHT CLEAN");
      expect(v.text).toContain("nothing was uploaded");
    });

    it("11. CONTROL — --verify-only never runs the conn gate; absence must not fake a red", () => {
      const v = call(mkReport({ uploaded: true, gateExit: 0, conn: null }), 0, "DEPLOY");
      expect(v.level).toBe("ok");
      expect(v.connGate).toBe("not-run");
    });

    it("12. an uploaded run whose LIVE gate is red still refuses the claim (unchanged path)", () => {
      const v = call(mkReport({ uploaded: true, gateExit: 1, conn: FORCED_CONN }), 1, "DEPLOY");
      expect(v.level).toBe("bad");
      expect(v.text).not.toContain("Safe to say");
    });

    it("13b. W184/C9i — exit 6 is named as a PRODUCT block, never UNKNOWN OUTCOME", () => {
      const v = call(mkReport({ uploaded: false, gateExit: null, conn: FORCED_CONN }), 6, "BLOCKED_CONN_DIAG");
      expect(v.level).toBe("bad");
      expect(v.text).toContain("BLOCKED BEFORE UPLOAD");
      expect(v.text).not.toContain("UNKNOWN OUTCOME");
      expect(v.text).toContain("NOTHING was sent to Cloudflare"); // case matters (self-correction #4)
    });

    it("13c. W184/C9i — code 6 alone is enough to avoid the UNKNOWN OUTCOME branch", () => {
      const v = call(mkReport({ uploaded: false, gateExit: null, conn: null }), 6, undefined);
      expect(v.text).toContain("BLOCKED BEFORE UPLOAD");
      expect(v.text).not.toContain("UNKNOWN OUTCOME");
    });

    it("13. a non-zero exit with a forced regression can never be green", () => {
      const v = call(mkReport({ uploaded: true, gateExit: 0, conn: FORCED_CONN }), 1, "DEPLOY");
      expect(v.level).toBe("bad");
      expect(v.text).not.toContain("Safe to say");
    });
  });

  // ------------------------------------------------------------------ teeth
  const hasBefore = fs.existsSync(BEFORE);
  // W183 self-correction #2: this path first resolved one level too high and both
  // teeth tests SKIPPED — a silent skip is the same disease as a check that
  // stopped counting. Assert the file exists so a skip can never look like proof.
  it("0. the pre-fix bytes are present (a skipped teeth test is not evidence)", () => {
    expect(hasBefore, "missing BEFORE at " + BEFORE).toBe(true);
  });
  (hasBefore ? describe : describe.skip)("has teeth: the pre-fix bytes must FAIL this suite", () => {
    it("14. deploy.js.BEFORE still prints the green claim for a forced regression", () => {
      const oldSrc = fs.readFileSync(BEFORE, "utf8");
      const oldFactory = extractVerdictOf(oldSrc);
      const oldReport = { deploy: { status: "SUCCESS", exit: 0 }, gate: { exit: 0 }, connGate: FORCED_CONN };
      const v = oldFactory(oldReport)(0, "DEPLOY");
      expect(v.level).toBe("ok");
      expect(v.text).toContain("DEPLOYED + VERIFIED");
      expect(v.text).toContain("Safe to say");
    });

    it("15. deploy.js.BEFORE has none of the W183 guards (so test 8 could not have passed on it)", () => {
      const oldSrc = fs.readFileSync(BEFORE, "utf8");
      // W183 self-correction #3: the BEFORE file is the post-W182 bytes, so it DOES
      // contain `report.connGate = connGateBeforeUpload();` in main() — asserting a
      // file-wide absence was MY rule being wrong, not the product. Scope the claim
      // to the function that actually makes the claim: verdictOf().
      const oldVerdict = oldSrc.slice(oldSrc.indexOf("function verdictOf("), oldSrc.indexOf("\nfunction finish("));
      expect(oldVerdict.length).toBeGreaterThan(0);
      expect(oldVerdict).not.toContain("connGate");
      expect(oldVerdict).not.toContain("connForced");
      expect(oldVerdict).toContain("if (code === 0 && base.ran === 'DEPLOY' && uploaded && gateGreen) {");
    });
  });
});
