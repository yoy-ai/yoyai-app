/** [AME v2 Wave 0] lock hygiene + BOM tolerance + preflight — regression suite.
 *  Root causes from the 2026-11-01 eight-agent retrospective:
 *  - W297 lock steal under live owner (no renewal)      → renewLock tests
 *  - 6.9h stale lock never swept (dead pid)             → sweepStaleLocks tests
 *  - PowerShell BOM killed JSON.parse → whole queue     → BOM read tests
 *  - Blind ticks: no STOP gate / ledger / budget check  → step0-preflight tests
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert";
import { describe, it } from "vitest";

import { MissionStore } from "../../runtime/ame/mission-store";
import { runStep0Preflight, CHECKS } from "../../runtime/ame/step0-preflight";

function tmpMissionsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ame-wave0-"));
}

function makeStore(dir, id = "m-test") {
  const store = new MissionStore({ dir: path.join(dir, id) });
  store.create({ objective: "wave0 test", plan: [{ id: "u1", title: "one" }] });
  return store;
}

// A pid that is guaranteed dead on every platform: spawn was pid 1's opposite —
// use a very high pid and assert it is not alive before relying on it.
function deadPid() {
  for (const candidate of [999999, 999998, 999997]) {
    try {
      process.kill(candidate, 0);
    } catch (e) {
      if (e.code === "ESRCH") return candidate;
    }
  }
  throw new Error("no dead pid found");
}

describe("wave0.2 renewLock", () => {
  it("renewal re-stamps .at and counts renewals (fresh age)", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir);
    const acq = store.acquireLock();
    assert.ok(acq.ok);
    const before = JSON.parse(fs.readFileSync(store.lockPath, "utf-8"));
    return new Promise((resolve) => {
      setTimeout(() => {
        assert.ok(store.renewLock());
        const after = JSON.parse(fs.readFileSync(store.lockPath, "utf-8"));
        assert.ok(after.at > before.at, "at must advance");
        assert.equal(after.renewals, 1);
        assert.equal(after.pid, process.pid);
        resolve();
      }, 15);
    });
  });

  it("renewal fails when another pid owns the lock", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir);
    fs.writeFileSync(
      store.lockPath,
      JSON.stringify({ owner: "other", pid: deadPid() + 1 === 0 ? 1 : 4194303, at: Date.now() }),
      "utf-8",
    );
    // 4194303 may be alive on some systems; force a foreign pid via EPERM-proof trick:
    // overwrite with a pid that is certainly not us
    fs.writeFileSync(store.lockPath, JSON.stringify({ owner: "other", pid: deadPid(), at: Date.now() }), "utf-8");
    assert.equal(store.renewLock(), false);
  });

  it("completeUnit renews the lock we own (W297 guard)", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir);
    assert.ok(store.acquireLock().ok);
    store.startUnit("u1"); // pending → running
    store.completeUnit("u1", { ok: true });
    const lock = JSON.parse(fs.readFileSync(store.lockPath, "utf-8"));
    assert.equal(lock.renewals, 1, "completion must have renewed the lock");
  });
});

describe("wave0.2 sweepStaleLocks", () => {
  it("reclaims dead-pid locks by RENAME (forensics kept), leaves live locks alone", () => {
    const dir = tmpMissionsDir();
    const s1 = makeStore(dir, "m-dead");
    fs.writeFileSync(s1.lockPath, JSON.stringify({ owner: "x", pid: deadPid(), at: Date.now() }), "utf-8");
    const s2 = makeStore(dir, "m-live");
    assert.ok(s2.acquireLock().ok);

    const { reclaimed, skipped } = MissionStore.sweepStaleLocks(dir);
    assert.equal(reclaimed.length, 1);
    assert.ok(reclaimed[0].includes("m-dead"));
    assert.ok(fs.existsSync(reclaimed[0]), "reclaimed lock must be renamed, not unlinked");
    assert.ok(fs.existsSync(s2.lockPath), "live lock must survive");
    assert.ok(skipped >= 1);
  });

  it("unreadable (torn) lock is reclaimed", () => {
    const dir = tmpMissionsDir();
    const s = makeStore(dir, "m-torn");
    fs.writeFileSync(s.lockPath, '{"owner":"x","pid":', "utf-8"); // torn JSON
    const { reclaimed } = MissionStore.sweepStaleLocks(dir);
    assert.equal(reclaimed.length, 1);
  });
});

describe("wave0.4 BOM tolerance", () => {
  it("ledger with UTF-8 BOM still loads (PowerShell writer class)", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir, "m-bom");
    const raw = JSON.parse(fs.readFileSync(store.ledgerPath, "utf-8"));
    fs.writeFileSync(store.ledgerPath, "\uFEFF" + JSON.stringify(raw), "utf-8");
    const reloaded = store.load();
    assert.ok(reloaded, "BOM-prefixed ledger must parse");
    assert.equal(reloaded.id, "m-bom");
  });

  it("lock with BOM is readable by isLocked", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir, "m-bom-lock");
    assert.ok(store.acquireLock().ok);
    const raw = fs.readFileSync(store.lockPath, "utf-8");
    fs.writeFileSync(store.lockPath, "\uFEFF" + raw, "utf-8");
    assert.equal(store.isLocked(), true, "own live lock with BOM must read as locked");
  });
});

describe("wave0.3 step0-preflight", () => {
  it("STOP gate blocks the tick", () => {
    const dir = tmpMissionsDir();
    fs.writeFileSync(path.join(dir, "AME-STOP"), "stop", "utf-8");
    const pf = runStep0Preflight({ missionsDir: dir });
    assert.equal(pf.pass, false);
    assert.ok(pf.failures.some((f) => f.check === CHECKS.STOP_GATE));
  });

  it("BOM/torn ledger is flagged as a failure (no ghost reasoning)", () => {
    const dir = tmpMissionsDir();
    const store = makeStore(dir, "m-ghost");
    fs.writeFileSync(
      store.ledgerPath,
      "\uFEFF" + JSON.stringify({ id: "m-ghost", objective: "x", status: "active", units: "not-an-array" }),
      "utf-8",
    );
    const pf = runStep0Preflight({ missionsDir: dir });
    assert.equal(pf.pass, false);
    assert.ok(pf.failures.some((f) => f.check === CHECKS.LEDGER_PARSEABLE));
  });

  it("budget below floor refuses to start a half-session", () => {
    const dir = tmpMissionsDir();
    const pf = runStep0Preflight({ missionsDir: dir, budgetRemaining: 1, minBudget: 3 });
    assert.equal(pf.pass, false);
    assert.ok(pf.failures.some((f) => f.check === CHECKS.BUDGET));
  });

  it("missing home/repo dir is an ENV_PATHS failure (C:/Users/user class)", () => {
    const dir = tmpMissionsDir();
    const pf = runStep0Preflight({
      missionsDir: dir,
      homeDir: "/definitely/not/a/real/home/xyz",
      repoDir: "/nope/repo",
    });
    assert.equal(pf.pass, false);
    assert.equal(pf.failures.filter((f) => f.check === CHECKS.ENV_PATHS).length, 2);
  });

  it("dead watchdog is a FAILURE not a skip (Boss-must-never-be-only-monitor rule)", () => {
    const dir = tmpMissionsDir();
    const pf = runStep0Preflight({ missionsDir: dir, probes: { watchdogAlive: () => false } });
    assert.equal(pf.pass, false);
    assert.ok(pf.failures.some((f) => f.check === CHECKS.WATCHDOG_ALIVE));
  });

  it("clean dir passes with notes", () => {
    const dir = tmpMissionsDir();
    makeStore(dir, "m-clean");
    const pf = runStep0Preflight({ missionsDir: dir, budgetRemaining: 40, probes: { watchdogAlive: () => true } });
    assert.equal(pf.pass, true, JSON.stringify(pf.failures));
    assert.ok(pf.notes.length >= 2);
  });
});
