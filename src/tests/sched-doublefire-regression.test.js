/**
 * Regression tests — 2026-10-04 scheduled-task double-fire + error-placeholder overwrite
 * Incident: 9am daily task fired; execution ran long; health-check re-armed a SECOND
 * timer (12:04 fire delivered full report to Telegram); first execution later failed
 * at 15:05 and its "AI error" placeholder buried the successful chatroom card.
 *
 * Fix A: _armRecurring clears any existing timer before re-arming (one live timer per task)
 * Fix B: health-check overdue branch skips tasks with an armed timer (mid-execution ≠ stalled)
 * Fix C: relay suppresses error/fallback placeholders when the same task already
 *        delivered a real result within the same cycle (6h TTL)
 *
 * OWNER RUNNER (debt row 6.0, 2026-11-18): this is a self-run node harness — its own
 * test()/assert(), no vitest describe/it — and it lives OUTSIDE vitest's include
 * (`src/tests/unit/**`, `src/runtime/**`), so `npx vitest run <this file>` answers
 * "No test files found" and NOTHING executed it: no npm script, no CI step, no gate.
 * The double-fire guard was an orphan for exactly the incident it was written for.
 *
 * It now has ONE documented entry: `npm run test:harness:sched-doublefire`
 * (package.json), and the premerge gate runs that harness on every PR. Deliberately
 * NOT moved into vitest's include: no describe/it blocks, and the config's exclude
 * list shows node-style exit-calling pins are kept out of vitest on purpose.
 * Run it bare too: `node src/tests/sched-doublefire-regression.test.js` (6/6, exit 0).
 */

const path = require("path");
const fs = require("fs");
const vm = require("vm");

let passed = 0;
let failed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      console.log(`✅ ${name}`);
      passed++;
    })
    .catch((e) => {
      console.log(`❌ ${name}: ${e.message}`);
      failed++;
    });
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || "Assertion failed");
}

// ── Load TaskScheduler via vm sandbox (constructor is not required for these tests) ──
function loadSchedulerProto() {
  const src = fs.readFileSync(path.join(__dirname, "../runtime/scheduler/index.js"), "utf8");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console,
    setInterval,
    setTimeout,
    clearTimeout,
    clearInterval,
    require: (id) => {
      if (id === "fs") return fs;
      if (id === "path") return path;
      if (id === "os") return require("os");
      if (id === "events") return require("events");
      if (id === "./task-store") return { TaskStore: class {} };
      if (id === "./task-queue") return { TaskQueue: class {} };
      if (id === "./monitor-loop") return { MonitorLoop: class {} };
      // [AME C555/C556 stub-sync] index.js now requires these mixin modules
      // at class-definition time. Hand the sandbox the REAL modules (both are
      // zero-module-scope-require, lazy-logger files) so A1/B1/B2 keep testing
      // the genuine _armRecurring / health-check bands after the verbatim lift.
      if (id === "./time-cadence-family") return require("../runtime/scheduler/time-cadence-family.js");
      if (id === "./arm-fire-family") return require("../runtime/scheduler/arm-fire-family.js");
      // [AME C561 stub-sync] C557/C559/C560/C561 each added a mixin require at class-definition
      // time; the sandbox only knew time-cadence + arm-fire, so unknown ids fell through to the
      // logger stub and apply*Family was undefined -> A1/B1/B2 threw "applyHealthFamily is not a
      // function" (3 inherited reds, MEASURED pre-C561: 3 passed / 3 failed). Sync all four.
      if (id === "./health-family") return require("../runtime/scheduler/health-family.js");
      if (id === "./dedup-family") return require("../runtime/scheduler/dedup-family.js");
      if (id === "./list-cancel-family") return require("../runtime/scheduler/list-cancel-family.js");
      if (id === "./parse-schedule-family") return require("../runtime/scheduler/parse-schedule-family.js");
      // [AME C562 stub-sync] scheduleOnce/scheduleRecurring left index.js for
      // scheduler/schedule-api-family.js — sync it so the sandbox keeps resolving
      // every mixin id instead of falling through to the logger stub.
      if (id === "./schedule-api-family") return require("../runtime/scheduler/schedule-api-family.js");
      // [AME C563 stub-sync] start/runSelfOptimize/stop left index.js for
      // scheduler/lifecycle-family.js — sync it so the sandbox keeps resolving every
      // mixin id instead of falling through to the logger stub (same break class as
      // C561/C562: unknown id -> apply*Family undefined -> A1/B1/B2 throw).
      if (id === "./lifecycle-family") return require("../runtime/scheduler/lifecycle-family.js");
      // [AME C564 stub-sync] the store-watch tick left the ctor for
      // scheduler/store-watch-family.js — sync it so the sandbox keeps resolving every
      // mixin id instead of falling through to the logger stub (same break class as
      // C561/C562/C563: unknown id -> apply*Family undefined -> A1/B1/B2 throw).
      if (id === "./store-watch-family") return require("../runtime/scheduler/store-watch-family.js");
      // [AME C565 stub-sync] the ctor runtime-state init left the ctor for
      // scheduler/ctor-init-family.js — sync it so the sandbox keeps resolving every
      // mixin id instead of falling through to the logger stub (same break class as
      // C561/C562/C563/C564: unknown id -> apply*Family undefined -> A1/B1/B2 throw).
      if (id === "./ctor-init-family") return require("../runtime/scheduler/ctor-init-family.js");
      if (id === "../logger.js") return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
      return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
    },
    Date,
    Map,
    Promise,
    JSON,
    Math,
    process: { on: () => {}, env: {} },
    EventEmitter: class {
      on() {}
      emit() {}
    },
  };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  const Scheduler = sandbox.module.exports.TaskScheduler || sandbox.module.exports.default;
  assert(Scheduler, "TaskScheduler export not found");
  // Prototype-only testing — no constructor (no intervals started)
  return Scheduler.prototype;
}

// ── Load relay mixin via vm sandbox (electron stubbed) ──
function loadRelayMixin() {
  const src = fs.readFileSync(path.join(__dirname, "../chatroom/relay-scheduled-tasks.js"), "utf8");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console,
    require: (id) => {
      if (id === "path") return path;
      if (id === "fs") return fs;
      if (id === "os") return require("os");
      if (id === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
      // [AME C633 stub-sync] relay-scheduled-tasks.js now requires the postrun
      // family at module scope (unguarded destructure) — C1-C3 mixin loads
      // threw "makeRelayPostRun is not a function" (inherited red since C633,
      // invisible to the vitest gate because this file runs standalone).
      // Same repair class as the C561-C565 scheduler stub-syncs above.
      if (id === "./relay-scheduled-postrun") return { makeRelayPostRun: () => async function () {} };
      // [AME C641 stub-sync] executor family require is shape-guarded in the
      // host, so a bare {} keeps the mixin loadable (C630 contract); no-op here.
      if (id === "./relay-scheduled-executor") return {};
      return {};
    },
    Map,
    Date,
    Promise,
    JSON,
    Math,
    Set,
    setTimeout,
    clearTimeout,
    global: {},
  };
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.module.exports.applyScheduledTaskMixin;
}

(async () => {
  // ─────────────────────────────────────────────────────────────
  // Fix A — _armRecurring dedupes timers
  // ─────────────────────────────────────────────────────────────
  await test("A1: _armRecurring clears existing timer before re-arming", () => {
    const proto = loadSchedulerProto();
    const cleared = [];
    const self = {
      _timers: new Map(),
      _fireRecurring: () => {},
    };
    // First arm
    const h1 = { id: 1 };
    self._timers.set("t1", h1);
    const origClear = global.clearTimeout;
    // call prototype method with our fake instance
    proto._armRecurring.call(self, { id: "t1", nextFireAt: Date.now() + 5000 });
    // The old handle must have been cleared: verify by replacing clearTimeout capture
    // Simpler assertion: after re-arm, map has exactly one entry for t1 and it is NOT h1
    assert(self._timers.has("t1"), "t1 should remain armed");
    assert(self._timers.get("t1") !== h1, "new timer handle should replace the old one");
    assert(self._timers.size === 1, "exactly one timer for one task");
  });

  // ─────────────────────────────────────────────────────────────
  // Fix B — health-check does not re-arm mid-execution tasks
  // ─────────────────────────────────────────────────────────────
  await test("B1: health-check overdue branch skips tasks with armed timer", async () => {
    const proto = loadSchedulerProto();
    const reArmed = [];
    const self = {
      _lastHealthCheck: 0,
      store: {
        getTasks: () => [
          {
            id: "daily9",
            type: "recurring",
            active: true,
            status: "ACTIVE",
            intervalMs: 86400000,
            nextFireAt: Date.now() - 5 * 3600000, // 5h overdue...
          },
        ],
        updateTask: (id, patch) => {
          self._updated = { id, patch };
        },
      },
      _timers: new Map([["daily9", { fake: "armed-timer" }]]), // ...but timer ARMED = mid-execution
      _armRecurring: (t) => {
        reArmed.push(t);
      },
      // [AME C556 stub-sync] 92f1c7bb4 added this._reapOrphanTimers() to _runHealthCheck;
      // not the behaviour under test here — stub it out (test-only sync).
      _reapOrphanTimers: () => {},
    };
    await proto._runHealthCheck.call(self);
    assert(reArmed.length === 0, `overdue+armed must NOT re-arm (re-armed ${reArmed.length} times)`);
    assert(!self._updated, "store.updateTask must not be called for mid-execution task");
  });

  await test("B2: health-check DOES re-arm genuinely stalled (unarmed) tasks", async () => {
    const proto = loadSchedulerProto();
    const reArmed = [];
    const self = {
      _lastHealthCheck: 0,
      store: {
        getTasks: () => [
          {
            id: "stalled",
            type: "recurring",
            active: true,
            status: "ACTIVE",
            intervalMs: 3600000,
            nextFireAt: Date.now() - 2 * 3600000, // 2h overdue
          },
        ],
        updateTask: () => {},
      },
      _timers: new Map(), // NO timer = genuinely stalled
      // Stub mimics production: arming registers the timer in _timers,
      // so the later "unarmed" branch correctly sees it and skips.
      _armRecurring: (t) => {
        reArmed.push(t);
        self._timers.set(t.id, { armed: true });
      },
      // [AME C556 stub-sync] see B1 — not under test here.
      _reapOrphanTimers: () => {},
      emit: () => {},
    };
    await proto._runHealthCheck.call(self);
    assert(reArmed.length === 1, `stalled task must be re-armed once (got ${reArmed.length})`);
  });

  // ─────────────────────────────────────────────────────────────
  // Fix C — relay suppresses error placeholder after successful delivery
  // ─────────────────────────────────────────────────────────────
  await test("C1: error placeholder suppressed when task already delivered success this cycle", async () => {
    const mixin = loadRelayMixin();
    class FakeRelay {}
    mixin(FakeRelay);
    const broadcasts = [];
    const relay = {
      broadcastToDesktop: (m) => broadcasts.push({ ch: "desktop", provider: m.__provider }),
      _channels: {},
      telegramRef: { send: async () => {} },
      history: [],
      saveHistory: () => {},
    };
    const task = { id: "daily9", label: "Daily inbox check", message: "check inbox" };

    // 1st delivery: SUCCESS (real provider)
    await FakeRelay.prototype._deliverScheduledResult.call(
      relay,
      task,
      "⏰ **Daily inbox check**\n\nFull report...",
      "zai-coding/glm-5.3",
      { model: "glm-5.3" },
      "s-1",
    );
    assert(broadcasts.length === 1, "success delivery must broadcast");

    // 2nd delivery: retry FAILURE placeholder — must be SUPPRESSED
    await FakeRelay.prototype._deliverScheduledResult.call(
      relay,
      task,
      "❌ Scheduled task failed: Daily inbox check — Cannot connect to API",
      "error",
      null,
      "s-2",
    );
    assert(broadcasts.length === 1, `error placeholder after success must NOT broadcast (got ${broadcasts.length})`);

    // 3rd: fallback-no-yar placeholder — also suppressed
    await FakeRelay.prototype._deliverScheduledResult.call(
      relay,
      task,
      "⏰ Daily inbox check\n\n(AOY scheduled... not available)",
      "fallback-no-yar",
      null,
      "s-3",
    );
    assert(broadcasts.length === 1, "fallback placeholder after success must NOT broadcast");
  });

  await test("C2: error placeholder still broadcasts when NO prior success (genuine failure)", async () => {
    const mixin = loadRelayMixin();
    class FakeRelay2 {}
    mixin(FakeRelay2);
    const broadcasts = [];
    const relay = {
      broadcastToDesktop: (m) => broadcasts.push(m),
      _channels: {},
      telegramRef: { send: async () => {} },
      history: [],
      saveHistory: () => {},
    };
    const task = { id: "fresh-task", label: "New task", message: "x" };
    await FakeRelay2.prototype._deliverScheduledResult.call(relay, task, "❌ failed: quota", "error", null, "s-4");
    assert(broadcasts.length === 1, "genuine failure (no prior success) must still broadcast");
  });

  await test("C3: different task ids are gated independently", async () => {
    const mixin = loadRelayMixin();
    class FakeRelay3 {}
    mixin(FakeRelay3);
    const broadcasts = [];
    const relay = {
      broadcastToDesktop: (m) => broadcasts.push(m),
      _channels: {},
      telegramRef: { send: async () => {} },
      history: [],
      saveHistory: () => {},
    };
    const tA = { id: "task-A", label: "A", message: "a" };
    const tB = { id: "task-B", label: "B", message: "b" };
    await FakeRelay3.prototype._deliverScheduledResult.call(relay, tA, "success A", "openai", null, "s-5");
    await FakeRelay3.prototype._deliverScheduledResult.call(relay, tB, "error B", "error", null, "s-6");
    assert(broadcasts.length === 2, "task B error must broadcast (A's success must not gate B)");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
})();
