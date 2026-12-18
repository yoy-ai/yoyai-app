/** [AME v2 Wave 1] efficiency trio — regression suite.
 *  hasRunnableWork (zero-token pre-flight) / estMinutes window fit /
 *  anti-churn cap + parkExhaustedUnits / recheck-signal auto-unblock.
 *  Root causes: 20+ empty heartbeat sessions (David R1), 10-min window
 *  killing big units (Ivan P2), 14-16 attempts before parking + Boss
 *  hand-editing mission.json at 00:18 (Ivan P5).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { describe, it } from "vitest";

import { MissionStore } from "../../runtime/ame/mission-store";

function tmpMissionsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ame-wave1-"));
}

function makeStore(dir, id, plan) {
  const store = new MissionStore({ dir: path.join(dir, id) });
  store.create({ objective: "wave1 test", plan: plan || [{ id: "u1", title: "one" }] });
  return store;
}

describe("wave1.2 hasRunnableWork (zero-token pre-flight)", () => {
  it("ok: pending unit → runnable with next pointer", () => {
    const s = makeStore(tmpMissionsDir(), "m-ok");
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, true);
    assert.equal(w.next.id, "u1");
    assert.equal(w.reason, "ok");
  });

  it("drained-clean: all done → not runnable, honest reason", () => {
    const s = makeStore(tmpMissionsDir(), "m-done");
    s.startUnit("u1");
    s.completeUnit("u1");
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, false);
    assert.equal(w.reason, "drained-clean");
  });

  it("parked/blocked remain → reason names it (needs Boss)", () => {
    const s = makeStore(tmpMissionsDir(), "m-park");
    s.parkUnit("u1", "waiting on Boss");
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, false);
    assert.match(w.reason, /parked/);
  });

  it("no mission on disk → reason no-mission, never throws", () => {
    const dir = tmpMissionsDir();
    const s = new MissionStore({ dir: path.join(dir, "m-ghost") });
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, false);
    assert.match(w.reason, /no-mission/);
  });
});

describe("wave1.3 estMinutes window fit", () => {
  it("big unit in small window is skipped and reported as window-deferred", () => {
    const s = makeStore(tmpMissionsDir(), "m-win", [{ id: "u1", title: "big", estMinutes: 30 }]);
    const w = s.hasRunnableWork({ windowMs: 10 * 60 * 1000 });
    assert.equal(w.runnable, false);
    assert.match(w.reason, /window-deferred/);
    assert.equal(s.nextRunnable({ windowMs: 10 * 60 * 1000 }), null);
  });

  it("same unit in a big window is runnable", () => {
    const s = makeStore(tmpMissionsDir(), "m-win2", [{ id: "u1", title: "big", estMinutes: 30 }]);
    assert.ok(s.nextRunnable({ windowMs: 60 * 60 * 1000 }));
    assert.equal(s.hasRunnableWork({ windowMs: 60 * 60 * 1000 }).runnable, true);
  });

  it("no estMinutes → window ignored (back-compat)", () => {
    const s = makeStore(tmpMissionsDir(), "m-win3");
    assert.ok(s.nextRunnable({ windowMs: 1000 }));
  });
});

describe("wave1.6 anti-churn cap + park", () => {
  it("unit at default cap 5 is not runnable and gets parked with journal", () => {
    const s = makeStore(tmpMissionsDir(), "m-cap");
    for (let i = 0; i < 5; i++) {
      s.startUnit("u1");
      s.blockUnit("u1", "x");
      s.requeueParked();
    }
    // u1 now has attempts=5 (requeueParked returns it to pending)
    const w = s.hasRunnableWork();
    assert.equal(w.runnable, false);
    assert.match(w.reason, /cap-blocked/);
    const parked = s.parkExhaustedUnits();
    assert.deepEqual(parked, ["u1"]);
    const u = s.currentUnit() || {};
    const d = s.load();
    const unit = d.units.find((x) => x.id === "u1");
    assert.equal(unit.status, "parked");
    assert.ok(unit.blockers.some((b) => /anti-churn cap/.test(b)));
    // idempotent
    assert.deepEqual(s.parkExhaustedUnits(), []);
  });

  it("per-unit maxAttempts override respected", () => {
    const s = makeStore(tmpMissionsDir(), "m-cap2", [{ id: "u1", title: "stubborn", maxAttempts: 2 }]);
    s.startUnit("u1");
    s.blockUnit("u1", "x");
    s.requeueParked();
    s.startUnit("u1");
    s.blockUnit("u1", "x");
    s.requeueParked();
    assert.equal(s.hasRunnableWork().runnable, false, "attempts=2 must hit the per-unit cap of 2");
  });
});

describe("wave1.6 recheck-signal auto-unblock", () => {
  it("file-exists signal: blocked unit unblocks when the file appears", () => {
    const dir = tmpMissionsDir();
    const marker = path.join(dir, "token-done.txt");
    const s = makeStore(dir, "m-file", [
      { id: "u1", title: "wait-file", recheck: { type: "file-exists", value: marker } },
    ]);
    s.startUnit("u1");
    s.blockUnit("u1", "waiting for marker");
    assert.deepEqual(s.checkAutoUnblock(), [], "signal absent → stays blocked");
    fs.writeFileSync(marker, "done", "utf-8");
    assert.deepEqual(s.checkAutoUnblock(), ["u1"], "signal satisfied → unblocked");
    const d = s.load();
    assert.equal(d.units[0].status, "pending");
    assert.equal(s.hasRunnableWork().runnable, true);
  });

  it("env-set signal: env var presence unblocks", () => {
    const s = makeStore(tmpMissionsDir(), "m-env", [
      { id: "u1", title: "wait-env", recheck: { type: "env-set", value: "YOY_WAVE1_TEST_FLAG" } },
    ]);
    s.startUnit("u1");
    s.blockUnit("u1", "waiting for env");
    assert.deepEqual(s.checkAutoUnblock(), []);
    process.env.YOY_WAVE1_TEST_FLAG = "1";
    try {
      assert.deepEqual(s.checkAutoUnblock(), ["u1"]);
    } finally {
      delete process.env.YOY_WAVE1_TEST_FLAG;
    }
  });

  it("malformed recheck is normalised away (no crash, no unblock)", () => {
    const s = makeStore(tmpMissionsDir(), "m-bad", [
      { id: "u1", title: "x", recheck: { type: "git-merge", value: "abc" } },
    ]);
    s.startUnit("u1");
    s.blockUnit("u1", "waiting");
    assert.deepEqual(s.checkAutoUnblock(), []);
    const d = s.load();
    assert.equal(d.units[0].recheck, null);
  });
});
