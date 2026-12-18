/**
 * [T2-AM 2026-11-15] Semantic optimize hook pins.
 *
 * LanceDB version manifests grew unbounded (fleet: 96% of vectors/ is old
 * versions, ~1 manifest/min, no retention anywhere). semantic-optimize.js is
 * the SINGLE OWNER of table.optimize() — these tests pin that discipline:
 *
 * 1. optimizeNow() is the only optimize() call site and passes
 *    { cleanupOlderThan: now-7d, deleteUnverified: false }.
 * 2. Row-count parity is asserted — a change is an ERROR, never silent.
 * 3. One table failing does not block the other; one bounded warn per table.
 * 4. Single-flight: a scheduled tick never stacks on a live run.
 * 5. The schedule re-arms after firing (never dies after one run) and
 *    startOptimizeSchedule/stopOptimizeSchedule are settle-once.
 * 6. YOY_SEMANTIC_OPTIMIZE_DAYS=0 disables cleanly.
 * 7. DCISemantic.dispose() releases the module-level timer (W1110-A19 pattern).
 */
const path = require("path");

const MOD = path.resolve(__dirname, "../../memory-dci-pure/semantic-optimize.js");
const HOST = path.resolve(__dirname, "../../memory-dci-pure/semantic.js");

function freshModule(env = {}) {
  const keys = ["YOY_SEMANTIC_OPTIMIZE_DAYS", "YOY_SEMANTIC_OPTIMIZE_HOURS", "YOY_SEMANTIC_OPTIMIZE_FIRST_MS"];
  const saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  Object.assign(process.env, env);
  delete require.cache[require.resolve(MOD)];
  const mod = require(MOD);
  mod.stopOptimizeSchedule(); // settle any state from a prior load
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  return mod;
}

// Build an owner whose prototype carries the grafted method — exactly how the
// real DCISemantic gets it (attachSemanticOptimize(DCISemantic.prototype)).
function makeOwner(mod, fields) {
  const proto = {};
  mod.attachSemanticOptimize(proto);
  return Object.assign(Object.create(proto), fields);
}

function fakeLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

function fakeTable(opts = {}) {
  const calls = [];
  return {
    calls,
    rows: opts.rows ?? 42,
    failWith: opts.failWith || null,
    async countRows() {
      return this.rows;
    },
    async optimize(arg) {
      calls.push(arg);
      if (this.failWith) throw this.failWith;
    },
  };
}

afterEach(() => {
  const mod = require(MOD);
  mod.stopOptimizeSchedule();
});

describe("T2-AM: semantic-optimize single-owner hook", () => {
  it("grafts optimizeNow onto a bare proto", () => {
    const mod = freshModule();
    const proto = {};
    mod.attachSemanticOptimize(proto);
    expect(typeof proto.optimizeNow).toBe("function");
  });

  it("optimizeNow optimizes BOTH open tables with 7d cutoff, deleteUnverified:false", async () => {
    const mod = freshModule();
    const conv = fakeTable({ rows: 100 });
    const lessons = fakeTable({ rows: 11100 });
    const log = fakeLog();
    const owner = makeOwner(mod, { _log: log, _table: conv, _lessonTable: lessons });
    const before = Date.now();

    const res = await owner.optimizeNow("test");

    expect(res).toHaveLength(2);
    expect(res.map((r) => r.name).sort()).toEqual(["dci_conversations", "dci_lessons"]);
    for (const t of [conv, lessons]) {
      expect(t.calls).toHaveLength(1);
      expect(t.calls[0].deleteUnverified).toBe(false);
      const cutoff = t.calls[0].cleanupOlderThan.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 7 * 86400000 - 2000);
      expect(cutoff).toBeLessThanOrEqual(Date.now() - 7 * 86400000 + 2000);
    }
    expect(mod.optimizeState().runs).toBe(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("row-count parity: a change is an ERROR, never silent", async () => {
    const mod = freshModule();
    let rows = 10;
    const table = {
      async countRows() {
        rows += 1; // simulate a concurrent writer between the two counts
        return rows;
      },
      async optimize() {},
    };
    const log = fakeLog();
    const owner = makeOwner(mod, { _log: log, _table: table, _lessonTable: null });

    const res = await owner.optimizeNow("test");
    expect(res).toHaveLength(1);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(String(log.error.mock.calls[0][0])).toContain("ROW COUNT CHANGED");
  });

  it("one table failing does not block the other; one bounded warn per table", async () => {
    const mod = freshModule();
    const bad = fakeTable({ failWith: new Error("boom") });
    const good = fakeTable();
    const log = fakeLog();
    const owner = makeOwner(mod, { _log: log, _table: bad, _lessonTable: good });

    const res = await owner.optimizeNow("test");
    expect(good.calls).toHaveLength(1); // the healthy table was still optimized
    expect(res).toHaveLength(1); // only the healthy result returns
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(String(log.warn.mock.calls[0][0])).toContain("dci_conversations");
    expect(String(log.warn.mock.calls[0][0])).toContain("boom");
  });

  it("single-flight: a second call returns null while a run is in flight", async () => {
    const mod = freshModule();
    let release;
    const gate = new Promise((r) => (release = r));
    const table = {
      async countRows() {
        return 1;
      },
      async optimize() {
        await gate;
      },
    };
    const owner = makeOwner(mod, { _log: fakeLog(), _table: table, _lessonTable: null });

    const first = owner.optimizeNow("first");
    const second = await owner.optimizeNow("second");
    expect(second).toBeNull(); // did not stack
    release();
    const res = await first;
    expect(res).toHaveLength(1);
  });

  it("schedule fires at the first-run delay AND re-arms (never dies after one run)", async () => {
    vi.useFakeTimers();
    try {
      const mod = freshModule({
        YOY_SEMANTIC_OPTIMIZE_HOURS: "1",
        YOY_SEMANTIC_OPTIMIZE_FIRST_MS: "1000",
      });
      const log = fakeLog();
      const owner = makeOwner(mod, { _log: log, _table: fakeTable(), _lessonTable: null });

      expect(mod.startOptimizeSchedule(log, owner)).toBe(true);
      expect(mod.startOptimizeSchedule(log, owner)).toBe(false); // settle-once
      expect(mod.optimizeState().timerArmed).toBe(true);

      await vi.advanceTimersByTimeAsync(1000);
      expect(mod.optimizeState().runs).toBe(1); // first run fired

      await vi.advanceTimersByTimeAsync(3600000);
      expect(mod.optimizeState().runs).toBe(2); // re-armed — still alive

      expect(mod.stopOptimizeSchedule()).toBe(true);
      expect(mod.stopOptimizeSchedule()).toBe(false); // idempotent teardown
      expect(mod.optimizeState().timerArmed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("YOY_SEMANTIC_OPTIMIZE_DAYS=0 disables the hook cleanly", async () => {
    const mod = freshModule({ YOY_SEMANTIC_OPTIMIZE_DAYS: "0" });
    expect(mod.optimizeState().enabled).toBe(false);
    expect(mod.startOptimizeSchedule(fakeLog(), {})).toBe(false);
    const owner = makeOwner(mod, { _log: fakeLog(), _table: fakeTable(), _lessonTable: null });
    expect(await owner.optimizeNow("test")).toBeNull();
  });

  it("DCISemantic.dispose() releases the module-level optimize timer", () => {
    const mod = freshModule();
    delete require.cache[require.resolve(MOD)]; // host must re-require the SAME live module
    const modLive = require(MOD);
    expect(modLive.startOptimizeSchedule(fakeLog(), {})).toBe(true);
    expect(modLive.optimizeState().timerArmed).toBe(true);

    const { DCISemantic } = require(HOST);
    const s = new DCISemantic(); // constructor is I/O-free
    s.dispose();
    expect(modLive.optimizeState().timerArmed).toBe(false);
  });
});
