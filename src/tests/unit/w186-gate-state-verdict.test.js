/**
 * W186 / C9k - the post-deploy gate has a THREE-valued exit contract, so it
 * needs a three-valued verdict. "Could not verify" is not "live site drifted".
 *
 * THE BUGS (proven with real runs, not by reading code):
 *   1) deploy-gate.js finish(): code = 0 IN_SYNC / 1 DRIFT (checks ran, failed)
 *      / 2 ERROR (crash, network, config - also main().catch). Real run:
 *        node scripts/chat-link-rig/deploy-gate.js --base=https://nonexistent-xyz-12345.invalid
 *        -> "VERDICT: ERROR - gate could not complete (network/config)", exit=2
 *   2) node scripts/chat-link-rig/deploy.js --verify-only --base=<same> --json
 *        -> gate.exit=2, nothing uploaded, verdict = "UNKNOWN OUTCOME (exit 1)"
 *      i.e. it sends a human hunting a deploy bug that does not exist (the W184
 *      exit-6 shape again).
 *   3) same truth table with uploaded:true, driven through the REAL verdictOf:
 *        -> "UPLOADED BUT GATE FAILED - live != repo (gate exit 2)"
 *      A drift claim about a check that never completed.
 *   4) --dry-run --skip-gate reaches finish(1,'UNVERIFIED') while
 *      report.deploy.status is DRY_RUN, so the decided outcome fell into the
 *      PREFLIGHT_ONLY/DRY_RUN catch-all and printed PREFLIGHT CLEAN ("this
 *      proves the artifact is ready to ship") for a run that declined to prove
 *      anything (W185 P5 disease: catch-all outranking a decided outcome).
 *   5) report.gate had no owner in the verdict object at all: connGate/localGate
 *      got explicit states in W183/W185, the live gate did not, so a machine
 *      consumer saw verified:false with no reason and --skip-gate lived only in
 *      prose.
 *
 * HOW THIS TEST AVOIDS BEING DECORATION:
 *   It EXTRACTS the real verdictOf() from deploy.js and calls it with fabricated
 *   reports - no regex-wishing, no reimplementation of the logic under test.
 *   The last test drives the SAME truth table against evidence/W186/deploy.js.BEFORE
 *   (pre-fix bytes) and REQUIRES it to fail. A test that cannot fail on the old
 *   code proves nothing.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const DEPLOY = path.join(REPO, "scripts/chat-link-rig/deploy.js");
// W212/P2: pre-fix fixtures are tracked in-repo; resolver is portable + fail-closed
// (CHATLINK_EVIDENCE_ROOT > src/tests/fixtures/chatlink > legacy workspace path).
const { resolveEvidenceFixture } = require("../fixtures/chatlink/evidence-fixture");
const { extractVerdictOf } = require("./helpers/verdict-extract");
const BEFORE = resolveEvidenceFixture("W186", "deploy.js.BEFORE");

const src = fs.readFileSync(DEPLOY, "utf8");

/** Pull the REAL finish() body so the order-independent backstop can be checked. */
function extractFinish(source) {
  const start = source.indexOf("function finish(");
  if (start === -1) throw new Error("finish not found");
  const end = source.indexOf("\nfunction main(", start + 1);
  if (end === -1) throw new Error("end of finish not found");
  return source.slice(start, end);
}

const call = (report, code, ran) => extractVerdictOf(src)(report)(code, ran);

const greenConn = { allowed: true, forced: false, reason: "OK", verdict: "PASS" };
const greenLocal = { allowed: true, forced: false, reason: "OK", verdict: "LOCAL_ONLY" };

/** Fabricate the report shapes deploy.js actually builds. */
function mkReport({ uploaded = true, gate = null, conn = greenConn, local = greenLocal } = {}) {
  return {
    preflight: [],
    deploy: uploaded ? { status: "SUCCESS", exit: 0 } : null,
    gate: gate,
    localGate: local,
    connGate: conn,
  };
}

const gateGreen = { exit: 0, base: "x", summary: "VERDICT: IN SYNC" };
const gateRed = { exit: 1, base: "x", summary: "VERDICT: DRIFT" };
const gateCrash = { exit: 2, base: "x", summary: "VERDICT: ERROR - gate could not complete" };
const gateCrashed127 = { exit: 127, base: "x", summary: "cannot find module" };
const gateSkipped = { status: "SKIPPED" };

describe('W186/C9k - the live gate has its own state, and "could not verify" is not drift', () => {
  it("0. pre-fix bytes are present (so the teeth test cannot silently skip)", () => {
    expect(fs.existsSync(BEFORE)).toBe(true);
    const before = fs.readFileSync(BEFORE, "utf8");
    // Pre-fix: no gate state was written and exit>=2 fell into the drift branch.
    expect(/base\.gate = gateState/.test(before)).toBe(false);
    expect(/gateState === 'error'/.test(before)).toBe(false);
  });

  // ---- P1: report.gate gets an owner in the verdict object -----------------
  it('1. gate exit 0 -> base.gate "green"', () => {
    const v = call(mkReport({ gate: gateGreen }), 0, "DEPLOY");
    expect(v.gate).toBe("green");
    expect(v.level).toBe("ok");
  });

  it('2. gate exit 1 -> base.gate "red"', () => {
    const v = call(mkReport({ gate: gateRed }), 1, "DEPLOY");
    expect(v.gate).toBe("red");
    expect(v.level).toBe("bad");
  });

  it('3. gate exit 2 (could not complete) -> base.gate "error"', () => {
    expect(call(mkReport({ gate: gateCrash }), 1, "DEPLOY").gate).toBe("error");
  });

  it('4. gate exit 127 (crashed / missing module) -> base.gate "error"', () => {
    expect(call(mkReport({ gate: gateCrashed127 }), 1, "DEPLOY").gate).toBe("error");
  });

  it('5. --skip-gate ({status:"SKIPPED"}) -> base.gate "skipped"', () => {
    expect(call(mkReport({ gate: gateSkipped }), 1, "UNVERIFIED").gate).toBe("skipped");
  });

  it('6. gate never ran (report.gate null) -> base.gate "not-run"', () => {
    expect(call(mkReport({ gate: null }), 1, "DEPLOY").gate).toBe("not-run");
  });

  // ---- P2: a gate that never decided drift may not be reported as drift ----
  it('7. uploaded + gate crashed: says verification did not run, never "live != repo"', () => {
    const v = call(mkReport({ gate: gateCrash }), 1, "DEPLOY");
    expect(v.text).toContain("VERIFICATION DID NOT RUN");
    // The new prose QUOTES 'live != repo' only inside an explicit negation
    // ("This is NOT \"live != repo\""), so assert on the ASSERTING form that the
    // drift branch produces, not on the bare words (W183 self-correction #4:
    // a substring assertion that collides with its own fix is a broken test).
    expect(v.text).not.toContain("live != repo (gate exit");
    expect(v.text).toContain("This is NOT");
    expect(v.level).toBe("bad");
    expect(v.uploaded).toBe(true);
    expect(v.verified).toBe(false);
    expect(v.live).toBe(false);
  });

  it('8. nothing uploaded + gate crashed: no "UNKNOWN OUTCOME", no drift claim', () => {
    const v = call(mkReport({ uploaded: false, gate: gateCrash }), 1, "DEPLOY");
    expect(v.text).toContain("VERIFICATION DID NOT RUN");
    expect(v.text).not.toContain("UNKNOWN OUTCOME");
    expect(v.text).not.toContain("live != repo (gate exit"); // never ASSERTS drift
    expect(v.gate).toBe("error");
  });

  it("9. a REAL drift (gate exit 1) still says drift - the fix did not soften it", () => {
    const v = call(mkReport({ gate: gateRed }), 1, "DEPLOY");
    expect(v.text).toContain("live != repo");
    expect(v.text).toContain("gate exit 1");
    expect(v.verified).toBe(false);
    expect(v.live).toBe(false);
  });

  it("10. gate green + uploaded + exit 0: the only path that may claim live", () => {
    const v = call(mkReport({ gate: gateGreen }), 0, "DEPLOY");
    expect(v.level).toBe("ok");
    expect(v.text).toContain("DEPLOYED + VERIFIED");
    expect(v.live).toBe(true);
    expect(v.verified).toBe(true);
  });

  it("11. gate crashed can never reach the green branch even with exit 0", () => {
    const v = call(mkReport({ gate: gateCrash }), 0, "DEPLOY");
    expect(v.level).toBe("bad");
    expect(v.live).toBe(false);
    expect(v.text).not.toContain("DEPLOYED + VERIFIED");
  });

  // ---- P3: a decided outcome outranks the catch-all ------------------------
  it("12. dry-run + --skip-gate: no PREFLIGHT CLEAN, and it must not claim an upload", () => {
    const r = mkReport({ uploaded: false, gate: gateSkipped, conn: null, local: null });
    r.deploy = { status: "DRY_RUN" };
    const v = call(r, 1, "UNVERIFIED");
    // The catch-all's asserting form is 'PREFLIGHT CLEAN \u2014 nothing was uploaded';
    // the new prose mentions the phrase only to deny it ('NOT a PREFLIGHT CLEAN result').
    expect(v.text).not.toContain("PREFLIGHT CLEAN \u2014 nothing was uploaded");
    expect(v.text).not.toContain("ready to ship");
    expect(v.text).toContain("NOTHING WAS UPLOADED");
    expect(v.text).toContain("GATE WAS SKIPPED");
  });

  it("13. uploaded + --skip-gate still says UPLOADED, NOT VERIFIED", () => {
    const v = call(mkReport({ gate: gateSkipped }), 1, "UNVERIFIED");
    expect(v.text).toContain("UPLOADED, NOT VERIFIED");
    expect(v.text).not.toContain("PREFLIGHT CLEAN");
  });

  it("14. a clean preflight-only run is still green (no false red from P3)", () => {
    const r = mkReport({ uploaded: false, gate: null, conn: greenConn, local: greenLocal });
    r.deploy = { status: "NOT_RUN" };
    const v = call(r, 0, "PREFLIGHT_ONLY");
    expect(v.level).toBe("ok");
    expect(v.text).toContain("PREFLIGHT CLEAN");
    expect(v.gate).toBe("not-run");
  });

  // ---- P4: order-independent backstop in finish() --------------------------
  it("15. finish() refuses a green claim when the gate was skipped or crashed (order-independent)", () => {
    const body = extractFinish(src);
    expect(body).toContain("const gSkipped = !!(gInFinish && gInFinish.status === 'SKIPPED')");
    expect(body).toContain("claim.level === 'ok' && (gSkipped || gCrashed)");
    expect(body).toContain("REFUSING A GREEN CLAIM");
    // ...and it must be applied to `claim` before report.verdict is written.
    expect(body.indexOf("REFUSING A GREEN CLAIM")).toBeLessThan(body.indexOf("report.verdict = claim;"));
  });

  // ---- TEETH: the same truth table must FAIL on pre-fix bytes --------------
  it('16. TEETH: pre-fix code calls an uncompleted gate "live != repo" and has no gate state', () => {
    const before = fs.readFileSync(BEFORE, "utf8");
    const oldCall = (report, code, ran) => extractVerdictOf(before)(report)(code, ran);

    const crashUploaded = oldCall(mkReport({ gate: gateCrash }), 1, "DEPLOY");
    expect(crashUploaded.text).toContain("live != repo"); // the lie this wave removes
    expect(crashUploaded.gate).toBeUndefined(); // no machine-readable state

    const crashVerifyOnly = oldCall(mkReport({ uploaded: false, gate: gateCrash }), 1, "DEPLOY");
    expect(crashVerifyOnly.text).toContain("UNKNOWN OUTCOME");

    const drySkip = mkReport({ uploaded: false, gate: gateSkipped, conn: null, local: null });
    drySkip.deploy = { status: "DRY_RUN" };
    expect(oldCall(drySkip, 1, "UNVERIFIED").text).toContain("PREFLIGHT CLEAN");

    // W183's conn-gate backstop already contains 'REFUSING A GREEN CLAIM', so
    // assert on THIS wave's identifiers instead of the shared phrase.
    const oldFinish = extractFinish(before);
    expect(oldFinish).not.toContain("gSkipped");
    expect(oldFinish).toContain("cgInFinish"); // W183's belt is there; W186's is not
  });
});
