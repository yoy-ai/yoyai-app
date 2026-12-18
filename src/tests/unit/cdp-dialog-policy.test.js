// G14 φd tests — cdp-dialog-policy: tiered native dialog decisions
// [C1007 2026-11-13 harness migration] `const { test } = require("node:test")`
// removed: under vitest the node:test runner never registers a suite, so this file
// was permanently red as "No test suite found" even though all 7 assertions pass
// (both under `node --test` AND at collection time). `test` now resolves from the
// repo vitest config globals (same CJS convention as laneb-wba-session C999 / PR
// #1882 — do NOT require("vitest") in CJS, this version dies on it). Bodies untouched.
const assert = require("node:assert");
const { decideAction, resolvePolicy, POLICY_ENV } = require("../../tools/cdp-dialog-policy.js");

test("L1 alert always accepts regardless of env", () => {
  assert.deepStrictEqual(decideAction("alert", undefined), {
    accept: true,
    reason: "alert auto-accept",
  });
  assert.strictEqual(decideAction("alert", "stay").accept, true);
});

test("L1 confirm/prompt/unknown always accept", () => {
  for (const t of ["confirm", "prompt", "", "weird-type"]) {
    assert.strictEqual(decideAction(t, undefined).accept, true);
    assert.match(decideAction(t, undefined).reason, /auto-accept|accept/);
  }
});

test("L2 beforeunload default = leave (CDP lane legacy-compat)", () => {
  const d = decideAction("beforeunload", undefined);
  assert.strictEqual(d.accept, true);
  assert.match(d.reason, /policy=leave/);
});

test("L2 env override stay protects unsaved state", () => {
  const d = decideAction("beforeunload", "stay");
  assert.strictEqual(d.accept, false);
  assert.match(d.reason, /policy=stay/);
});

test("L2 case/whitespace-insensitive; unknown env falls to default", () => {
  assert.strictEqual(resolvePolicy("  STAY  "), "stay");
  assert.strictEqual(resolvePolicy("Stay"), "stay");
  assert.strictEqual(resolvePolicy("garbage"), "leave");
  assert.strictEqual(resolvePolicy(null), "leave");
});

test("L4 never-throw on hostile input", () => {
  assert.doesNotThrow(() => decideAction(null, null));
  assert.doesNotThrow(() => decideAction(12345, {}));
  const d = decideAction(undefined, { toString: null });
  assert.strictEqual(typeof d.accept, "boolean");
  assert.strictEqual(typeof d.reason, "string");
});

test("POLICY_ENV constant exported for wiring", () => {
  assert.strictEqual(POLICY_ENV, "CDP_BEFOREUNLOAD_POLICY");
});
