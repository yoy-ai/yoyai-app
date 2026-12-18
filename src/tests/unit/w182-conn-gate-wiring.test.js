/**
 * W182 / C9g — the connection-diagnostics gate becomes a DEPLOY-PATH blocker.
 *
 * Bug class being prevented (the most frequent one in this mission, four waves
 * running — W177/W178/W179/W180): a check that silently stops counting while
 * the screen stays green. W181 built the gate that would catch it, but the gate
 * was only a script a human had to remember to type. "Detection depended on a
 * human remembering" is the exact failure W167 already recorded for the deploy
 * gate.
 *
 * Two things are proven here, and they are different:
 *   1. the WRAPPER answers fail-closed for every way a gate can go wrong — a
 *      crash, exit 2, garbage stdout, a self-contradicting verdict, a tally
 *      that does not survive a recount, and a vanished assertion
 *   2. the WRAPPER is actually called by deploy.js, BEFORE the upload, with a
 *      distinct exit code so the abort cannot be mistaken for a deploy failure
 *
 * Test (1) drives real child processes (fake gates in a temp dir) — not mocks,
 * because the failure modes live in the process boundary.
 */
// vitest.config.js sets globals:true, and vitest is ESM-only —
// would throw. describe/it/expect/beforeAll/afterAll are injected globally.
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const MOD = path.join(REPO, "scripts/chat-link-rig/conn-gate-preflight.js");
const DEPLOY = path.join(REPO, "scripts/chat-link-rig/deploy.js");
const CHAT = path.join(REPO, "deploy/chat-web/chat.js");

const { runConnDiagGate, parseGateJson, validatePayload, recount, EXPECTED_CHECK_IDS } = require(MOD);

let TMP = null;
beforeAll(() => {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), "w182-gate-"));
});
afterAll(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (e) {
    /* temp dir cleanup is best-effort */
  }
});

/** 11 real assertion ids + 1 INFO row = W181's shape. */
function greenChecks() {
  return EXPECTED_CHECK_IDS.map((id) => ({ id, status: "PASS", detail: id + " ok" })).concat([
    { id: "INFO", status: "INFO", detail: "source-level invariants only" },
  ]);
}

function gateFile(name, body) {
  const f = path.join(TMP, name + ".js");
  fs.writeFileSync(f, body);
  return f;
}

/** Single owner for a fake gate: print this stdout expression, then exit with `code`.
 *  Uses process.exitCode (not process.exit) — the script has no other work, so the
 *  child ends by itself with the same code, and a pipe write can never be truncated. */
function gateExiting(name, stdoutJs, code) {
  return gateFile(name, `process.stdout.write(${stdoutJs} + '\\n');\nprocess.exitCode = ${code};\n`);
}

/** Emit a well-formed payload on stdout and exit with `code`. */
function gateEmitting(name, payload, code) {
  return gateExiting(name, JSON.stringify(JSON.stringify(payload)), code);
}

/**
 * Single owner for the gate payload shape. Six tests used to re-declare the same
 * five keys by hand; every one of them parsed the same contract, so a change to
 * it had to be made six times.
 */
function payload(overrides) {
  return Object.assign(
    {
      gate: "conn-diag-gate",
      verdict: "PASS",
      exit: 0,
      tally: { PASS: 11, FAIL: 0, INFO: 1 },
      checks: greenChecks(),
    },
    overrides || {},
  );
}

const GREEN_PAYLOAD = payload({ wave: "W181 (C9f)", target: "deploy/chat-web/chat.js" });

describe("W182/C9g — wrapper fails CLOSED for every broken gate", () => {
  it("1. real gate against the SHIPPED chat.js is green (integration, not a mock)", () => {
    const r = runConnDiagGate({});
    expect(r.allowed).toBe(true);
    expect(r.blocked).toBe(false);
    expect(r.reason).toBe("OK");
    expect(r.verdict).toBe("PASS");
    expect(r.tally).toEqual({ PASS: 11, FAIL: 0, INFO: 2 });
    expect(fs.existsSync(CHAT)).toBe(true);
  });

  it("2. a CRASHED gate blocks as GATE_ERROR and keeps the stderr tail (W182 bug: was reported as GATE_UNUSABLE)", () => {
    const f = gateFile("crash", "throw new Error('gate blew up');\n");
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("GATE_ERROR");
    // The diagnosis must say "the gate did not produce evidence", NOT "cannot parse JSON":
    // a human at 3am needs to know the gate crashed, not that the format was odd.
    expect(r.note).toContain("did not produce evidence");
    expect(r.note).toContain("stderr");
  });

  it("3. exit 2 (gate could not evaluate) blocks as GATE_ERROR", () => {
    const f = gateEmitting("exit2", GREEN_PAYLOAD, 2);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("GATE_ERROR");
    expect(r.exitCode).toBe(2);
    expect(r.note).toContain("could not evaluate");
  });

  it("4. exit 0 with non-JSON stdout blocks as GATE_UNUSABLE", () => {
    const f = gateExiting("garbage", "'all good, trust me\\n'", 0);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("GATE_UNUSABLE");
  });

  it("5. a JSON blob that is NOT our gate is rejected (cannot be mistaken for green)", () => {
    const foreign = payload({
      gate: "some-other-gate",
      tally: { PASS: 99, FAIL: 0, INFO: 0 },
      checks: [{ id: "X", status: "PASS", detail: "" }],
    });
    const f = gateEmitting("foreign", foreign, 0);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("GATE_UNUSABLE");
  });

  it("6. declared tally that does not survive a RECOUNT blocks as INCONSISTENT_TALLY (the whole point)", () => {
    // claims PASS 11 but only ships 9 passing checks: exactly the "silently
    // stopped counting, still green" signature this mission keeps finding.
    const lying = payload({
      checks: greenChecks()
        .slice(0, 9)
        .concat([{ id: "INFO", status: "INFO", detail: "" }]),
    });
    const f = gateEmitting("lying", lying, 0);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("INCONSISTENT_TALLY");
    expect(r.note).toContain("stopped counting");
  });

  it("7. a VANISHED assertion (G9 dropped, tally self-consistent) blocks as CHECK_SHORTFALL", () => {
    const shrunk = payload({
      tally: { PASS: 10, FAIL: 0, INFO: 1 },
      checks: greenChecks().filter((c) => c.id !== "G9"),
    });
    const f = gateEmitting("shrunk", shrunk, 0);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("CHECK_SHORTFALL");
    expect(r.note).toContain("G9");
  });

  it("8. verdict PASS with a FAIL row is self-contradictory and blocks as REGRESSION", () => {
    const checks = greenChecks();
    checks[2] = { id: "G2", status: "FAIL", detail: "baseline guard gone" };
    const bad = payload({ tally: { PASS: 10, FAIL: 1, INFO: 1 }, checks: checks });
    const f = gateEmitting("contradiction", bad, 0);
    const r = runConnDiagGate({ gatePath: f });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("REGRESSION");
    expect(r.note).toContain("self-contradicts");
  });

  it("9. a genuine red blocks by default, and --allow-conn-regression is the ONLY way past it", () => {
    const checks = greenChecks();
    checks[5] = { id: "G5", status: "FAIL", detail: "_connAdvice lost the recent branch" };
    const red = payload({
      verdict: "REGRESSION",
      exit: 1,
      tally: { PASS: 10, FAIL: 1, INFO: 1 },
      checks: checks,
    });
    const f = gateEmitting("red", red, 1);

    const blocked = runConnDiagGate({ gatePath: f });
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("REGRESSION");
    expect(blocked.failed.map((x) => x.id)).toEqual(["G5"]);

    const forced = runConnDiagGate({ gatePath: f, allowRegression: true });
    expect(forced.allowed).toBe(true);
    expect(forced.forced).toBe(true);
    expect(forced.reason).toBe("ALLOWED_BY_FLAG");
  });

  it("10. parseGateJson tolerates a banner before the payload and ignores stderr noise", () => {
    const withBanner = "wrangler: deprecation notice {not json}\n" + JSON.stringify(GREEN_PAYLOAD);
    const p = parseGateJson(withBanner);
    expect(p).not.toBe(null);
    expect(p.gate).toBe("conn-diag-gate");
  });

  it("11. validatePayload rejects a payload with no checks (a gate that ran nothing is not green)", () => {
    const v = validatePayload(payload({ tally: { PASS: 0, FAIL: 0, INFO: 0 }, checks: [] }));
    expect(v.ok).toBe(false);
    expect(v.problems.join(" ")).toContain("no checks");
  });

  it("12. recount ignores illegal statuses instead of counting them as PASS", () => {
    const t = recount([
      { id: "A", status: "PASS" },
      { id: "B", status: "pass" },
      { id: "C", status: "OK" },
      { id: "D", status: "FAIL" },
    ]);
    expect(t).toEqual({ PASS: 1, FAIL: 1, INFO: 0 });
  });
});

describe("W182/C9g — deploy.js actually calls the gate, before the upload", () => {
  const src = fs.readFileSync(DEPLOY, "utf8");

  it("13. requires the wrapper exactly once", () => {
    expect(src.split("require('./conn-gate-preflight')").length - 1).toBe(1);
  });

  it("14. calls connGateBeforeUpload exactly once, and the call site precedes the upload", () => {
    // Count the DEFINITION and the CALL separately: the substring
    // 'connGateBeforeUpload()' also matches 'function connGateBeforeUpload()',
    // so a naive split counts 2 and fails on correct code (W182 harness bug).
    expect(src.split("function connGateBeforeUpload(").length - 1).toBe(1);
    expect(src.split("report.connGate = connGateBeforeUpload();").length - 1).toBe(1);
    const call = src.indexOf("report.connGate = connGateBeforeUpload();");
    const upload = src.indexOf("const dep = deploy(pre);");
    expect(call).toBeGreaterThan(-1);
    expect(upload).toBeGreaterThan(-1);
    expect(call).toBeLessThan(upload);
  });

  it("15. the abort uses exit code 6 / BLOCKED_CONN_DIAG — never confused with a deploy failure (3)", () => {
    expect(src).toContain("finish(6, 'BLOCKED_CONN_DIAG')");
    const block = src.indexOf("finish(6, 'BLOCKED_CONN_DIAG')");
    const upload = src.indexOf("const dep = deploy(pre);");
    expect(block).toBeLessThan(upload);
  });

  it("16. --skip-gate does NOT disable this gate (needs no network, no credentials)", () => {
    // The conn-gate call must not be guarded by SKIP_GATE.
    const seg = src.slice(src.indexOf("report.connGate = connGateBeforeUpload();") - 400, src.indexOf("finish(6,"));
    expect(seg).not.toContain("SKIP_GATE");
  });

  it("17. the escape hatch is a separate, explicit flag", () => {
    expect(src.split("has('--allow-conn-regression')").length - 1).toBe(1);
  });
});
