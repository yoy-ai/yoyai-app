#!/usr/bin/env node
/* scripts/ci-shard-runner.cjs — CI vitest shard runner with a HARD hang guard.
 *
 * WHY THIS EXISTS (2026-11-12)
 * ----------------------------
 * History on this repo: unit tests were sharded 4-way and given a 60-minute
 * job ceiling, yet shard 2/4 repeatedly burned the ENTIRE ceiling and was
 * cancelled (runs 42980406182, 42983257453, 43181314258, 43197141026 — the
 * last one stalled at 10:07:04Z and died at 11:05:09Z). Two consequences:
 *   1. No verdict — a cancelled shard hides whether the OTHER ~400 files in
 *      it are green, and blocks the PR from ever merging.
 *   2. No evidence — the runner reports "The operation was canceled" and the
 *      name of the file that blocked is never printed anywhere.
 * The root cause has resisted three rounds of static analysis because the
 * block is Linux-only (the same shard finishes in ~14s on macOS) and, being
 * a synchronous block, it freezes the worker thread so vitest's own
 * `testTimeout` (15s) can never fire.
 *
 * WHAT THIS SCRIPT DOES
 * ---------------------
 *   Phase 1: run the shard exactly as before, but under our own deadline
 *            (default 20 min, well under the 60 min job ceiling).
 *   Phase 2: only if Phase 1 exceeded the deadline — kill the whole process
 *            tree, then sweep the test files one-by-one with a per-file
 *            `timeout`, and PRINT THE NAMES of every file that blocks.
 *            The sweep is BOUNDED (2026-12-08). Run 47592013464 measured
 *            ~66s per 50 files on CI, i.e. ~47 min for all 2123 files: the
 *            60-min job died at 1450/2123 and Phase 3 never ran. Phase 2 now
 *            stops at CI_SWEEP_BUDGET_MS and lists THIS shard's own files
 *            first (the blocker is by definition one of them), so the names
 *            come out early and time is left over for Phase 3.
 *   Phase 3: only for the files Phase 2 caught — re-run each one and ask the
 *            frozen worker WHERE it is frozen (file + line). Handled by
 *            scripts/ci-hang-stack.cjs; pure diagnostics, it never changes how
 *            a test runs. Skipped entirely when Phase 2 caught nothing.
 *
 * Net effect: CI can never silently burn 60 minutes again, and the very next
 * failure names the culprit instead of requiring another forensic run.
 *
 * Usage: node scripts/ci-shard-runner.cjs <shard> <total>
 *   env CI_SHARD_BUDGET_MS     phase-1 deadline (default 1200000 = 20 min)
 *   env CI_SWEEP_TIMEOUT        per-file sweep timeout in seconds (default 90)
 *   env CI_SWEEP_BUDGET_MS      total time Phase 2 may take (default 900000 = 15 min)
 *   env CI_PHASE2_RESERVE_MS    time kept free for Phase 3, taken out of the
 *                              phase-1 deadline (default 1200000 = 20 min)
 *   env CI_STACK_RUN_SECONDS    phase-3 run length per file (default 45)
 *   env CI_STACK_MAX_FILES      most files phase 3 will stack (default 5)
 *   env CI_STACK_TIMEOUT_MS     passed through to ci-hang-stack.cjs
 */
"use strict";

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Set by phase1b so the crash report can name files that never started a test.
let LAST_NEVER_STARTED = [];
const { selectCrashSuspects } = require("./lib/ci-crash-suspects.cjs");

const shard = String(process.argv[2] || "1");
const total = String(process.argv[3] || "4");
const BUDGET_MS = Number(process.env.CI_SHARD_BUDGET_MS || 20 * 60 * 1000);
const SWEEP_TIMEOUT = String(process.env.CI_SWEEP_TIMEOUT || "90");
const SWEEP_BUDGET_MS = Number(process.env.CI_SWEEP_BUDGET_MS || 15 * 60 * 1000);
// Time Phase 3 needs: one stack run per candidate, plus overhead.
const PHASE3_RESERVE_MS =
  Number(process.env.CI_PHASE2_RESERVE_MS) >= 0
    ? Number(process.env.CI_PHASE2_RESERVE_MS)
    : 5 * 45 * 1000;
const STACK_RUN_SECONDS = Number(process.env.CI_STACK_RUN_SECONDS || 45);
const STACK_MAX_FILES = Number(process.env.CI_STACK_MAX_FILES || 5);

function log(msg) {
  // single line, flushed — survives a killed child
  process.stdout.write(`[ci-shard ${shard}/${total}] ${msg}\n`);
}

function listTestFiles() {
  const r = spawnSync(
    "git",
    ["ls-files", "src/tests/unit", "src/runtime"],
    { encoding: "utf8", maxBuffer: 1 << 28 }
  );
  if (r.status !== 0) {
    log("WARN git ls-files failed — sweep disabled");
    return [];
  }
  return r.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter((f) => f.endsWith(".test.js"))
    .filter((f) => fs.existsSync(f));
}

// Same file -> shard mapping vitest uses (BaseSequencer.shard, vitest 4.1.5):
// sha1 of "/" + the file's path relative to the config root, files sorted by
// that hash, then sliced into <total> equal ranges. Used ONLY to order the
// sweep — if this ever drifts from vitest, the sweep still covers every file,
// just in a less useful order.
function orderForShard(files) {
  try {
    const crypto = require("crypto");
    const rows = files
      .map((spec) => ({
        spec,
        h: crypto.createHash("sha1").update("/" + spec).digest("hex"),
      }))
      .sort((a, b) => (a.h < b.h ? -1 : a.h > b.h ? 1 : 0));
    const n = rows.length;
    const count = Number(total) || 1;
    const index = Number(shard) || 1;
    const base = Math.floor(n / count);
    const rem = n % count;
    const size = index <= rem ? base + 1 : base;
    const start = index <= rem ? size * (index - 1) : rem * (base + 1) + (index - rem - 1) * base;
    const own = rows.slice(start, start + size).map((r) => r.spec);
    const rest = rows.slice(0, start).concat(rows.slice(start + size)).map((r) => r.spec);
    return { files: own.concat(rest), own: own.length };
  } catch (e) {
    log(`WARN shard ordering failed (${e && e.message ? e.message : e}) — plain order`);
    return { files, own: 0 };
  }
}

function killTree(pid) {
  // children first (vitest forks / spawned node+python), then the parent
  spawnSync("pkill", ["-TERM", "-P", String(pid)], { stdio: "ignore" });
  spawnSync("pkill", ["-KILL", "-P", String(pid)], { stdio: "ignore" });
  try {
    process.kill(pid, "SIGKILL");
  } catch (_) {
    /* already gone */
  }
}

function phase1() {
  return new Promise((resolve) => {
    const args = [
      "vitest",
      "run",
      `--shard=${shard}/${total}`,
      "--reporter=dot",
      "--reporter=json",
      `--outputFile=/tmp/vitest-timings-${shard}.json`,
    ];
    // never reserve more than half the budget, and never leave phase 1 under 60s
    const reserve = Math.min(PHASE3_RESERVE_MS, Math.floor(BUDGET_MS / 2));
    const deadline = Math.max(BUDGET_MS - reserve, 60000);
    log(
      `phase 1: npx ${args.join(" ")} (deadline ${deadline / 1000}s of ` +
        `${BUDGET_MS / 1000}s — ${reserve / 1000}s kept for phase 3)`
    );
    const child = spawn("npx", args, { stdio: "inherit" });
    let exceeded = false;
    const timer = setTimeout(() => {
      exceeded = true;
      log("DEADLINE EXCEEDED — killing the shard process tree");
      killTree(child.pid);
    }, deadline);

    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      log(`phase 1 exit code=${code} signal=${signal} exceeded=${exceeded}`);
      resolve({ code, exceeded });
    });
  });
}

function readRows() {
  const p = `/tmp/vitest-timings-${shard}.json`;
  try {
    const d = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(d.testResults) ? d.testResults : [];
  } catch (e) {
    log(`phase 1b: WARN cannot read ${p} (${e && e.message ? e.message : e})`);
    return null;
  }
}

function phase1b() {
  // Runs only after phase 1 produced a RED verdict without hitting the deadline.
  //
  // Two shapes of red are possible here and they need different evidence:
  //  (a) files reported as failed -> vitest already names them; just list them.
  //  (b) every row says "passed" and the run is still red -> a worker died AFTER
  //      its files finished (teardown crash / OOM). Nothing names it: run
  //      48186633336 reported 522/522 rows passed, 0 failed tests, and two
  //      "Worker forks emitted error" lines — the culprits were anonymous.
  //      For (b) the only honest move is to replay the files that ended last,
  //      in isolation, and see which one takes the worker down.
  const rows = readRows();
  if (!rows) return [];

  const failed = rows.filter((r) => r.status && r.status !== "passed");
  if (failed.length > 0) {
    log(`phase 1b: ${failed.length} file(s) reported a failing verdict:`);
    for (const f of failed) log(`  FAILED ${String(f.name || f.file || "?")}`);
    return failed.map((f) => String(f.name || f.file || "?"));
  }

  const withTimes = rows.filter(
    (r) => Number.isFinite(r.endTime) && Number.isFinite(r.startTime)
  );
  const K = Number(process.env.CI_CRASH_SUSPECTS || 8);
  // W5136 (Fay, 2026-12-13): suspicion order, not file order. The old
  //   withTimes.filter(teardown || never-started).slice(-K)
  // kept the last K files in the artifact's ALPHABETICAL order, so files that
  // never started a test (a worker died before them) were sliced away first —
  // on run 48186633336 the culprit was among the 42 candidates but outside the
  // 8 replayed, and the report printed "(none named)". The selector now replays
  // never-started files first and only then fills the budget with late enders.
  const selection = selectCrashSuspects(rows, K);
  const suspects = selection.suspects;
  LAST_NEVER_STARTED = selection.neverStarted;
  if (selection.neverStarted.length > 0) {
    log(
      `phase 1b: ${selection.neverStarted.length} file(s) NEVER STARTED — a worker died before them ` +
        `(prime suspects, replayed first):`
    );
    for (const f of selection.neverStarted) log(`  NEVER-STARTED ${f}`);
  }
  if (selection.truncated > 0) {
    log(
      `phase 1b: ${selection.truncated} further suspect(s) named but NOT replayed ` +
        `(budget ${selection.budget}, raise CI_CRASH_SUSPECTS to cover them)`
    );
  }

  if (suspects.length === 0) {
    log("phase 1b: every file passed and none ended near the crash — no suspect to replay");
    return [];
  }
  log(
    `phase 1b: every file reported passed, so a worker died after its files finished. ` +
      `Replaying the last ${suspects.length} file(s) in isolation (60s each):`
  );
  const crashed = [];
  for (const f of suspects) {
    const started = Date.now();
    const r = spawnSync("timeout", ["60s", "npx", "vitest", "run", f, "--reporter=dot"], {
      stdio: "ignore",
    });
    const secs = Math.round((Date.now() - started) / 1000);
    if (r.status !== 0) {
      crashed.push(f);
      log(`  CRASHED-IN-ISOLATION ${f} (exit ${r.status}, ${secs}s)`);
    } else {
      log(`  clean alone ${f} (${secs}s)`);
    }
  }
  if (crashed.length === 0) {
    // W5137 (Fay, 2026-12-13): a never-started file has NO start time, so "the
    // death needs the shard's concurrency" is a guess, and maxForks=1 cannot
    // help — there is nothing to serialise when the worker died before the
    // file's first test (ledger 184). Point the next step at the file itself.
    if (LAST_NEVER_STARTED.length > 0) {
      log(
        `phase 1b: no replayed suspect crashed on its own, but ${LAST_NEVER_STARTED.length} ` +
          "file(s) NEVER STARTED — the worker died before their first test, so there is no " +
          "failing test to reproduce. (next step: run each NEVER STARTED file alone — " +
          "npx vitest run <file>)"
      );
    } else {
      log(
        "phase 1b: no suspect reproduces alone — the death needs the shard's concurrency " +
          "(next step: reopen with --poolOptions.forks.maxForks=1 to serialise attribution)"
      );
    }
  }
  return crashed;
}
function phase2() {
  const all = listTestFiles();
  const { files, own } = orderForShard(all);
  const started = Date.now();
  const stopAt = started + SWEEP_BUDGET_MS;
  log(
    `phase 2: sweeping ${files.length} test files at ${SWEEP_TIMEOUT}s each ` +
      `(this shard's ${own} first; budget ${Math.round(SWEEP_BUDGET_MS / 60000)}m)`
  );
  const hung = [];
  let swept = 0;
  for (let i = 0; i < files.length; i++) {
    // A file already known to block gets a full timeout here, so check the
    // budget BEFORE starting each one — never start one we cannot finish.
    if (Date.now() >= stopAt) {
      log(
        `SWEEP BUDGET SPENT after ${Math.round((Date.now() - started) / 1000)}s — ` +
          `${swept}/${files.length} swept, ${files.length - swept} NOT swept`
      );
      break;
    }
    const f = files[i];
    const r = spawnSync(
      "timeout",
      [`${SWEEP_TIMEOUT}s`, "npx", "vitest", "run", f, "--reporter=dot"],
      { stdio: "ignore" }
    );
    swept++;
    // 124 = timeout fired; 137 = SIGKILL after --kill-after
    if (r.status === 124 || r.status === 137 || r.signal === "SIGTERM") {
      hung.push(f);
      log(`HUNG  (${r.status}) ${f}`);
    } else if (swept % 50 === 0) {
      log(`  swept ${swept}/${files.length}, hangs so far: ${hung.length}`);
    }
  }
  if (hung.length === 0) {
    log("phase 2: no single file reproduces the block in isolation");
  } else {
    log(`phase 2: ${hung.length} blocking file(s):`);
    for (const h of hung) log(`  BLOCKER ${h}`);
  }
  return hung;
}

function phase3(hung) {
  // Diagnostics only. Runs AFTER the shard has already failed with no verdict,
  // so nothing here can turn a green run red or a red run green.
  const tool = path.join(__dirname, "ci-hang-stack.cjs");
  if (!fs.existsSync(tool)) {
    log("phase 3: WARN ci-hang-stack.cjs missing — no stack");
    return;
  }
  const targets = hung.slice(0, STACK_MAX_FILES);
  if (targets.length < hung.length) {
    log(`phase 3: stacking the first ${targets.length} of ${hung.length} file(s)`);
  }
  for (const f of targets) {
    log(`phase 3: taking a stack for ${f} (${STACK_RUN_SECONDS}s run)`);
    const started = Date.now();
    // backstop only: ci-hang-stack.cjs kills its own tree at the end of its run
    const r = spawnSync("node", [tool, f, String(STACK_RUN_SECONDS)], {
      stdio: "inherit",
      timeout: (STACK_RUN_SECONDS + 40) * 1000,
      killSignal: "SIGKILL",
    });
    const secs = Math.round((Date.now() - started) / 1000);
    if (r.error) {
      log(`phase 3: WARN ${f}: ${r.error.code || r.error.message} after ${secs}s`);
    } else {
      log(`phase 3: ${f} exit code=${r.status} signal=${r.signal} in ${secs}s`);
    }
  }
}

(async () => {
  const r = await phase1();
  if (!r.exceeded) {
    if (r.code === 0) process.exit(0);
    // Red without a deadline kill: the verdict exists, but a worker may have
    // died mid-file and taken its file's name with it. Name it, then fail.
    const crashed = phase1b();
    log("=== SHARD CRASH REPORT (copy this block into the issue) ===");
    log(`shard: ${shard}/${total}`);
    // W5137 (Fay, 2026-12-13): "(none named)" used to be printed even when the
    // never-started row had already identified the culprit, so the report
    // actively pointed away from it (ledger 184). Name what we know; reserve
    // "(none named)" for the case where we genuinely know nothing.
    if (crashed.length > 0) {
      log(`crashed workers: ${crashed.join(", ")}`);
    } else if (LAST_NEVER_STARTED.length > 0) {
      log("crashed workers: (none reproduced in isolation — see NEVER STARTED below)");
    } else {
      log("crashed workers: (none named)");
    }
    if (LAST_NEVER_STARTED.length > 0) {
      log(`never started (worker died before them): ${LAST_NEVER_STARTED.join(", ")}`);
      for (const f of LAST_NEVER_STARTED) log(`NEVER STARTED ${f}`);
      log(
        "next step: run each NEVER STARTED file alone (npx vitest run <file>) — it has no " +
          "start time, so the worker died before its first test; shard concurrency is not the " +
          "first variable to chase"
      );
    }
    process.exit(1);
  }
  log("phase 1 produced NO verdict — starting forensic sweep");
  const hung = phase2();
  phase3(hung);
  log("=== SHARD HANG REPORT (copy this block into the issue) ===");
  log(`shard: ${shard}/${total}`);
  log(`blockers: ${hung.length === 0 ? "(none isolated)" : hung.join(", ")}`);
  log("stacks: see the [ci-hang-stack] lines above");
  process.exit(1);
})();
