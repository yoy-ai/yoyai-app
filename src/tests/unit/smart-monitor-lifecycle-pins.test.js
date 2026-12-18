/**
 * Smart Monitor lifecycle pins (Eric Chan, 2026-11-09)
 *
 * The 2026-11-09 overlap-guard work closed four gaps in the proactive-AI
 * monitor runtime, none of which any existing audit watched:
 *
 *   1. OVERLAP — setInterval does not await its async callback. A monitor
 *      check is a full LLM round-trip (minutes), so a slow check used to
 *      overlap the next tick of the SAME monitor: doubled API spend plus a
 *      _lastResults write race between two in-flight generations.
 *   2. CACHE LEAK — _lastResults entries were never deleted when a monitor
 *      was removed / expired / config-reloaded away; the Map grew for the
 *      process lifetime (in-memory only, so a restart hid the leak).
 *   3. ZOMBIE FIRST-CHECK — updateMonitorConfig() cleared the interval
 *      timer of removed monitors but NOT their pending 5-minute first-check
 *      timeout: a deleted monitor still fired one full LLM check after
 *      deletion.
 *   4. ZOMBIE WRITE — a check already in flight when its monitor was
 *      removed resurrected the dead monitor's _lastResults entry.
 *
 * These pins drive the REAL timer path with vi fake timers (advanceTimers-
 * ByTimeAsync fires the actual setInterval/setTimeout callbacks the module
 * arms) — no minute-long real waits, no reaching into private functions.
 * Prompt strings are the public observable for _lastResults state: the
 * previous result is inlined into every check's prompt.
 *
 * NOTE (module identity): deliberately CommonJS — same instance the
 * production require() sees, same discipline as the failover pins.
 */
const {
  initSmartMonitor,
  stopSmartMonitor,
  updateMonitorConfig,
  addMonitor,
  removeMonitor,
  cleanupExpired,
  getSmartMonitorStatus,
} = require("../../runtime/routine-agent/smart-monitor.js");
// describe/it/expect/vi/afterEach are vitest globals (globals: true) — no
// import; requiring vitest from CJS throws by design.

const FIVE_MIN = 5 * 60 * 1000;
const ONE_MIN = 60 * 1000;

function freshConfig(monitors) {
  return { timezone: "Australia/Sydney", proactive: { monitors: monitors || [] } };
}

function makeExec(opts = {}) {
  const state = { calls: 0, prompts: [] };
  const gate = opts.gate || Promise.resolve();
  const exec = async (arg) => {
    state.calls++;
    state.prompts.push(arg.prompt || arg.task || "");
    await gate;
    return { content: opts.content ?? "quiet — no significant change" };
  };
  return { exec, state };
}

afterEach(() => {
  stopSmartMonitor();
  vi.useRealTimers();
});

describe("Smart Monitor lifecycle pins (2026-11-09 overlap-guard work)", () => {
  it("overlap guard: an interval tick while the same monitor's check is in flight is skipped, not piled on", async () => {
    vi.useFakeTimers();
    let release;
    const gate = new Promise((r) => (release = r));
    const { exec, state } = makeExec({ gate });

    initSmartMonitor({ config: freshConfig(), toolExecutor: exec, saveFn: () => {} });
    addMonitor({ type: "custom", label: "overlap", intervalMinutes: 1 });

    // First check fires at the 5-minute mark and hangs on the gate.
    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    expect(state.calls).toBe(1);

    // Interval tick at 6 minutes: check #1 still in flight → must be SKIPPED.
    await vi.advanceTimersByTimeAsync(ONE_MIN);
    expect(state.calls).toBe(1); // the overlap guard — pre-fix this was 2

    // Release the in-flight check; guard must free in finally.
    release();
    await vi.advanceTimersByTimeAsync(0);

    // Next tick runs normally again — guard is not stuck.
    await vi.advanceTimersByTimeAsync(ONE_MIN);
    expect(state.calls).toBe(2);
  });

  it("cache leak: removeMonitor after a completed check drops the cached result (fresh re-add sees 'No previous check')", async () => {
    vi.useFakeTimers();
    const { exec, state } = makeExec({ content: "LEAK-SIGNAL-xyz" });

    initSmartMonitor({ config: freshConfig(), toolExecutor: exec, saveFn: () => {} });
    const m = addMonitor({ type: "custom", label: "leak", intervalMinutes: 60 });

    await vi.advanceTimersByTimeAsync(FIVE_MIN); // first check completes & caches
    expect(state.calls).toBe(1);

    removeMonitor(m.id);

    // Same id re-added via config (the production reload path).
    initSmartMonitor({
      config: freshConfig([{ id: m.id, type: "custom", label: "leak-2", intervalMinutes: 60, active: true }]),
      toolExecutor: exec,
      saveFn: () => {},
    });
    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    expect(state.calls).toBe(2);
    expect(state.prompts[1]).toContain("No previous check");
    expect(state.prompts[1]).not.toContain("LEAK-SIGNAL-xyz"); // pre-fix: stale entry survived removal
  });

  it("zombie first-check: config reload that removes a monitor cancels its pending 5-minute first check", async () => {
    vi.useFakeTimers();
    const { exec, state } = makeExec();

    initSmartMonitor({ config: freshConfig(), toolExecutor: exec, saveFn: () => {} });
    addMonitor({ type: "custom", label: "zombie", intervalMinutes: 1 });

    updateMonitorConfig(freshConfig()); // monitor removed from config

    await vi.advanceTimersByTimeAsync(FIVE_MIN + ONE_MIN);
    expect(state.calls).toBe(0); // pre-fix: the orphan first-check fired one full LLM check
    expect(getSmartMonitorStatus().total).toBe(0);
  });

  it("zombie write: a check completing after its monitor was removed does not resurrect the cache entry", async () => {
    vi.useFakeTimers();
    let release;
    const gate = new Promise((r) => (release = r));
    const { exec, state } = makeExec({ gate, content: "ZOMBIE-SIGNAL-xyz" });

    initSmartMonitor({ config: freshConfig(), toolExecutor: exec, saveFn: () => {} });
    const m = addMonitor({ type: "custom", label: "zm", intervalMinutes: 60 });

    await vi.advanceTimersByTimeAsync(FIVE_MIN); // first check in flight (gated)
    expect(state.calls).toBe(1);

    removeMonitor(m.id); // monitor dies while its check is still running
    release();
    await vi.advanceTimersByTimeAsync(0); // check completes now

    // Re-add same id: its first check must see a clean slate.
    initSmartMonitor({
      config: freshConfig([{ id: m.id, type: "custom", label: "zm-2", intervalMinutes: 60, active: true }]),
      toolExecutor: exec,
      saveFn: () => {},
    });
    await vi.advanceTimersByTimeAsync(FIVE_MIN);
    expect(state.calls).toBe(2);
    expect(state.prompts[1]).toContain("No previous check");
    expect(state.prompts[1]).not.toContain("ZOMBIE-SIGNAL-xyz");
  });

  it("cleanupExpired drops expired monitors and their status reflects zero remaining", () => {
    const old = {
      id: "expired-1",
      type: "custom",
      label: "old",
      active: false,
      lastChecked: Date.now() - 40 * 24 * 60 * 60 * 1000,
    };
    initSmartMonitor({ config: freshConfig([old]), saveFn: () => {} });

    const r = cleanupExpired();
    expect(r.removed).toBe(1);
    expect(r.remaining).toBe(0);
    expect(getSmartMonitorStatus().total).toBe(0);
  });
});
