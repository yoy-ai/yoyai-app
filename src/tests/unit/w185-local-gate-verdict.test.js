/**
 * W185 / C9j — a green verdict may not survive an overridden LOCAL gate.
 *
 * THE BUG (proven with a real run, not by reading code):
 *   /tmp/w185-sb, deploy/chat-web/_headers had the no-cache directive for
 *   /chat.js removed. The local gate then said: verdict=DRIFT, C1 FAIL, exit 1.
 *     A) deploy.js --dry-run --json                       -> exit 4, BLOCKED_LOCAL,
 *        level=bad  — correct.
 *     B) deploy.js --dry-run --allow-local-drift --json   -> exit 0, level=**ok**,
 *        "PREFLIGHT CLEAN — this proves the artifact is ready to ship"
 *        while report.localGate = { allowed:true, forced:true, verdict:"DRIFT" }.
 *   verdictOf() read report.connGate (fixed in W183) but NEVER report.localGate,
 *   so the documented escape hatch laundered a self-inconsistent artifact into a
 *   green claim. W173's disease (exit code / a flag treated as evidence) again.
 *
 * HOW THIS TEST AVOIDS BEING DECORATION:
 *   It EXTRACTS the real verdictOf() from deploy.js and CALLS it with fabricated
 *   reports — no regex-wishing, no reimplementation of the logic under test.
 *   The last test runs the identical truth table against evidence/W185/deploy.js.BEFORE
 *   (the pre-fix bytes) and REQUIRES it to fail. A test that cannot fail on the
 *   old code proves nothing (W180 lesson: three self-corrections in one wave).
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
const BEFORE = resolveEvidenceFixture("W185", "deploy.js.BEFORE");

const src = fs.readFileSync(DEPLOY, "utf8");

const factory = extractVerdictOf(src);
const call = (report, code, ran) => factory(report)(code, ran);

/** Fabricate the report shapes deploy.js actually builds. */
function mkReport({ uploaded, gateExit, conn, local }) {
  const report = { preflight: [], deploy: null, gate: null, localGate: null, connGate: null };
  report.deploy = uploaded ? { status: "SUCCESS", exit: 0 } : { status: "DRY_RUN", exit: null };
  report.gate = typeof gateExit === "number" ? { exit: gateExit, base: "x", summary: "" } : null;
  report.connGate = conn || null;
  report.localGate = local || null;
  return report;
}

const greenLocal = { allowed: true, forced: false, reason: "OK", verdict: "LOCAL_ONLY" };
const forcedLocal = {
  allowed: true,
  forced: true,
  reason: "ALLOWED_BY_FLAG",
  verdict: "DRIFT",
  note: "--allow-local-drift given: uploading an artifact the gate just failed (DRIFT)",
};
const redLocal = { allowed: false, forced: false, reason: "LOCAL_DRIFT", verdict: "DRIFT" };
const greenConn = { allowed: true, forced: false, reason: "OK", verdict: "PASS" };
const forcedConn = { allowed: true, forced: true, reason: "ALLOWED_BY_FLAG", verdict: "REGRESSION" };

describe("W185/C9j — local gate override may never produce a green claim", () => {
  it("0. pre-fix bytes are present (so the teeth test cannot silently skip)", () => {
    expect(fs.existsSync(BEFORE)).toBe(true);
    const before = fs.readFileSync(BEFORE, "utf8");
    // The pre-fix green branch had no !localForced guard.
    expect(/uploaded && gateGreen && !connForced\) \{/.test(before)).toBe(true);
    expect(/&& !localForced/.test(before)).toBe(false);
  });

  it('1. shipped over a drifted artifact is NOT "DEPLOYED + VERIFIED"', () => {
    const v = call(mkReport({ uploaded: true, gateExit: 0, conn: greenConn, local: forcedLocal }), 0, "DEPLOY");
    expect(v.level).toBe("bad");
    expect(v.text).toContain("DEPLOYED OVER A DRIFTED ARTIFACT");
    expect(v.text).toContain("DRIFT");
    expect(v.text).not.toContain("Safe to say");
    expect(v.text).not.toContain("DEPLOYED + VERIFIED");
  });

  it("2. dry run with a forced red local gate does NOT print PREFLIGHT CLEAN", () => {
    const v = call(
      mkReport({ uploaded: false, gateExit: null, conn: greenConn, local: forcedLocal }),
      0,
      "PREFLIGHT_ONLY",
    );
    expect(v.level).toBe("bad");
    expect(v.text).toContain("NOTHING WAS UPLOADED, BUT THE ARTIFACT IS DRIFTED");
    expect(v.text).not.toContain("PREFLIGHT CLEAN");
    expect(v.text).not.toContain("artifact is ready to ship");
  });

  it("3. the verdict record is machine-readable about the local gate", () => {
    const cases = [
      [greenLocal, "green"],
      [forcedLocal, "overridden"],
      [redLocal, "red"],
      [null, "not-run"],
    ];
    for (const [local, expected] of cases) {
      const v = call(mkReport({ uploaded: false, gateExit: null, conn: greenConn, local }), 0, "PREFLIGHT_ONLY");
      expect(v.localGate).toBe(expected);
    }
  });

  it("4. clean local gate still reaches a green claim on a clean deploy (no false red)", () => {
    const v = call(mkReport({ uploaded: true, gateExit: 0, conn: greenConn, local: greenLocal }), 0, "DEPLOY");
    expect(v.level).toBe("ok");
    expect(v.text).toContain("DEPLOYED + VERIFIED");
    expect(v.localGate).toBe("green");
  });

  it("5. clean local gate still reports PREFLIGHT CLEAN on dry run (no false red)", () => {
    const v = call(
      mkReport({ uploaded: false, gateExit: null, conn: greenConn, local: greenLocal }),
      0,
      "PREFLIGHT_ONLY",
    );
    expect(v.level).toBe("ok");
    expect(v.text).toContain("PREFLIGHT CLEAN");
  });

  it("6. a red (unforced) local gate keeps BLOCKED_LOCAL, whatever report.deploy says", () => {
    // Two faithful shapes. The REAL block path never calls deploy(), so
    // report.deploy is null — that is shape (a). Shape (b) is the ordering guard:
    // if report.deploy were ever left non-null while the gate blocked, the
    // catch-all 'nothing was uploaded' branch must NOT get to print
    // PREFLIGHT CLEAN over a refused run (W185 applier-B hardening).
    for (const shape of ["null", "dry-run"]) {
      const report = mkReport({ uploaded: false, gateExit: null, conn: greenConn, local: redLocal });
      if (shape === "null") report.deploy = null;
      const v = call(report, 4, "BLOCKED_LOCAL");
      expect(v.level, "level for shape " + shape).toBe("bad");
      expect(v.text, "text for shape " + shape).toContain("LOCAL GATE BLOCKED");
      expect(v.text, "no PREFLIGHT CLEAN for shape " + shape).not.toContain("PREFLIGHT CLEAN");
      expect(v.localGate).toBe("red");
    }
  });

  it("7. when BOTH hatches are used, the product regression claim wins and stays bad", () => {
    const v = call(mkReport({ uploaded: true, gateExit: 0, conn: forcedConn, local: forcedLocal }), 0, "DEPLOY");
    expect(v.level).toBe("bad");
    expect(v.text).toContain("DEPLOYED OVER A PRODUCT REGRESSION");
    expect(v.text).not.toContain("Safe to say");
  });

  it("8. finish() carries an order-independent refusal for an overridden LOCAL gate", () => {
    const start = src.indexOf("function finish(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("\nfunction ", start + 1);
    const body = src.slice(start, end === -1 ? undefined : end);
    expect(body).toContain("lgInFinish");
    expect(body).toContain("lgInFinish.forced === true");
    expect(body).toContain("REFUSING A GREEN CLAIM");
    // and it must still honour the conn-gate refusal from W183
    expect(body).toContain("cgInFinish");
  });

  it("9. TEETH: the identical truth table FAILS on the pre-fix bytes", () => {
    const beforeSrc = fs.readFileSync(BEFORE, "utf8");
    const beforeFactory = extractVerdictOf(beforeSrc);
    const beforeCall = (report, code, ran) => beforeFactory(report)(code, ran);

    // (a) the exact real-run leak W185 fixed: forced local gate + dry run -> green
    const dryRun = beforeCall(
      mkReport({ uploaded: false, gateExit: null, conn: greenConn, local: forcedLocal }),
      0,
      "PREFLIGHT_ONLY",
    );
    expect(dryRun.level).toBe("ok");
    expect(dryRun.text).toContain("PREFLIGHT CLEAN");

    // (b) the worse one: forced local gate + real upload -> "Safe to say this fix is live"
    const shipped = beforeCall(
      mkReport({ uploaded: true, gateExit: 0, conn: greenConn, local: forcedLocal }),
      0,
      "DEPLOY",
    );
    expect(shipped.level).toBe("ok");
    expect(shipped.text).toContain("DEPLOYED + VERIFIED");
    expect(shipped.text).toContain("Safe to say");

    // (c) and it had no machine-readable local gate field at all
    expect(shipped.localGate).toBeUndefined();
  });
});
