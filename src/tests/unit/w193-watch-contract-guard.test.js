/**
 * w193-watch-contract-guard.test.js — W193  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * THE DEFECT THIS FILE LOCKS DOWN
 * -------------------------------
 * The live ledger at scripts/chat-link-rig/evidence/watch-ledger.jsonl held 28
 * rows between 2026-10-25T00:59:10Z and 2026-10-27T02:20:42Z (measured, not
 * assumed contiguous — rows 26..150 of 153) with
 *   verdict:null, coherent:null, exitCode:1
 * Those rows were produced while the verifier child was producing NO report at
 * all (the W192 F6 gap). Because the row reused the child's exit code, "the
 * probe never ran" was indistinguishable from "the probe ran and found live
 * drift" — both exit 1, both `ok:false`, same channel.
 *
 * W193 makes "could not measure" its own exit class (2 = ERROR /
 * CONTRACT_VIOLATION) and its own reason text, so:
 *   - launchd records a different last-exit-code,
 *   - liveness alarms with a cause instead of a bare number,
 *   - and no reader can ever mistake a missing probe for measured health.
 *
 * These tests assert the CONSUMER (`watch-run`), not the producer, because the
 * producer has been correct since W192 — the ambiguous ledger row was written
 * here.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const watchRun = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "watch-run.js"));

const NOW = 1770000000000;

function goodReport(overrides = {}) {
  return {
    base: "https://chat.yoyai.io",
    verdict: "OK",
    reason: null,
    stamps: { indexStamp: "326590cb41", swBuildId: "326590cb41", coherent: true },
    escape: { ok: true },
    install: { ok: true },
    evidenceFile: "/tmp/live-verify-x.json",
    ...overrides,
  };
}

describe("W193 — watch-run treats 'no report' as a contract violation, not as drift", () => {
  it("legacy shape (no report, child exit 1) is re-classed as exit 2 with a named violation", () => {
    const entry = watchRun.entryFromRun({
      report: null,
      exitCode: 1, // the exact value the 28 blind rows carried
      now: NOW,
      startedAt: NOW - 200,
      base: "https://chat.yoyai.io",
      stderr: "Cannot find module 'live-verify-watch.js'",
    });

    expect(entry.exitCode).toBe(2);
    expect(entry.ok).toBe(false);
    expect(entry.error).toContain("CONTRACT_VIOLATION");
    // honesty preserved: nothing invented about the site's state
    expect(entry.verdict).toBeNull();
    expect(entry.coherent).toBeNull();
    expect(entry.reason).toContain("Cannot find module 'live-verify-watch.js'");
  });

  it("a report that exists but carries no verdict is also a contract violation", () => {
    const entry = watchRun.entryFromRun({
      report: { base: "https://chat.yoyai.io", stamps: {} },
      exitCode: 0, // the dangerous case: a green-looking child with no verdict
      now: NOW,
      startedAt: NOW,
      base: "https://chat.yoyai.io",
    });

    expect(entry.exitCode).toBe(2);
    expect(entry.ok).toBe(false);
    expect(entry.error).toContain("no verdict");
  });

  it("real DRIFT is NOT re-classed — measured failure keeps exit 1 and no contract error", () => {
    const entry = watchRun.entryFromRun({
      report: goodReport({
        verdict: "DRIFT",
        reason: "C3 sw._BUILD_ID == buildid.txt: sw=960f8c63ae buildid=326590cb41",
        stamps: { indexStamp: "326590cb41", swBuildId: "960f8c63ae", coherent: false },
      }),
      exitCode: 1,
      now: NOW,
      startedAt: NOW,
      base: "https://chat.yoyai.io",
    });

    expect(entry.exitCode).toBe(1);
    expect(entry.verdict).toBe("DRIFT");
    expect(entry.coherent).toBe(false);
    expect(entry.error).toBeNull();
  });

  it("a coherent OK run stays exit 0 / ok true", () => {
    const entry = watchRun.entryFromRun({
      report: goodReport(),
      exitCode: 0,
      now: NOW,
      startedAt: NOW,
      base: "https://chat.yoyai.io",
    });

    expect(entry.exitCode).toBe(0);
    expect(entry.ok).toBe(true);
    expect(entry.coherent).toBe(true);
    expect(entry.error).toBeNull();
  });
});

describe("W193 — runOnce records and returns the effective exit code", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "w193-"));
  });
  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* tmp cleanup is best-effort */
    }
  });

  it("a silent child (exit 1, empty stdout) lands an exit-2 contract-violation row on disk", () => {
    const ledger = path.join(dir, "watch-ledger.jsonl");
    const result = watchRun.runOnce({
      ledger,
      base: "https://chat.yoyai.io",
      nodeBin: "/opt/homebrew/bin/node",
      timeoutMs: 1000,
      nowFn: () => NOW,
      // injected transport: no production traffic in tests
      spawnSync: () => ({ status: 1, stdout: "", stderr: "boom: no report", pid: 4242 }),
    });

    expect(result.entry.exitCode).toBe(2);
    expect(result.entry.error).toContain("CONTRACT_VIOLATION");

    const rows = fs
      .readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    expect(rows[0].exitCode).toBe(2);
    expect(rows[0].ok).toBe(false);
    expect(rows[0].coherent).toBeNull();
    expect(rows[0].error).toContain("CONTRACT_VIOLATION");
  });

  it("a reporting child keeps its own verdict on disk (no blanket re-class)", () => {
    const ledger = path.join(dir, "watch-ledger.jsonl");
    const payload = JSON.stringify({ ...goodReport({ verdict: "OK" }) });
    const result = watchRun.runOnce({
      ledger,
      base: "https://chat.yoyai.io",
      nowFn: () => NOW,
      spawnSync: () => ({ status: 0, stdout: `noise\n${payload}\ntrailing`, stderr: "", pid: 7 }),
    });

    expect(result.entry.exitCode).toBe(0);
    expect(result.entry.verdict).toBe("OK");
    expect(result.entry.error).toBeNull();
  });
});
