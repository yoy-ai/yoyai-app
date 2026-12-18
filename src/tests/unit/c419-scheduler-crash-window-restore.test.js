// C419 — Scheduler boot crash-window restore regression (locks C409 `cb089428` + C49 zombie sweep + FIRING double-fire guard)
// Why this exists: `_restoreScheduledTasks` decides the AME chain's survival across
// crashes. Before cb089428, an expired-but-PENDING one-shot (fireAt passed <30min ago)
// hit the Missed-reminder branch → marked DONE with ZERO fires — the armed fuse was
// silently eaten at boot and the chain broke with no rescue (observed live 2026-10-28).
// Method: seed a real TaskStore temp dir, construct TaskScheduler with prototype-level
// arm/notify spies — zero real timers, zero user-visible notifications, zero side effects.

const path = require("path");
const fs = require("fs");
const os = require("os");

const REPO = path.resolve(__dirname, "../../.."); // .../source
const SCHEDULER_SRC = path.join(REPO, "src/runtime/scheduler/index.js");
const { TaskScheduler } = require(SCHEDULER_SRC);

// Keep originals so prototype spies never leak past this file's worker.
const ORIG = {
  armOneShot: TaskScheduler.prototype._armOneShot,
  armRecurring: TaskScheduler.prototype._armRecurring,
  notify: TaskScheduler.prototype._notify,
};

// ── Source-level locks (fail if the fix gets refactored away) ──────────────
const src = fs.readFileSync(SCHEDULER_SRC, "utf8");
const restoreFn = src.slice(src.indexOf("_restoreScheduledTasks()"));

describe("C419 — crash-window re-fire fix present in source (C409 cb089428)", () => {
  test("re-fire branch: expired PENDING + active routes through _armOneShot, not Missed reminder", () => {
    expect(restoreFn).toMatch(/task\.status === "PENDING" && task\.active !== false/);
    expect(restoreFn).toMatch(/this\._armOneShot\(\{ \.\.\.task, fireAt: reFireAt \}\)/);
    expect(/crash window/i.test(restoreFn)).toBe(true);
  });

  test("FIRING-at-shutdown one-shots are marked DONE without re-fire (double-fire guard)", () => {
    expect(restoreFn).toMatch(/was FIRING at shutdown — marking DONE \(no re-fire\)/);
  });

  test("zombie sweep (>30min stale PENDING) runs BEFORE the restore forEach", () => {
    expect(restoreFn).toMatch(/now - t\.fireAt > 1800000/);
    expect(restoreFn.indexOf("zombie sweep")).toBeLessThan(restoreFn.indexOf("forEach"));
  });
});

// ── Behaviour locks (real TaskStore temp dir + prototype spies) ────────────
function makeStore(tasks) {
  // os.tmpdir() is 3+ levels deep — the legacy-path migration scan can never find a
  // stray <instanceRoot>/tasks/scheduled.json up-tree, so no cross-contamination.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c419-restore-"));
  fs.mkdirSync(path.join(dir, "system"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "system", "scheduled.json"), // getPath("scheduled", dataDir)
    JSON.stringify({ tasks, monitors: [], queue: [] }),
  );
  return dir;
}

describe("C419 — _restoreScheduledTasks decision table (behaviour)", () => {
  let armed, recurred, notified, dirs;

  beforeEach(() => {
    armed = [];
    recurred = [];
    notified = [];
    dirs = [];
    TaskScheduler.prototype._armOneShot = function (t) {
      armed.push(t);
      return "spy-one-shot";
    };
    TaskScheduler.prototype._armRecurring = function (t) {
      recurred.push(t);
      return "spy-recurring";
    };
    TaskScheduler.prototype._notify = function (m) {
      notified.push(m);
    };
  });

  afterEach(() => {
    dirs.forEach((d) => {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (err) {
        // Bounded: identity only (code), never the message — a leaked handle
        // holding the tmp dir is the signal we were previously discarding.
        console.error(`[c419] teardown rmSync failed: ${err.code || "UNKNOWN"}`);
      }
    });
  });

  afterAll(() => {
    TaskScheduler.prototype._armOneShot = ORIG.armOneShot;
    TaskScheduler.prototype._armRecurring = ORIG.armRecurring;
    TaskScheduler.prototype._notify = ORIG.notify;
  });

  test("expired PENDING one-shot (≤30min stale) is RE-FIRED through the arm pipeline", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "fuse-1",
          type: "one-shot",
          status: "PENDING",
          active: true,
          message: "AME C420 fuse（死環救援）",
          fireAt: now - 5 * 60 * 1000,
          createdAt: now - 35 * 60 * 1000,
          fingerprint: "fp-fuse-1",
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    // Re-armed — not eaten
    expect(armed).toHaveLength(1);
    expect(armed[0].id).toBe("fuse-1");
    // Fire is imminent (~now+2s), NOT the stale past fireAt
    expect(armed[0].fireAt).toBeGreaterThanOrEqual(now + 1000);
    expect(armed[0].fireAt).toBeLessThanOrEqual(Date.now() + 60000);
    // Not the Missed-reminder path
    expect(notified.join(" ")).not.toContain("Missed reminder");
    // Survives on disk, still PENDING (pre-fire), fireAt moved to the re-fire slot
    const onDisk = sched.store.getTasks().find((t) => t.id === "fuse-1");
    expect(onDisk).toBeDefined();
    expect(onDisk.status).toBe("PENDING");
    expect(onDisk.fireAt).toBeGreaterThanOrEqual(now + 1000);
  });

  test("one-shot FIRING at shutdown is marked DONE — never re-fired (double-fire guard)", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "mid-1",
          type: "one-shot",
          status: "FIRING",
          message: "mid-flight execution",
          fireAt: now - 60 * 1000,
          createdAt: now - 10 * 60 * 1000,
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(armed).toHaveLength(0);
    expect(notified).toHaveLength(0);
    const onDisk = sched.store.getTasks().find((t) => t.id === "mid-1");
    expect(onDisk.status).toBe("DONE");
    expect(typeof onDisk.firedAt).toBe("number");
  });

  test("future one-shot is restored through _armOneShot with its original fireAt", () => {
    const now = Date.now();
    const future = now + 12 * 60 * 1000;
    dirs.push(
      makeStore([
        {
          id: "next-1",
          type: "one-shot",
          status: "PENDING",
          active: true,
          message: "AME C421 relay",
          fireAt: future,
          createdAt: now,
          fingerprint: "fp-next-1",
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(armed).toHaveLength(1);
    expect(armed[0].id).toBe("next-1");
    expect(armed[0].fireAt).toBe(future); // unchanged — no crash-window tampering
  });

  test("CANCELLED expired one-shot goes the Missed-reminder path — DONE + notify, no fire", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "cxl-1",
          type: "one-shot",
          status: "CANCELLED",
          message: "retired fuse",
          fireAt: now - 10 * 60 * 1000,
          createdAt: now - 40 * 60 * 1000,
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(armed).toHaveLength(0);
    expect(notified.join(" ")).toContain("Missed reminder");
    expect(sched.store.getTasks().find((t) => t.id === "cxl-1").status).toBe("DONE");
  });

  test("PENDING one-shot stale >30min is archived by the zombie sweep — no fire, no reminder", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "stale-1",
          type: "one-shot",
          status: "PENDING",
          active: true,
          message: "rotten fuse",
          fireAt: now - 45 * 60 * 1000,
          createdAt: now - 60 * 60 * 1000,
          fingerprint: "fp-stale-1",
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(armed).toHaveLength(0);
    expect(notified.join(" ")).not.toContain("Missed reminder");
    expect(sched.store.getTasks().find((t) => t.id === "stale-1")).toBeUndefined();
  });

  test("DONE one-shots are skipped entirely", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "done-1",
          type: "one-shot",
          status: "DONE",
          message: "already ran",
          fireAt: now - 60 * 1000,
          createdAt: now - 10 * 60 * 1000,
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(armed).toHaveLength(0);
    expect(notified).toHaveLength(0);
  });

  test("active recurring task is re-armed through _armRecurring", () => {
    const now = Date.now();
    dirs.push(
      makeStore([
        {
          id: "rec-1",
          type: "recurring",
          status: "PENDING",
          active: true,
          name: "watchdog",
          message: "check the AME chain every 5 minutes",
          fireAt: now,
          nextFireAt: now + 5 * 60 * 1000,
          intervalMs: 5 * 60 * 1000,
          createdAt: now,
        },
      ]),
    );
    const sched = new TaskScheduler({ dataDir: dirs[0] });
    sched._restoreScheduledTasks();

    expect(recurred).toHaveLength(1);
    expect(recurred[0].id).toBe("rec-1");
  });
});
