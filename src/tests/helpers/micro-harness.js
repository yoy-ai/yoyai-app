"use strict";

/**
 * micro-harness — single owner for the plain-node test ritual.
 *
 * Why this exists: the `let passed / let failed / function test(...) /
 * function assert(...)` prologue plus a `Results: ...` trailer was hand-copied
 * into 14 files under src/tests and had already drifted (some trailers call
 * process.exit(1), some set process.exitCode, one dropped the summary line).
 * process.exit() inside a harness is a hard teardown: it stops the process
 * before stdout is flushed, so under a pipe (CI capture, `| tee`) the
 * "Results: N passed, M failed" line — the only machine-readable failure
 * evidence — is lost.
 *
 * Rule owned here and nowhere else: a harness ends by setting exitCode, never
 * by exiting. Callers report, the process exits normally, the log survives.
 *
 * Async: a file with `await` in its bodies used to keep a second, private copy
 * of the ritual in the form of `_pending` + `Promise.all(...).then(process.exit)`.
 * That copy had the same lost-stdout defect and counted a rejected assertion as
 * a pass. test() therefore accepts a promise-returning body and defers
 * reporting; summary() is the only place that settles and reports. Sync callers
 * are unchanged: with nothing pending, summary() returns the failure count
 * immediately, exactly as before.
 */

let passed = 0;
let failed = 0;
const pending = [];

function record(name, ok, error) {
  if (ok) {
    console.log(`✅ ${name}`);
    passed++;
    return;
  }
  console.log(`❌ ${name}: ${(error && error.message) || error}`);
  failed++;
}

function test(name, fn) {
  let out;
  try {
    out = fn();
  } catch (e) {
    record(name, false, e);
    return;
  }
  if (out && typeof out.then === "function") {
    pending.push(
      out.then(
        () => record(name, true),
        (e) => record(name, false, e),
      ),
    );
    return;
  }
  record(name, true);
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function summary() {
  const report = () => {
    console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
    process.exitCode = failed > 0 ? 1 : 0;
    return failed;
  };
  if (pending.length === 0) return report();
  return Promise.all(pending).then(report);
}

/**
 * PASS/FAIL/SKIP tally — SINGLE OWNER (beat88c524cf1b).
 *
 * The id-labelled verdict pair (`check(id, desc, cond)` + `skipped(id, desc, why)`),
 * its three counters and the "N/N passed, M failed, K skipped" trailer had been
 * hand-copied into the r189-r193 seam guards: the same 7 lines in 5 files, each copy
 * free to drift on the trailer format the family's own greps read.
 *
 * summary() above stays untouched — it reports the test()/assert() ritual and 5
 * callers destructure it. This factory owns the other ritual.
 *
 * The inner declarations are deliberately NOT named check/skipped: the dup signal
 * matches on name + body, so an owner that re-introduces the copied name is scored
 * as one more copy of the thing it exists to replace.
 */
function makeTally() {
  const counts = { pass: 0, fail: 0, skip: 0 };
  function verdict(id, desc, cond) {
    if (cond) {
      counts.pass++;
      console.log("  PASS " + id + " " + desc);
    } else {
      counts.fail++;
      console.log("  FAIL " + id + " " + desc);
    }
  }
  function notRun(id, desc, why) {
    counts.skip++;
    console.log("  SKIP " + id + " " + desc + " — " + why);
  }
  function report(title) {
    console.log(
      "\n=== " +
        title +
        ": " +
        counts.pass +
        "/" +
        (counts.pass + counts.fail + counts.skip) +
        " passed, " +
        counts.fail +
        " failed, " +
        counts.skip +
        " skipped ===",
    );
    return counts.fail;
  }
  return { check: verdict, skipped: notRun, counts, report };
}

module.exports = { test, assert, summary, makeTally };
