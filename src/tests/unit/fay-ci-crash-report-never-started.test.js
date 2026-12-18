/**
 * Pin test — scripts/ci-shard-runner.cjs phase 1b must name a file that never
 * started (OPS rootcause:ci-shard2-action-verifier-never-started, ledger 184).
 *
 * WHY (2026-12-11): Unit Tests run 48699337665 (PR #5086) lost exactly one
 * file in shard 2/4 — w1110-action-verifier-silent-catch.test.js. Its JSON
 * reporter row says "passed" with start = end = run start and 7 assertions
 * in state pending: the worker died BEFORE the file's first test, so vitest
 * never wrote a time for it (index.UpGiHP7g.js:3556-3557 falls back to
 * this.start when no test has a startTime).
 *
 * Phase 1b's filter already selected that row (duration <= 0), but the
 * `.slice(-K)` that followed kept the last K rows in the artifact's
 * alphabetical order. 42 suspects, K = 8: the never-started row was among
 * the 34 dropped, the 8 replays were all clean alone, and the crash report
 * ended "(none named)".
 *
 * This test runs the REAL runner as a child process against the run's own
 * trimmed timings (src/tests/fixtures/ci-shard-timings-48699337665-shard2.json)
 * with a recording stand-in for npx/timeout on PATH, so what is asserted is
 * what the runner really replays and really prints.
 *
 *   N1  the never-started file is replayed FIRST
 *   N2  the late finishers are still replayed after it (K is unchanged for them)
 *   N3  the crash report names the never-started file on its own line
 *   N4  the next step fits a file that never started
 *   N5  a run with no never-started row keeps the old behaviour
 *   N6  fixture sanity — this is the real shape, not a hand-written one
 *   N7  a failed row still short-circuits phase 1b (no replay)
 */

import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { afterAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "../../..");
const RUNNER = path.join(ROOT, "scripts/ci-shard-runner.cjs");
const FIXTURE = path.join(ROOT, "src/tests/fixtures/ci-shard-timings-48699337665-shard2.json");
const DEAD = "src/tests/unit/w1110-action-verifier-silent-catch.test.js";

// Built at module load: vitest collects describe bodies BEFORE beforeAll runs.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ci-shard-p1b-"));
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
const log = path.join(tmp, "calls.log");

// One recording stand-in for npx and timeout.
//   npx vitest run --shard=...   -> phase 1: install the timings, exit 1 (red, no deadline kill)
//   timeout 60s npx vitest ...   -> phase 1b replay: exit 0 ("clean alone")
// Each call is written as one line: the program's basename, then its args,
// tab-separated. ($0 is the stub's full path, so only basename is recorded.)
const stub = [
  "#!/bin/sh",
  `{ b=$(basename "$0"); printf '%s' "$b"; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "${log}"`,
  'case "$1" in',
  '  vitest) case "$*" in *--shard=*) cp "$P1B_TIMINGS" /tmp/vitest-timings-2.json; exit 1 ;; esac ;;',
  "esac",
  "exit 0",
  "",
].join("\n");
for (const name of ["npx", "timeout"]) {
  fs.writeFileSync(path.join(bin, name), stub, { mode: 0o755 });
}

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function runRunner(timings) {
  fs.writeFileSync(path.join(tmp, "timings.json"), JSON.stringify(timings));
  if (fs.existsSync(log)) fs.rmSync(log);
  const r = spawnSync("node", [RUNNER, "2", "4"], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      P1B_TIMINGS: path.join(tmp, "timings.json"),
      CI_SHARD_BUDGET_MS: "60000",
      CI_PHASE2_RESERVE_MS: "0",
    },
  });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    // one array per call the runner made: [program, ...args]
    calls: fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => l.split("\t"))
      : [],
  };
}

function realFixture() {
  return JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
}

// Phase 1 is `npx vitest run --shard=<i>/<n> ...`.
function phase1Calls(calls) {
  return calls.filter((c) => c[0] === "npx" && c[1] === "vitest" && /^--shard=/.test(c[3] || ""));
}

// A replay is `timeout 60s npx vitest run <file> --reporter=dot`.
function replayedFiles(calls) {
  return calls.filter((c) => c[0] === "timeout" && c[1] === "60s" && c[4] === "run").map((c) => c[5]);
}

describe("N6: the fixture is the real artifact", () => {
  it("N6 keeps the run's shape: 528 rows, none failed, one never-started", () => {
    const d = realFixture();
    const rows = d.testResults;
    expect(rows).toHaveLength(528);
    expect(rows.filter((r) => r.status !== "passed")).toHaveLength(0);
    const pending = rows.filter((r) => (r.assertionResults || []).some((a) => a.status === "pending"));
    expect(pending.map((r) => r.name)).toEqual([DEAD]);
    const dead = rows.find((r) => r.name === DEAD);
    expect(dead.endTime - dead.startTime).toBeLessThanOrEqual(0);
    expect(dead.assertionResults).toHaveLength(7);
    expect(dead.assertionResults.every((a) => a.duration === undefined)).toBe(true);
  });
});

describe("N1-N4: a file that never started is replayed first and named", () => {
  const r = runRunner(realFixture());

  it("N1 the never-started file is the FIRST replay", () => {
    expect(phase1Calls(r.calls)).toHaveLength(1);
    expect(replayedFiles(r.calls)[0]).toBe(DEAD);
  });

  it("N2 the budget is respected and late finishers still fill it after the never-started file", () => {
    const files = replayedFiles(r.calls);
    // Budget K (=8) is TOTAL, and never-started files take their slot first
    // (scripts/lib/ci-crash-suspects.cjs: neverStarted.slice(0, budget), then
    // late fills the rest). So 1 never-started + 7 late finishers — not 9.
    expect(files).toHaveLength(8);
    const late = files.filter((f) => f !== DEAD);
    expect(late).toHaveLength(7);
    // every late finisher really ended inside the last 8s of the run
    const rows = realFixture().testResults;
    const lastEnd = Math.max(...rows.map((x) => x.endTime));
    for (const f of late) {
      const row = rows.find((x) => x.name === f);
      expect(row, f).toBeTruthy();
      expect(lastEnd - row.endTime, f).toBeLessThan(8000);
      expect(row.endTime - row.startTime, f).toBeGreaterThan(0);
    }
  });

  it("N3 the crash report names the never-started file on its own line", () => {
    expect(r.stdout).toMatch(/=== SHARD CRASH REPORT/);
    expect(r.stdout).toMatch(/NEVER STARTED .*w1110-action-verifier-silent-catch\.test\.js/);
  });

  it("N4 the next step fits a file that never started", () => {
    expect(r.stdout).toMatch(/never started/i);
    expect(r.stdout).toMatch(/run .*alone/i);
  });

  it("the runner still exits 1 — a red shard stays red", () => {
    expect(r.status).toBe(1);
  });
});

describe("N5 + N7: the other two shapes of red are unchanged", () => {
  it("N5 no never-started row -> the last K late finishers, as before", () => {
    const d = realFixture();
    const rows = d.testResults.filter((x) => x.name !== DEAD);
    const r = runRunner({ ...d, testResults: rows });
    const files = replayedFiles(r.calls);
    expect(phase1Calls(r.calls)).toHaveLength(1);
    expect(files).toHaveLength(8);
    expect(files).not.toContain(DEAD);
    expect(r.stdout).not.toMatch(/NEVER STARTED/);
    const lastEnd = Math.max(...rows.map((x) => x.endTime));
    for (const f of files) {
      expect(lastEnd - rows.find((x) => x.name === f).endTime, f).toBeLessThan(8000);
    }
  });

  it("N7 a failed row short-circuits phase 1b — phase 1 ran once, nothing is replayed", () => {
    const d = realFixture();
    const rows = d.testResults.map((x) =>
      x.name === DEAD ? { ...x, status: "failed", message: "AssertionError: injected" } : x,
    );
    const r = runRunner({ ...d, testResults: rows });
    expect(phase1Calls(r.calls)).toHaveLength(1);
    expect(replayedFiles(r.calls)).toHaveLength(0);
    expect(r.stdout).toMatch(/reported a failing verdict/);
    expect(r.stdout).toMatch(/FAILED .*w1110-action-verifier-silent-catch\.test\.js/);
    expect(r.status).toBe(1);
  });
});
