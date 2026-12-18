// K — a fire notice must never advertise a "Next fire" that has already passed.
//
// Real regression (seen live 2026-10-27 07:16 and 07:20):
//   Fired at: 10/27/2026, 7:20:26 AM
//   Next fire: 10/27/2026, 7:20:26 AM     <-- identical to the fire time
//
// Cause: _fireRecurring() called _tryExecute(task) BEFORE recomputing
// nextFireAt, so the notice was built from the task whose nextFireAt was the
// instant that had just fired.
//
// Fail-first: test 1 + 2 fail on the pre-fix file, pass after.
const path = require("path");
const fs = require("fs");
const os = require("os");

const REPO = path.resolve(__dirname, "../../..");
const { TaskScheduler } = require(path.join(REPO, "src/runtime/scheduler/index.js"));

function mkScheduler(capture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-k-notice-"));
  const s = new TaskScheduler({
    dataDir: dir,
    notifyFn: () => {},
    executionFn: async (t) => {
      capture.prompt = t.prompt;
      return { success: true };
    },
  });
  return { s, dir };
}

function seedRecurring(s, overrides = {}) {
  const now = Date.now();
  const task = {
    id: "k-task-" + Math.random().toString(36).slice(2, 8),
    message: "every 30 minutes Autonomous work loop",
    type: "recurring",
    status: "PENDING",
    active: true,
    fingerprint: "k-fp-" + Math.random().toString(36).slice(2, 8),
    intervalMs: 30 * 60 * 1000,
    // the instant that just fired — in the past, exactly like the real store
    nextFireAt: now - 1500,
    fireCount: 0,
    ...overrides,
  };
  s.store.addTask(task);
  return task;
}

function noticeLines(prompt) {
  const fired = /Fired at: (.+)/.exec(prompt || "");
  const next = /Next fire: (.+)/.exec(prompt || "");
  return { fired: fired && fired[1].trim(), next: next && next[1].trim() };
}

async function fireAndCapture(taskOverrides) {
  const capture = {};
  const { s } = mkScheduler(capture);
  const task = seedRecurring(s, taskOverrides);
  const before = Date.now();
  s._fireRecurring(task);
  // _tryExecute is async — let the microtask run
  for (let i = 0; i < 50 && !capture.prompt; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  const stored = s.store.getTasks().find((t) => t.id === task.id);
  if (typeof s.stop === "function") s.stop();
  try {
    s._timers.forEach((h) => clearTimeout(h));
    s._timers.clear();
  } catch (_) {
    /* noop */
  }
  return { prompt: capture.prompt, before, stored };
}

describe("K — fire notice 'Next fire' sanity", () => {
  test("recurring fire: notice says Fired at != Next fire, and Next fire is the real re-arm target", async () => {
    const { prompt, before, stored } = await fireAndCapture();
    expect(typeof prompt).toBe("string");
    const { fired, next } = noticeLines(prompt);
    expect(fired).toBeTruthy();
    expect(next).toBeTruthy(); // a recurring task must still advertise a next fire

    // the visible bug: both lines showed the same timestamp
    expect(next).not.toBe(fired);

    // the notice must agree with what the scheduler actually armed
    expect(stored.nextFireAt).toBeGreaterThan(before);
    expect(next).toBe(new Date(stored.nextFireAt).toLocaleString());

    // and it must be ~30 min out, not "now"
    const delta = stored.nextFireAt - before;
    expect(delta).toBeGreaterThan(29 * 60 * 1000);
    expect(delta).toBeLessThanOrEqual(31 * 60 * 1000);
  });

  test("daily timeOfDay task: notice's Next fire is tomorrow-ish, never the fire time", async () => {
    const { prompt, before, stored } = await fireAndCapture({
      intervalMs: 24 * 60 * 60 * 1000,
      timeOfDay: "09:00",
      nextFireAt: Date.now() - 2000,
    });
    const { fired, next } = noticeLines(prompt);
    expect(next).toBeTruthy();
    expect(next).not.toBe(fired);
    expect(stored.nextFireAt).toBeGreaterThan(before + 60 * 1000);
    expect(next).toBe(new Date(stored.nextFireAt).toLocaleString());
  });

  test("_noticeNextFire: future value is passed through untouched", () => {
    const { s } = mkScheduler({});
    const future = Date.now() + 10 * 60 * 1000;
    expect(s._noticeNextFire({ nextFireAt: future, intervalMs: 60000 })).toBe(new Date(future).toLocaleString());
    if (typeof s.stop === "function") s.stop();
  });

  test("_noticeNextFire: stale value is recomputed forward from the cadence", () => {
    const { s } = mkScheduler({});
    const now = Date.now();
    const intervalMs = 30 * 60 * 1000;
    const out = s._noticeNextFire({ nextFireAt: now - 5000, intervalMs }, now);
    expect(typeof out).toBe("string");
    // Compare against the scheduler's own re-arm target rendered the same way.
    // NEVER round-trip the display string through new Date(): toLocaleString()
    // is en-AU "DD/MM/YYYY, h:mm:ss pm" and V8 falls back to MM/DD whenever both
    // readings are legal (true for ~28 of every 31 days), shifting ~6 months.
    // (That is a display string only — production never parses it back.)
    const expectedAt = s._nextFireTime(intervalMs, undefined, undefined);
    expect(Number.isFinite(expectedAt)).toBe(true);
    expect(expectedAt).toBeGreaterThan(now);
    expect(out).toBe(new Date(expectedAt).toLocaleString());
    if (typeof s.stop === "function") s.stop();
  });

  test("_noticeNextFire: no cadence to recompute from -> omit the line, never lie", () => {
    const { s } = mkScheduler({});
    const now = Date.now();
    expect(s._noticeNextFire({ nextFireAt: now - 5000, intervalMs: 0 }, now)).toBeNull();
    expect(s._noticeNextFire({ nextFireAt: now - 5000 }, now)).toBeNull();
    expect(s._noticeNextFire({}, now)).toBeNull();
    if (typeof s.stop === "function") s.stop();
  });
});
