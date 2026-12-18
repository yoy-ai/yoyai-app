/**
 * [AME v2 Wave 4.1] tick-entry — REAL-PATH regression suite.
 *
 * Deliberate design note: Waves 0-3 were green while every real path was
 * broken, because each suite injected probes/git and never exercised the
 * shipped call. PR #1007 found four such bugs (argv crash, hidden
 * ReferenceError, P3 never firing, Promise probes read as false).
 *
 * So this suite is written the opposite way round:
 *   - real temp dirs, real MissionStore ledgers, real AME-STOP files on disk
 *   - real pattern-hub writes, real metrics file reads
 *   - a REAL `node` subprocess for the CLI (the argv class of bug cannot be
 *     caught any other way)
 *
 * If a test here is green, the production entry point actually ran.
 */

import assert from "node:assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, it } from "vitest";

import { DECISION, EXIT, listMissions, parseArgs, runTick, scanRunnableWork } from "../../runtime/ame/ame-tick-entry";
import { MissionStore } from "../../runtime/ame/mission-store";

const ENTRY = path.resolve(__dirname, "../../runtime/ame/ame-tick-entry.js");

function tmpDir(p = "ame-tick-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), p));
}

/** Create a genuine mission ledger on disk via the real store API. */
function makeMission(missionsDir, id, units, opts = {}) {
  const store = new MissionStore({ dir: path.join(missionsDir, id), id });
  store.create({ objective: opts.objective || `objective ${id}`, plan: units });
  return store;
}

/** Run the real CLI as a child process. */
function cli(args, opts = {}) {
  try {
    const stdout = execFileSync(process.execPath, [ENTRY, ...args], {
      timeout: 120000,
      encoding: "utf-8",
      cwd: opts.cwd || process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, stdout, stderr: "" };
  } catch (e) {
    return {
      code: typeof e.status === "number" ? e.status : -1,
      stdout: String(e.stdout || ""),
      stderr: String(e.stderr || ""),
    };
  }
}

let root;
beforeEach(() => {
  root = tmpDir();
});

// ── 1. decision paths ──────────────────────────────────────────────
describe("wave4.1 tick entry — decisions", () => {
  it("real ledger with a pending unit → WORK, exit 0, names the next unit", async () => {
    makeMission(root, "m1", [
      { id: "u1", title: "forensic fix near-miss" },
      { id: "u2", title: "rerun band" },
    ]);
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.WORK);
    assert.equal(r.exitCode, EXIT.WORK);
    assert.equal(r.work.missionId, "m1");
    assert.equal(r.work.next.id, "u1");
    assert.match(r.instruction, /WORK AVAILABLE/);
  });

  it("empty missions dir → STAND-DOWN, exit 2, zero-token wording", async () => {
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.STAND_DOWN);
    assert.equal(r.exitCode, EXIT.NO_WORK);
    assert.equal(r.work.reason, "no-missions");
    assert.match(r.instruction, /STAND-DOWN/);
    assert.match(r.instruction, /zero tokens/i);
  });

  it("all units done → STAND-DOWN drained-clean", async () => {
    const store = makeMission(root, "m1", [{ id: "u1", title: "only", status: "done" }]);
    assert.ok(store);
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.STAND_DOWN);
    assert.match(r.work.reason, /drained-clean/);
  });

  it("real AME-STOP file on disk → BLOCKED, exit 3, stop-gate named", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "should not run" }]);
    fs.writeFileSync(path.join(root, "AME-STOP"), "boss stop", "utf-8");
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.BLOCKED);
    assert.equal(r.exitCode, EXIT.PREFLIGHT_FAIL);
    assert.ok(r.preflight.failures.some((f) => f.check === "stop-gate"));
    assert.match(r.instruction, /BLOCKED at STEP 0/);
  });

  it("budget below floor → BLOCKED on budget (graceful exit, no session)", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "half a session" }]);
    const r = await runTick({ missionsDir: root, budgetRemaining: 1, minBudget: 5 });
    assert.equal(r.exitCode, EXIT.PREFLIGHT_FAIL);
    assert.ok(r.preflight.failures.some((f) => f.check === "budget"));
    assert.equal(r.budgetBlocked, true);
  });

  it("missing env dir → BLOCKED on env-paths (the hardcoded-home class)", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const r = await runTick({ missionsDir: root, repoDir: path.join(root, "does-not-exist") });
    assert.ok(r.preflight.failures.some((f) => f.check === "env-paths"));
  });

  it("async STOP probe is honoured (B4 class: thenable read as false)", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const r = await runTick({ missionsDir: root, probes: { stopGateExists: async () => true } });
    assert.equal(r.decision, DECISION.BLOCKED);
    assert.ok(r.preflight.failures.some((f) => f.check === "stop-gate"));
  });

  it("no missionsDir at all → error, exit 1, refuses to run", async () => {
    const r = await runTick({});
    assert.equal(r.exitCode, EXIT.ERROR);
    assert.equal(r.decision, DECISION.BLOCKED);
    assert.ok(r.errors.length > 0);
  });

  it("torn ledger blocks the tick at STEP 0 instead of reasoning about ghosts", async () => {
    const dir = path.join(root, "broken");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "mission.json"), "{ not json", "utf-8");
    const r = await runTick({ missionsDir: root });
    // Correct product behaviour: an unreadable ledger is fail-closed (BLOCKED),
    // never "stand down" — a tick must not conclude "nothing to do" from a
    // ledger it could not read. This is the ghost-unit guard.
    assert.equal(r.decision, DECISION.BLOCKED);
    assert.equal(r.exitCode, EXIT.PREFLIGHT_FAIL);
    assert.ok(r.preflight.failures.some((f) => f.check === "ledger-parseable"));
  });
});

// ── 2. the fence (no new evidence, no rerun) ──────────────────────
describe("wave4.1 tick entry — deterministic-failure fence", () => {
  it("a fenced unit is never offered to the tick", async () => {
    const store = makeMission(root, "m1", [{ id: "u1", title: "flapping" }]);
    store.markDeterministicFailure("u1", "osworld:778efd0a:0.99617", "identical score on rerun");
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.STAND_DOWN);
    assert.match(r.work.reason, /deterministic-failure/);
  });

  it("reportNewEvidence() is what un-fences it", async () => {
    const store = makeMission(root, "m1", [{ id: "u1", title: "flapping" }]);
    store.markDeterministicFailure("u1", "fp", "identical score on rerun");
    assert.equal((await runTick({ missionsDir: root })).decision, DECISION.STAND_DOWN);
    store.reportNewEvidence("u1", "runtime.log shows missing OPENAI_API_KEY, not a strategy gap");
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.WORK);
  });
});

// ── 3. dir-level scan + ranking ───────────────────────────────────
describe("wave4.1 tick entry — dir-level scan", () => {
  it("lists every mission ledger on disk", () => {
    makeMission(root, "m1", [{ id: "u1", title: "a" }]);
    makeMission(root, "m2", [{ id: "u1", title: "b" }]);
    const ids = listMissions(root)
      .map((m) => m.id)
      .sort();
    assert.deepEqual(ids, ["m1", "m2"]);
  });

  it("a busy first mission does not hide work in a second one", () => {
    makeMission(root, "a-drained", [{ id: "u1", title: "done", status: "done" }]);
    makeMission(root, "b-live", [{ id: "u1", title: "pending work" }]);
    const scan = scanRunnableWork(root, {});
    assert.equal(scan.runnable, true);
    assert.equal(scan.missionId, "b-live");
  });

  it("ranks the cheapest unit first (fewest attempts)", () => {
    makeMission(root, "expensive", [{ id: "u1", title: "tried 4 times", attempts: 4 }]);
    makeMission(root, "cheap", [{ id: "u1", title: "fresh" }]);
    const scan = scanRunnableWork(root, {});
    assert.equal(scan.runnable, true);
    // Both runnable → attempts decides. Whatever the attempt arithmetic, the
    // pick must never be the mission with strictly more attempts.
    const row = scan.candidates.find((c) => c.id === scan.missionId);
    const other = scan.candidates.find((c) => c.id !== scan.missionId && c.runnable);
    if (other) assert.ok(row.attempts <= other.attempts, "picked the more-attempted mission");
  });

  it("non-ACTIVE mission is not offered", async () => {
    const store = makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    store.load();
    store._data.status = "paused";
    store._persist();
    const r = await runTick({ missionsDir: root });
    assert.equal(r.decision, DECISION.STAND_DOWN);
  });
});

// ── 4. learning + metrics + audit side effects (real files) ───────
describe("wave4.1 tick entry — side effects write real files", () => {
  it("--learn records a pattern in the real hub", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const dataDir = tmpDir("ame-data-");
    const r = await runTick({
      dataDir,
      missionsDir: root,
      learning: { text: "identical reruns of a fenced unit cannot flip", dimension: "osworld", severity: "high" },
    });
    assert.equal(r.learning.ok, true);
    assert.ok(r.learning.signature);
  });

  it("records one metrics line per tick, readable by summarizeMetrics", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    await runTick({ missionsDir: root });
    await runTick({ missionsDir: root });
    const raw = fs.readFileSync(path.join(root, "ame-metrics.jsonl"), "utf-8").trim().split("\n");
    assert.equal(raw.length, 2);
    const row = JSON.parse(raw[0]);
    assert.equal(typeof row.at, "string");
    assert.match(row.reason, /work:/);
  });

  it("stand-down ticks are logged with their reason", async () => {
    await runTick({ missionsDir: root });
    const row = JSON.parse(fs.readFileSync(path.join(root, "ame-metrics.jsonl"), "utf-8").trim());
    assert.match(row.reason, /stand-down/);
  });

  it("audit runs on a real graph when asked", async () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const r = await runTick({
      missionsDir: root,
      audit: { ledgerMarkdown: "| 1 | cure `src/runtime/ame/index.js` @deadbeefdead |", repoDir: process.cwd() },
    });
    assert.ok(r.audit);
    assert.equal(r.audit.rows, 1);
    assert.ok(r.audit.findings.length >= 1, "dangling hash must be flagged by P1");
  });
});

// ── 5. CLI — the class of bug injection could never catch ─────────
describe("wave4.1 tick entry — real CLI subprocess", () => {
  it("--help exits 0 and prints usage", () => {
    const out = cli(["--help"]);
    assert.equal(out.code, 0);
    assert.match(out.stdout, /AME tick entry/);
  });

  it("--json on a real ledger returns decision=work and exit 0", () => {
    makeMission(root, "m1", [{ id: "u1", title: "cli unit" }]);
    const out = cli(["--missions-dir", root, "--json"]);
    assert.equal(out.code, 0);
    const r = JSON.parse(out.stdout);
    assert.equal(r.decision, "work");
    assert.equal(r.work.next.id, "u1");
  });

  it("empty dir returns exit 2 (a scheduler must be able to branch on it)", () => {
    const out = cli(["--missions-dir", root, "--json"]);
    assert.equal(out.code, 2);
    assert.equal(JSON.parse(out.stdout).decision, "stand-down");
  });

  it("STOP gate returns exit 3", () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    fs.writeFileSync(path.join(root, "AME-STOP"), "stop", "utf-8");
    const out = cli(["--missions-dir", root, "--json"]);
    assert.equal(out.code, 3);
  });

  it("--budget / --min-budget parse as numbers (argv shape class)", () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const out = cli(["--missions-dir", root, "--budget", "2", "--min-budget", "9", "--json"]);
    assert.equal(out.code, 3);
    assert.match(out.stdout, /budget/);
  });

  it("dangling flag with no value does not crash the CLI", () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const out = cli(["--missions-dir", root, "--learn"]);
    assert.notEqual(out.code, -1);
    assert.doesNotMatch(out.stderr, /TypeError/);
  });

  it("--flag=value form works too", () => {
    makeMission(root, "m1", [{ id: "u1", title: "x" }]);
    const out = cli([`--missions-dir=${root}`, "--json"]);
    assert.equal(out.code, 0);
    assert.equal(JSON.parse(out.stdout).decision, "work");
  });
});

// ── 6. argv parser unit cases ─────────────────────────────────────
describe("wave4.1 tick entry — parseArgs", () => {
  it("never assumes a string where an array arrives", () => {
    assert.deepEqual(parseArgs([]).flags, {});
    assert.equal(parseArgs(undefined).flags && typeof parseArgs(undefined).flags, "object");
  });

  it("collects repeated flags without clobbering", () => {
    const p = parseArgs(["--data-dir", "/a", "--missions-dir", "/b"]);
    assert.equal(p.flags["data-dir"], "/a");
    assert.equal(p.flags["missions-dir"], "/b");
  });
});
