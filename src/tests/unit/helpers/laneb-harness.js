/**
 * Lane B node-style pin harness — the ONE owner of the three pieces every
 * `laneb-*-silent-catch.test.js` pin used to hand-spell, byte-identically, per file:
 *
 *   1. withWarnCapture(fn) — swap console.warn for a collector, ALWAYS restore it
 *      in a finally: a pin that throws must not leave the process muted.
 *   2. check(name, cond)   — "  ok - " / "  FAIL - " + the passed/failed tallies.
 *   3. settle(hard)        — exitCode, never a bare process.exit(): a hard exit
 *      truncates piped stdout before the "n passed, m failed" verdict line and
 *      can strand a CI shard mid-run.
 *
 * Contract for consumers:
 *   - counters are module scope (= one pin per node process). Every consumer is
 *     listed in vitest.config.js `exclude` as a node-style pin (r203/r204
 *     runner-mismatch reason), so no vitest worker imports two of them into one
 *     module registry and silently shares the tallies.
 *   - call summary(<pin name>) immediately before settle() so the verdict line
 *     keeps naming the pin that produced it.
 */
let passed = 0;
let failed = 0;

function check(name, cond) {
  if (cond) {
    passed++;
    console.log("  ok - " + name);
  } else {
    failed++;
    console.log("  FAIL - " + name);
  }
}

async function withWarnCapture(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    console.warn = orig;
  }
}

function settle(hard) {
  process.exitCode = hard || failed > 0 ? 1 : 0;
}

function summary(label) {
  console.log(`${label}: ${passed} passed, ${failed} failed`);
}

module.exports = { check, withWarnCapture, settle, summary };
