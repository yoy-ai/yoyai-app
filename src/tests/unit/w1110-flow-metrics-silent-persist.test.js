/**
 * W1110 — flow-metrics: swallowed-failure visibility (silent-catch sweep).
 *
 * Before: every catch in src/tools/flow-metrics.js was `catch (_) {}`.
 * Two silent degradations followed from that:
 *   1. A corrupt state file reset all metrics to a fresh object with no trace —
 *      indistinguishable from "nothing recorded yet".
 *   2. A failing persist (EACCES / ENOSPC) stopped metric recording forever
 *      with zero signal — the same class of invisible degradation that hid
 *      disk pressure for weeks in the chatroom history path (C770/C771).
 *
 * After: each failure class warns ONCE per process (settle-once — the module is
 * called on every tool call, so logging every occurrence would flood stderr),
 * persistence failures are rate-limited by consecutive-failure streak, and a
 * successful persist resets the streak.
 *
 * These tests run each scenario in a CHILD PROCESS because the module keeps
 * module-level state (_state / _warnedKeys), which cannot be reset from outside.
 */
// vitest globals: true — describe/it/expect are injected
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../../..");
const MOD = path.join(ROOT, "src/tools/flow-metrics.js");

/** Resolve the exact state-file path the module will use for a given data dir. */
function stateFileFor(dataDir) {
  const { getPath } = require(path.join(ROOT, "src/runtime/paths.js"));
  return getPath("flowMetrics", dataDir);
}

/** Single owner of the child bootstrap: require prelude + spawn + status assert
 *  (all three were hand-copied per test, so a drifted copy could stay green). */
function runScenario(body, dataDir) {
  const env = Object.assign({}, process.env, { YOY_DATA_DIR: dataDir, NODE_ENV: "production" });
  delete env.YOY_DEBUG;
  const res = spawnSync(process.execPath, ["-e", `const fm = require(${JSON.stringify(MOD)});\n${body}`], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  const out = { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
  expect(out.status).toBe(0);
  return out;
}

function countWarnings(stderr, needle) {
  return stderr.split(needle).length - 1;
}

/**
 * Single owner for "this fixture step may fail and that is fine". Three
 * hand-copied `catch (_) {}` blocks used to live here (rmSync cleanup, two
 * chmod restores) and each one swallowed the reason. One owner now — warning
 * ONCE per label, so a genuinely stuck cleanup is visible without flooding.
 */
const _bestEffortWarned = new Set();
function bestEffort(fn, label) {
  try {
    return fn();
  } catch (e) {
    if (!_bestEffortWarned.has(label)) {
      _bestEffortWarned.add(label);
      const reason = (e && e.code ? e.code + ": " : "") + ((e && e.message) || e);
      console.warn(`[w1110-fixture] best-effort "${label}" failed (non-fatal): ${reason}`);
    }
    return undefined;
  }
}

/** Single owner for "put `dir` back to 0755" — both the skip path and the run path. */
function restorePerms(dir) {
  bestEffort(() => fs.chmodSync(dir, 0o755), "chmod restore");
}

/** Can this process actually create/remove a file in `dir`? (root premise guard) */
function canWrite(dir) {
  try {
    fs.writeFileSync(path.join(dir, ".probe"), "x");
    fs.unlinkSync(path.join(dir, ".probe"));
    return true;
  } catch (_) {
    // Answer, not degradation: the probe IS the question being asked.
    return false;
  }
}

describe("W1110 flow-metrics silent-catch → visible failure", () => {
  const tmpDirs = [];
  function tmp(prefix) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  }
  afterAll(() => {
    for (const d of tmpDirs) {
      bestEffort(() => fs.rmSync(d, { recursive: true, force: true }), "tmp cleanup");
    }
  });

  it("surfaces a corrupt state file ONCE and still returns a usable report", () => {
    const dataDir = tmp("fm-corrupt-");
    const f = stateFileFor(dataDir);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "{ this is not valid json ,,,", "utf8");

    const out = runScenario(
      `
      const r1 = fm.report("json");
      fm.flush();
      const r2 = fm.report("json");
      process.stdout.write(JSON.stringify({
        total1: r1.totalActions,
        total2: r2.totalActions,
        flowsIsArray: Array.isArray(r1.flows),
        flowCount: (r1.flows || []).length,
      }));
    `,
      dataDir,
    );

    // Exactly one alert per process despite two report()+flush() reads.
    expect(countWarnings(out.stderr, "[flow-metrics] state load")).toBe(1);
    // The alert carries the real underlying reason (anti-neutering: not a
    // vague "something failed" string).
    expect(out.stderr).toMatch(/valid JSON|Unexpected|Expected/i);
    // Fresh state, no throw — degraded, not broken.
    // One deep-equal for the whole report shape (4 hand-written asserts before).
    expect(JSON.parse(out.stdout)).toEqual({ total1: 0, total2: 0, flowsIsArray: true, flowCount: 0 });
  });

  it("surfaces a failing persist (non-fatal) and rate-limits repeat alerts", () => {
    const dataDir = tmp("fm-persistfail-");
    const f = stateFileFor(dataDir);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ sessionStart: new Date().toISOString(), totalActions: 1 }), "utf8");

    const dir = path.dirname(f);
    fs.chmodSync(dir, 0o555); // read allowed (load OK), create/rename denied

    // Guard: if we can still write (running as root), the premise is void → skip.
    if (canWrite(dir)) {
      // Restore permissions before returning; environment cannot reproduce.
      restorePerms(dir);
      return;
    }

    const out = runScenario(
      `
      fm.onToolStart("read_file", {});
      fm.flush();
      fm.flush();
      process.stdout.write("ok");
    `,
      dataDir,
    );
    restorePerms(dir);

    // Two failed persists in one process → exactly one alert (streak=1 rule).
    expect(countWarnings(out.stderr, "[flow-metrics] persist failed")).toBe(1);
    expect(out.stderr).toMatch(/non-fatal/);
    expect(out.stderr).toMatch(/streak=1/);
    // Never fatal: the recording call still completed.
    expect(out.stdout.trim()).toBe("ok");
  });

  it("stays silent on the happy path (no warning spam)", () => {
    const dataDir = tmp("fm-happy-");
    const out = runScenario(
      `
      // totalActions counts a *step gap*, so it advances on the 2nd start
      // (first start has no previous lastToolEnd).
      fm.onToolStart("read_file");
      fm.onToolEnd("read_file", 12, true);
      fm.onToolStart("write_file");
      fm.onToolEnd("write_file", 8, true);
      fm.flush();
      const r = fm.report("json");
      process.stdout.write(JSON.stringify({ total: r.totalActions }));
    `,
      dataDir,
    );

    expect(out.stderr).not.toContain("[flow-metrics]");
    // And the metric really landed on disk (visibility change must not have
    // broken the write path).
    const f = stateFileFor(dataDir);
    const persisted = JSON.parse(fs.readFileSync(f, "utf8"));
    expect(persisted.totalActions).toBe(1);
  });
});
