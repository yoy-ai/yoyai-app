// [LaneB batch 13] pin: memory engines EMPTY-tail fixes (ee:38 / re:34,372,457)
// Hermetic: YOY_DATA_DIR -> tmpdir BEFORE require (canonical resolver reads env).
// No vi.mock — CJS I/O via real tmpdir (r203/r204 convention).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-mem-eng-"));
process.env.YOY_DATA_DIR = TMP; // must be set before engines + dci-index resolve

const ee = require("../../runtime/sdk/memory/emotional-engine.js");
const re = require("../../runtime/sdk/memory/relationship-engine.js");

process.on("exit", () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (err) {
    console.error("[laneb-memory-engines-empty-tail] tmp cleanup failed: " + err.message);
  }
});

let passed = 0;
let failed = 0;
function t(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ok - " + name);
  } catch (e) {
    failed += 1;
    console.error("  FAIL - " + name + ": " + e.message);
  }
}

console.log("# laneb-memory-engines-empty-tail pins");
t("T1 counter seams exported, 0-init, correct keys", () => {
  assert.deepStrictEqual(ee.__laneBCounters, { dciResolveFallback: 0 }, "ee counters");
  assert.deepStrictEqual(
    re.__laneBCounters,
    { dciResolveFallback: 0, enricherStateSaveFailed: 0, optOutIntentCheckFailed: 0 },
    "re counters",
  );
});
t("T2 reset helper zeroes counters + warn flags (repeat-fire stays quiet)", () => {
  re.__laneBCounters.optOutIntentCheckFailed += 1;
  re.__laneBResetForTests();
  assert.strictEqual(re.__laneBCounters.optOutIntentCheckFailed, 0);
  ee.__laneBResetForTests();
  assert.strictEqual(ee.__laneBCounters.dciResolveFallback, 0);
});
t("T3 checkOptOutIntent(null) === false, zero visibility tax (fail-open unchanged)", () => {
  re.__laneBResetForTests();
  assert.strictEqual(re.checkOptOutIntent(null), false);
  assert.strictEqual(re.checkOptOutIntent(undefined), false);
  assert.strictEqual(re.checkOptOutIntent(""), false);
  assert.strictEqual(re.__laneBCounters.optOutIntentCheckFailed, 0, "no false-positive counting");
});
t("T4 opt-out intent CONTRACT: 'keep things professional' persists enabled=false in canonical tmpdir", () => {
  re.__laneBResetForTests();
  const fired = re.checkOptOutIntent("keep things professional with me from now please");
  assert.strictEqual(fired, true, "opt-out detected");
  assert.strictEqual(
    re.isDisabled(),
    true,
    "setEnabled(false) persisted + isDisabled observes it (canonical path under YOY_DATA_DIR tmp)",
  );
  assert.strictEqual(re.__laneBCounters.optOutIntentCheckFailed, 0, "happy path pays no visibility tax");
});
t("T5 emotional engine resolves + loads against same canonical tmpdir (no split-brain regression)", () => {
  const hint = ee.buildHint({ sessionCount: 1 });
  assert.ok(typeof hint === "string" || hint === null || hint === undefined, "buildHint tolerates thin state");
  assert.strictEqual(
    ee.__laneBCounters.dciResolveFallback,
    0,
    "canonical resolve succeeded in test env — no fallback fired",
  );
});
console.log(`# ${passed}/5 pins green`);
// Single owner for the failure signal: no process.exit (kills the vitest shard),
// and no throw on the happy path (that kept the sibling permanently red).
if (failed > 0) throw new Error(`${failed} pin(s) failed`);
