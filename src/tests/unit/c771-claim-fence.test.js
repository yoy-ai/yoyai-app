/**
 * [AME C771] claim-fence tests — cross-instance duplicate-fire fix.
 * Root cause: 2 Electron instances × 2 schedulers each = 4 schedulers poll
 * the same scheduled.json; every existing guard was per-process. Live
 * evidence: duplicate email digest fired ~7x in 17 min (Boss report).
 * O_CREAT|O_EXCL lockfile = machine-wide winner-takes-fire CAS.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { mkTmpDir } from "../helpers/tmp-dir.js";
const require = createRequire(import.meta.url);

const { claimTaskFire, CLAIM_TTL_MS } = require("../../runtime/scheduler/claim-fence.js");
const { TaskStore } = require("../../runtime/scheduler/task-store.js");

const tmpDir = () => mkTmpDir("c771-fence-");

function makeStore(dir) {
  return new TaskStore(dir);
}

function seedTask(store, task) {
  const data = store.load();
  data.tasks = data.tasks.filter((t) => t.id !== task.id);
  data.tasks.push(task);
  store.save(data);
}

const RECURRING_DUE = {
  id: "digest-every-15min",
  message: "check email digest",
  active: true,
  status: "PENDING",
  intervalMs: 15 * 60 * 1000,
  nextFireAt: Date.now() - 1000, // due
  fireCount: 0,
};

describe("[C771] claim-fence: cross-instance fire claim", () => {
  let dir;

  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("winner claims, loser stands down (the live 2-instance scenario)", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE });

    const win = claimTaskFire(store, RECURRING_DUE);
    expect(win).not.toBeNull();
    expect(typeof win).toBe("function");

    // Second scheduler (other instance, same store file) must lose.
    const store2 = makeStore(dir);
    const lose = claimTaskFire(store2, RECURRING_DUE);
    expect(lose).toBeNull();

    win();
    // After release, a later tick may claim again (recurring semantics).
    const again = claimTaskFire(store, RECURRING_DUE);
    expect(again).not.toBeNull();
    again();
  });

  it("dead task (DONE after other instance fired between checks) stands down", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE, status: "DONE" });
    const res = claimTaskFire(store, RECURRING_DUE);
    expect(res).toBeNull();
  });

  it("cancelled task stands down", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE, status: "CANCELLED" });
    expect(claimTaskFire(store, RECURRING_DUE)).toBeNull();
  });

  it("inactive task stands down", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE, active: false });
    expect(claimTaskFire(store, RECURRING_DUE)).toBeNull();
  });

  it("not-yet-due task stands down (prevents early fire drift)", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE, nextFireAt: Date.now() + 3600_000 });
    expect(claimTaskFire(store, RECURRING_DUE)).toBeNull();
  });

  it("one-shot shape (fireAt) works the same", () => {
    const store = makeStore(dir);
    const t = { ...RECURRING_DUE, id: "os-1", fireAt: Date.now() - 500 };
    delete t.nextFireAt;
    delete t.intervalMs;
    seedTask(store, t);
    const win = claimTaskFire(store, t);
    expect(win).not.toBeNull();
    win();
  });

  it("stale orphaned lock is taken over after TTL (crashed winner recovery)", () => {
    const store = makeStore(dir);
    seedTask(store, { ...RECURRING_DUE });
    // Simulate a crashed winner: create lock file with old mtime.
    const lockPath = store.filePath + ".claim-" + RECURRING_DUE.id + ".lock";
    fs.writeFileSync(lockPath, "99999");
    const old = new Date(Date.now() - CLAIM_TTL_MS - 60_000);
    fs.utimesSync(lockPath, old, old);

    const res = claimTaskFire(store, RECURRING_DUE);
    expect(res).not.toBeNull(); // takeover succeeded
    if (res) res();
  });

  it("fence is permissive on store error (single-instance parity)", () => {
    const broken = {
      getTasks: () => {
        throw new Error("boom");
      },
      filePath: path.join(dir, "x.json"),
    };
    const res = claimTaskFire(broken, RECURRING_DUE);
    expect(res).not.toBeNull(); // no-op release — fire proceeds as today
    if (res) res();
  });
});

describe("[C771] claim-fence: FIRING ownership (early-release design)", () => {
  let dir;
  beforeEach(() => {
    dir = tmpDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("FIRING (one-shot winner persisted, lock released) makes losers stand down", () => {
    const store = makeStore(dir);
    const t = { ...RECURRING_DUE, id: "os-firing", fireAt: Date.now() - 500 };
    delete t.nextFireAt;
    delete t.intervalMs;
    t.status = "FIRING";
    seedTask(store, t);
    expect(claimTaskFire(store, t)).toBeNull();
  });
});
