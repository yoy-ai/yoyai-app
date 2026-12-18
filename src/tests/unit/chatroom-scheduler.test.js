/**
 * Phase 3: Chatroom Relay + Scheduler Unit Tests
 *
 * Tests the core logic of:
 *   1. SmartRouter — Model routing, failover, recovery, dedup
 *   2. TaskStore — Persistence, CRUD, limits, migration, expiry
 *   3. TaskQueue — Multi-step tasks, advance, pause, fail, cleanup
 *   4. MonitorLoop — Background monitoring, query extraction
 *   5. TaskScheduler — One-shot, recurring, parsing, dedup, health
 *   6. Relay Utility Functions — Asset detection, follow-up intent, formatting
 *
 * All tests use isolated temp directories — zero contamination of production data.
 * Uses vitest globals (globals: true in vitest.config.js) — no imports needed.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { SmartRouter } = require("../../chatroom/smart-router");
const { TaskStore } = require("../../runtime/scheduler/task-store");
const { TaskQueue } = require("../../runtime/scheduler/task-queue");
const { MonitorLoop } = require("../../runtime/scheduler/monitor-loop");
const { TaskScheduler } = require("../../runtime/scheduler");

// ── Test Harness ──────────────────────────────────────────────

function createIsolatedEnv() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p3-"));
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    tmp,
    dataDir,
    cleanup: () => {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch (err) {
        // Bounded diagnostic: EBUSY/EPERM on macOS leaves a temp tree behind and
        // used to vanish here. One line, error code only — no stack, no rethrow.
        console.error(`[chatroom-scheduler.test] tmp cleanup failed: ${err && err.code ? err.code : "unknown"}`);
      }
    },
  };
}

// ── SmartRouter Tests ─────────────────────────────────────────

describe("SmartRouter", () => {
  let router;

  beforeEach(() => {
    router = new SmartRouter();
  });

  afterEach(() => {
    router.stopRecoveryTimer();
  });

  describe("resolve — basic routing", () => {
    it("returns no-keys when apiKeys is empty", () => {
      const result = router.resolve([], {});
      expect(result.reason).toBe("no-keys");
      expect(result.activeRouteKey).toBe("none");
    });

    it("returns no-keys when apiKeys is null", () => {
      const result = router.resolve(null, {});
      expect(result.reason).toBe("no-keys");
    });

    it("falls back to as-is order when no priority list", () => {
      const keys = [
        { provider: "openai", key: "sk-1" },
        { provider: "anthropic", key: "sk-ant-1" },
      ];
      const result = router.resolve(keys, {});
      expect(result.reason).toBe("no-priority-list");
      expect(result.orderedKeys[0]).toBe(keys[0]);
    });

    it("routes to task1 preference when set", () => {
      const keys = [
        { provider: "openai", key: "sk-1" },
        { provider: "anthropic", key: "sk-ant-1", model: "claude-3" },
      ];
      const result = router.resolve(keys, { task1: "anthropic:1" });
      expect(result.reason).toBe("task1-preference");
      expect(result.orderedKeys[0].provider).toBe("anthropic");
    });

    it("routes to local when task1=local", () => {
      const keys = [{ provider: "openai", key: "sk-1" }];
      const result = router.resolve(keys, { task1: "local" });
      expect(result.reason).toBe("user-prefers-local");
      expect(result.activeRouteKey).toBe("local");
    });

    it("ignores task1=auto", () => {
      const keys = [{ provider: "openai", key: "sk-1" }];
      const result = router.resolve(keys, { task1: "auto" });
      expect(result.reason).toBe("no-priority-list");
    });

    it("skips keys without .key property", () => {
      const keys = [
        { provider: "openai" }, // no key
        { provider: "anthropic", key: "sk-ant-1" },
      ];
      const result = router.resolve(keys, { priorityList: ["openai:0", "anthropic:1"] });
      expect(result.orderedKeys[0].provider).toBe("anthropic");
    });
  });

  describe("resolve — priority list", () => {
    const keys = [
      { provider: "openai", key: "sk-1" },
      { provider: "anthropic", key: "sk-ant-1" },
      { provider: "google", key: "aiza-1" },
    ];

    it("orders keys by priority list", () => {
      const result = router.resolve(keys, { priorityList: ["google:2", "anthropic:1", "openai:0"] });
      expect(result.orderedKeys[0].provider).toBe("google");
      expect(result.orderedKeys[1].provider).toBe("anthropic");
      expect(result.orderedKeys[2].provider).toBe("openai");
      expect(result.reason).toBe("priority");
    });

    it("appends unlisted keys as emergency fallback", () => {
      const result = router.resolve(keys, { priorityList: ["google:2"] });
      const providers = result.orderedKeys.map((k) => k.provider);
      expect(providers[0]).toBe("google");
      expect(providers).toContain("openai");
      expect(providers).toContain("anthropic");
    });

    it("skips missing key indices in priority list", () => {
      const result = router.resolve(keys, { priorityList: ["openai:99", "anthropic:1"] });
      expect(result.orderedKeys[0].provider).toBe("anthropic");
    });
  });

  describe("failover + degradation", () => {
    const keys = [
      { provider: "openai", key: "sk-1" },
      { provider: "anthropic", key: "sk-ant-1" },
      { provider: "google", key: "aiza-1" },
    ];

    it("degrades route after recordFailure", () => {
      router.recordFailure(router._routeKey(keys[0], 0));
      const result = router.resolve(keys, { priorityList: ["openai:0", "anthropic:1"] });
      expect(result.orderedKeys[0].provider).toBe("anthropic");
    });

    it("exponential backoff on repeated failures", () => {
      const rk = router._routeKey(keys[0], 0);
      router.recordFailure(rk);
      router.recordFailure(rk);
      router.recordFailure(rk);
      const info = router._benched.get(rk);
      expect(info.failCount).toBe(3);
      // 3 failures: 1*60*1000*2^2 = 240000ms (4 min) backoff
      expect(info.benchUntil).toBeGreaterThan(Date.now() + 180000); // >3 min
    });

    it("caps backoff at 30 minutes", () => {
      const rkc = router._routeKey(keys[0], 0);
      for (let i = 0; i < 20; i++) router.recordFailure(rkc);
      const info = router._benched.get(rkc);
      const backoff = info.benchUntil - Date.now();
      expect(backoff).toBeLessThanOrEqual(30 * 60 * 1000 + 1000);
    });

    it("clears degradation on recordSuccess", () => {
      const rks = router._routeKey(keys[0], 0);
      router.recordFailure(rks);
      expect(router._benched.has(rks)).toBe(true);
      router.recordSuccess(rks);
      expect(router._benched.has(rks)).toBe(false);
    });

    it("recordSuccess on non-degraded route is a no-op", () => {
      router.recordSuccess("openai:0");
      expect(router._benched.size).toBe(0);
    });

    it("falls back to emergency when all routes degraded", () => {
      router.recordFailure(router._routeKey(keys[0], 0));
      router.recordFailure(router._routeKey(keys[1], 1));
      router.recordFailure(router._routeKey(keys[2], 2));
      const result = router.resolve(keys, { priorityList: ["openai:0", "anthropic:1", "google:2"] });
      expect(result.activeRouteKey).toBe("spare-key");
      expect(result.reason).toBe("bench-exhausted");
    });

    it("uses degraded route when autoFailover=false", () => {
      router.recordFailure(router._routeKey(keys[0], 0));
      const result = router.resolve(keys, {
        priorityList: ["openai:0", "anthropic:1"],
        autoFailover: false,
      });
      expect(result.orderedKeys[0].provider).toBe("openai");
    });

    it("ignores empty routeKey in recordFailure", () => {
      router.recordFailure("");
      router.recordFailure(null);
      expect(router._benched.size).toBe(0);
    });

    it("clears all degraded routes when _benched is cleared", () => {
      router.recordFailure("openai:0");
      router.recordFailure("anthropic:1");
      expect(router._benched.size).toBe(2);
      router._benched.clear();
      expect(router._benched.size).toBe(0);
    });
  });

  describe("recovery timer", () => {
    it("starts and fires for expired degraded routes", () => {
      let recoveredKeys = null;
      router.startRecoveryTimer((keys) => {
        recoveredKeys = keys;
      }, 100);
      router._benched.set("openai:0", { failCount: 1, benchUntil: Date.now() - 1000 });
      return new Promise((resolve) => {
        setTimeout(() => {
          expect(recoveredKeys).toEqual(["openai:0"]);
          router.stopRecoveryTimer();
          resolve();
        }, 200);
      });
    });

    it("stopRecoveryTimer is safe when no timer active", () => {
      router.stopRecoveryTimer();
    });
  });

  describe("_routeKey helper", () => {
    it("generates a position-independent route key", () => {
      // [2026-09-14] The index is NO LONGER part of the id. SmartRouter reorders
      // apiKeys every turn, so an index-based id made the same physical key alternate
      // between `openai:0` and `openai:1` — DEAD/cooldown state never stuck and an
      // exhausted key was re-picked on every turn ("agent stops mid-task").
      const k = router._routeKey({ provider: "openai", key: "sk-1" }, 3);
      expect(k).toMatch(/^openai:[0-9a-f]{8}$/);
      // same key, different array slot -> identical id (the actual regression guard)
      expect(router._routeKey({ provider: "openai", key: "sk-1" }, 0)).toBe(k);
      // different key at the same slot -> different id
      expect(router._routeKey({ provider: "openai", key: "sk-2" }, 3)).not.toBe(k);
    });

    it("handles null keyEntry", () => {
      expect(router._routeKey(null, 5)).toBe("unknown:5");
    });
  });
});

// ── TaskStore Tests ───────────────────────────────────────────

describe("TaskStore", () => {
  let env;

  beforeEach(() => {
    env = createIsolatedEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("creates store and initializes empty data", () => {
    const store = new TaskStore(env.dataDir);
    expect(store.getTasks()).toEqual([]);
  });

  it("adds and retrieves a task", () => {
    const store = new TaskStore(env.dataDir);
    const task = {
      id: "test-1",
      type: "one-shot",
      message: "Test reminder",
      fingerprint: "one-shot:test reminder",
      status: "PENDING",
      fireAt: Date.now() + 60000,
      createdAt: Date.now(),
    };
    const result = store.addTask(task);
    expect(result).toBeTruthy();
    expect(store.getTasks()).toHaveLength(1);
    expect(store.getTasks()[0].id).toBe("test-1");
  });

  it("rejects task without fingerprint", () => {
    const store = new TaskStore(env.dataDir);
    const result = store.addTask({ id: "test-2", type: "one-shot", message: "No fp", status: "PENDING" });
    expect(result).toBeNull();
    expect(store.getTasks()).toHaveLength(0);
  });

  it("rejects task with NONE fingerprint", () => {
    const store = new TaskStore(env.dataDir);
    const result = store.addTask({ id: "test-3", fingerprint: "NONE", message: "NONE fp", status: "PENDING" });
    expect(result).toBeNull();
  });

  it("enforces max task limit (20)", () => {
    const store = new TaskStore(env.dataDir);
    for (let i = 0; i < 20; i++) {
      store.addTask({
        id: `task-${i}`,
        type: "one-shot",
        message: `Task ${i}`,
        fingerprint: `one-shot:task ${i}`,
        status: "PENDING",
        fireAt: Date.now() + 60000 + i,
        createdAt: Date.now(),
      });
    }
    const result = store.addTask({
      id: "task-21",
      type: "one-shot",
      message: "Overflow",
      fingerprint: "one-shot:overflow",
      status: "PENDING",
    });
    expect(result).toBeNull();
  });

  it("removes a task by id", () => {
    const store = new TaskStore(env.dataDir);
    store.addTask({
      id: "del-1",
      type: "one-shot",
      message: "Delete me",
      fingerprint: "one-shot:delete me",
      status: "PENDING",
    });
    expect(store.getTasks()).toHaveLength(1);
    store.removeTask("del-1");
    expect(store.getTasks()).toHaveLength(0);
  });

  it("updates a task by id", () => {
    const store = new TaskStore(env.dataDir);
    store.addTask({
      id: "upd-1",
      type: "one-shot",
      message: "Update me",
      fingerprint: "one-shot:update me",
      status: "PENDING",
    });
    store.updateTask("upd-1", { status: "DONE", firedAt: 12345 });
    const task = store.getTasks().find((t) => t.id === "upd-1");
    expect(task.status).toBe("DONE");
    expect(task.firedAt).toBe(12345);
  });

  it("persists data to disk and survives restart", () => {
    const store = new TaskStore(env.dataDir);
    store.addTask({
      id: "persist-1",
      type: "one-shot",
      message: "Persist me",
      fingerprint: "one-shot:persist me",
      status: "PENDING",
    });
    const store2 = new TaskStore(env.dataDir);
    expect(store2.getTasks()).toHaveLength(1);
    expect(store2.getTasks()[0].id).toBe("persist-1");
  });

  it("load returns empty structure when file doesn't exist", () => {
    const store = new TaskStore(path.join(env.dataDir, "nonexistent"));
    const data = store.load();
    expect(data).toEqual({ tasks: [], monitors: [], queue: [] });
  });

  it("addMonitor / removeMonitor / getMonitors", () => {
    const store = new TaskStore(env.dataDir);
    store.addMonitor({ id: "mon-1", name: "Test monitor", active: true });
    expect(store.getMonitors()).toHaveLength(1);
    store.removeMonitor("mon-1");
    expect(store.getMonitors()).toHaveLength(0);
  });

  it("addToQueue / removeFromQueue / getQueue", () => {
    const store = new TaskStore(env.dataDir);
    store.addToQueue({ id: "q-1", name: "Queue item", status: "PENDING" });
    expect(store.getQueue()).toHaveLength(1);
    store.removeFromQueue("q-1");
    expect(store.getQueue()).toHaveLength(0);
  });

  it("_generateFingerprint produces consistent hashes", () => {
    const store = new TaskStore(env.dataDir);
    const fp1 = store._generateFingerprint("check weather daily at 9am", "recurring");
    const fp2 = store._generateFingerprint("check weather daily at 9am", "recurring");
    expect(fp1).toBe(fp2);
  });

  it("cleanupStale removes stale tasks older than 30 days with no fires", () => {
    const store = new TaskStore(env.dataDir);
    const oldTimestamp = Date.now() - 31 * 24 * 60 * 60 * 1000;
    store.addTask({
      id: "old-1",
      type: "one-shot",
      message: "Old done",
      fingerprint: "one-shot:old done",
      status: "PENDING",
      fireCount: 0,
      createdAt: oldTimestamp,
    });
    store.addTask({
      id: "fresh-1",
      type: "one-shot",
      message: "Fresh",
      fingerprint: "one-shot:fresh",
      status: "PENDING",
      createdAt: Date.now(),
    });
    store.cleanupStale();
    expect(store.getTasks().find((t) => t.id === "old-1")).toBeUndefined();
    expect(store.getTasks().find((t) => t.id === "fresh-1")).toBeTruthy();
  });
});

// ── TaskQueue Tests ───────────────────────────────────────────

describe("TaskQueue", () => {
  let env;

  beforeEach(() => {
    env = createIsolatedEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("creates a multi-step task", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({
      name: "Research Report",
      steps: [
        { stepNum: 1, description: "Search", status: "PENDING" },
        { stepNum: 2, description: "Write", status: "PENDING" },
      ],
    });
    expect(task.name).toBe("Research Report");
    expect(task.steps).toHaveLength(2);
    expect(task.status).toBe("PENDING");
    expect(task.currentStep).toBe(0);
  });

  it("advances to next step", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({
      name: "Two-step",
      steps: [
        { stepNum: 1, description: "Step 1", status: "PENDING" },
        { stepNum: 2, description: "Step 2", status: "PENDING" },
      ],
    });
    const updated = queue.advanceStep(task.id, "Step 1 result");
    expect(updated.currentStep).toBe(1);
    expect(updated.status).toBe("RUNNING");
    expect(updated.steps[0].status).toBe("done");
    expect(updated.steps[0].result).toBe("Step 1 result");
  });

  it("completes task when last step advances", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({
      name: "Single step",
      steps: [{ stepNum: 1, description: "Only step", status: "PENDING" }],
    });
    const updated = queue.advanceStep(task.id, "Done");
    expect(updated.status).toBe("DONE");
    expect(updated.completedAt).toBeTruthy();
  });

  it("pauses a running task", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({
      name: "Pausable",
      steps: [
        { stepNum: 1, description: "S1", status: "PENDING" },
        { stepNum: 2, description: "S2", status: "PENDING" },
      ],
    });
    queue.advanceStep(task.id, "S1 done");
    const paused = queue.pause(task.id, "User requested");
    expect(paused.status).toBe("PAUSED");
    expect(paused.pauseReason).toBe("User requested");
  });

  it("marks task as failed", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({ name: "Fail me", steps: [] });
    const failed = queue.fail(task.id, "Something broke");
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toBe("Something broke");
  });

  it("lists tasks with status filter", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    queue.create({ name: "T1", steps: [{ stepNum: 1, description: "S1", status: "PENDING" }] });
    queue.create({ name: "T2", steps: [] });
    expect(queue.list()).toHaveLength(2);
    expect(queue.list("PENDING")).toHaveLength(2);
  });

  it("get returns task by id", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({ name: "Find me", steps: [] });
    expect(queue.get(task.id).name).toBe("Find me");
  });

  it("get returns undefined for unknown id", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    expect(queue.get("nonexistent")).toBeUndefined();
  });

  it("cleanup removes old DONE/FAILED tasks", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({ name: "Old", steps: [] });
    const stored = store.getQueue();
    const idx = stored.findIndex((t) => t.id === task.id);
    stored[idx].status = "DONE";
    stored[idx].updatedAt = Date.now() - 10 * 24 * 60 * 60 * 1000;
    store.removeFromQueue(task.id);
    store.addToQueue(stored[idx]);
    queue.cleanup(7);
    expect(queue.list()).toHaveLength(0);
  });

  it("formatStatus returns readable string", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({
      name: "My Task",
      steps: [
        { stepNum: 1, description: "S1", status: "PENDING" },
        { stepNum: 2, description: "S2", status: "PENDING" },
      ],
    });
    const formatted = queue.formatStatus(task);
    expect(formatted).toContain("My Task");
    expect(formatted).toContain("step 1/2");
  });

  it("uses description as name fallback", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    const task = queue.create({ description: "A long description for testing fallback", steps: [] });
    expect(task.name).toBe("A long description for testing fallback");
  });

  it("uses Unnamed task when no name or description", () => {
    const store = new TaskStore(env.dataDir);
    const queue = new TaskQueue(store);
    expect(queue.create({ steps: [] }).name).toBe("Unnamed task");
  });
});

// ── MonitorLoop Tests ─────────────────────────────────────────

describe("MonitorLoop", () => {
  let env;

  beforeEach(() => {
    env = createIsolatedEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  it("adds a monitor with defaults", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const mon = loop.add({ name: "Test", query: "BTC price" });
    expect(mon.name).toBe("Test");
    expect(mon.intervalMin).toBe(60);
    expect(mon.active).toBe(true);
    expect(mon.id).toBeTruthy();
  });

  it("enforces minimum 5-minute interval", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    expect(loop.add({ name: "Fast", query: "test", intervalMin: 1 }).intervalMin).toBe(5);
  });

  it("persists monitor to store", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    loop.add({ name: "Persist", query: "test" });
    expect(store.getMonitors()).toHaveLength(1);
  });

  it("removes a monitor", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const mon = loop.add({ name: "Remove", query: "test" });
    loop.remove(mon.id);
    expect(store.getMonitors()).toHaveLength(0);
  });

  it("lists all monitors", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    loop.add({ name: "M1", query: "q1" });
    loop.add({ name: "M2", query: "q2" });
    expect(loop.list()).toHaveLength(2);
  });

  it("uses query as name fallback", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const mon = loop.add({ query: "AUD/USD exchange rate current price today" });
    expect(mon.name).toBeTruthy();
    expect(mon.name.length).toBeGreaterThan(0);
  });

  it("skips check when toolExecutor not ready", async () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const mon = loop.add({ name: "NoExec", query: "test" });
    await loop._check(mon.id); // should not throw
  });

  it("extracts clean search query from monitor description", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const q = loop._extractCleanSearchQuery("monitor AUD/USD every hour, alert me if above 0.65");
    expect(q).toBeTruthy();
    expect(q.toLowerCase()).not.toContain("monitor");
    expect(q.toLowerCase()).not.toContain("every hour");
    expect(q.toLowerCase()).not.toContain("alert me");
  });

  it("clean query appends current for freshness when no freshness keyword", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const q = loop._extractCleanSearchQuery("BTC value");
    expect(q.toLowerCase()).toContain("current");
  });

  it("clean query handles short input", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    const q = loop._extractCleanSearchQuery("ok");
    expect(q.length).toBeGreaterThan(0);
  });

  it("start restores persisted monitors", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    store.addMonitor({ id: "restore-1", name: "Restore test", query: "test", active: true, intervalMin: 60 });
    loop.start();
    expect(loop._timers.has("restore-1")).toBe(true);
    loop.stop();
  });

  it("stop clears all timers", () => {
    const store = new TaskStore(env.dataDir);
    const loop = new MonitorLoop(store, null);
    loop.start();
    loop.add({ name: "Timer test", query: "test", intervalMin: 5 });
    loop.stop();
    expect(loop._timers.size).toBe(0);
  });
});
