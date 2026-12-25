// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * r79 — Stall Sentinel guards (C77, PC Automation Fusion P3)
 * Spec: 45s heartbeat on desktop-automation calls — same action silent past
 * the window → auto screenshot + report to user. Purely observational.
 *
 * Guards:
 *  G1 behavior: fast call → no trip, promise resolution untouched
 *  G2 behavior: silent call past window → ONE trip, notify payload real,
 *               promise STILL resolves with original value
 *  G3 behavior: rejection path disarms the timer too (no phantom trip)
 *  G4 behavior: screenshot helper hanging → race yields null, report still fires
 *  G5 behavior: non-automation tool (web_search) never arms a timer
 *  G6 wiring  : tool-executor.js live source — constructor injection +
 *               executeTool choke-point observe() both present
 *  G7 wiring  : watch-list = live dispatch family (13 cases grep'd 2026-10-20),
 *               a11y_record deliberately absent (user-driven, minutes-legit)
 *  G8 module  : exports contract stable (createStallSentinel/sharedStallSentinel/
 *               DEFAULT_WATCH/DEFAULTS) + default 45s per spec
 */

const path = require("path");
const fs = require("fs");
const { createStallSentinel, DEFAULT_WATCH, DEFAULTS } = require("../../tools/stall-sentinel");

// ── Deterministic fake clock ────────────────────────────────────────────────
function fakeClock() {
  let t = 1_000_000;
  const timers = new Map();
  let nextId = 1;
  const now = () => t;
  const advance = (ms) => {
    t += ms;
    for (const [id, fn] of [...timers]) {
      if (fn.at <= t) {
        timers.delete(id);
        fn.run();
      }
    }
  };
  const setTimeoutFn = (run, ms) => {
    const id = nextId++;
    timers.set(id, { run, at: t + ms });
    return id;
  };
  const clearTimeoutFn = (id) => timers.delete(id);
  const pending = () => timers.size;
  return { now, advance, setTimeoutFn, clearTimeoutFn, pending };
}

function makeSentinel(clock, overrides = {}) {
  const trips = [];
  const sentinel = createStallSentinel({
    now: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    notify: (p) => trips.push(p),
    ...overrides,
  });
  return { sentinel, trips };
}

describe("r79 G1 — fast call: no trip, promise untouched", () => {
  test("resolves before window → zero trips, value passes through", async () => {
    const clock = fakeClock();
    const { sentinel, trips } = makeSentinel(clock);
    const p = sentinel.observe("mouse_click", new Promise((r) => setTimeout(() => r({ success: true, ok: 1 }), 5)), {
      x: 10,
      y: 20,
    });
    clock.advance(5000); // settle the inner setTimeout first…
    await new Promise((r) => setTimeout(r, 10));
    clock.advance(1000);
    await expect(p).resolves.toEqual({ success: true, ok: 1 });
    expect(trips).toHaveLength(0);
    expect(sentinel.state.inFlight).toBe(0);
    expect(clock.pending()).toBe(0);
  });
});

describe("r79 G2 — silent call: ONE trip, real payload, promise still resolves", () => {
  test("45s silence → screenshot + notify once; late resolve still passes through", async () => {
    const clock = fakeClock();
    const shots = [];
    const trips = [];
    const sentinel = createStallSentinel({
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      takeScreenshot: async () => {
        shots.push(1);
        return { path: "/tmp/evidence.png" };
      },
      notify: (p) => trips.push(p),
    });
    let resolveIt;
    const p = sentinel.observe("keyboard_type", new Promise((r) => (resolveIt = r)), { text: "hello" });
    clock.advance(DEFAULTS.stallAfterMs + 1);
    await Promise.resolve(); // let _report microtasks run
    await new Promise((r) => setTimeout(r, 5));
    expect(trips).toHaveLength(1);
    expect(trips[0].type).toBe("stall-sentinel");
    expect(trips[0].tool).toBe("keyboard_type");
    expect(trips[0].stalledMs).toBeGreaterThanOrEqual(DEFAULTS.stallAfterMs);
    expect(trips[0].screenshot).toBe("/tmp/evidence.png");
    expect(trips[0].argHint).toContain("text=");
    expect(shots).toHaveLength(1);
    // fire once, not a storm:
    clock.advance(DEFAULTS.stallAfterMs * 3);
    expect(trips).toHaveLength(1);
    // call finally resolves — user value untouched:
    resolveIt({ success: true, late: true });
    await expect(p).resolves.toEqual({ success: true, late: true });
    expect(sentinel.state.trippedTotal).toBe(1);
  });
});

describe("r79 G3 — rejection path disarms", () => {
  test("rejecting call: no phantom trip, rejection propagates", async () => {
    const clock = fakeClock();
    const { sentinel, trips } = makeSentinel(clock);
    const p = sentinel.observe("a11y_click", Promise.reject(new Error("boom")), {});
    await expect(p).rejects.toThrow("boom");
    clock.advance(DEFAULTS.stallAfterMs * 2);
    expect(trips).toHaveLength(0);
    expect(sentinel.state.inFlight).toBe(0);
  });
});

describe("r79 G4 — hung screenshot loses the race, report still fires", () => {
  test("8s screenshot timeout → payload.screenshot null, notify delivered", async () => {
    const clock = fakeClock();
    const trips = [];
    const sentinel = createStallSentinel({
      now: clock.now,
      setTimeoutFn: clock.setTimeoutFn,
      clearTimeoutFn: clock.clearTimeoutFn,
      takeScreenshot: () => new Promise(() => {}), // never settles
      notify: (p) => trips.push(p),
    });
    const p = sentinel.observe("desktop_agent", new Promise(() => {}), { action: "list" });
    clock.advance(DEFAULTS.stallAfterMs + 1);
    await new Promise((r) => setTimeout(r, 5));
    clock.advance(DEFAULTS.screenshotTimeoutMs + 1);
    await new Promise((r) => setTimeout(r, 10));
    expect(trips).toHaveLength(1);
    expect(trips[0].screenshot).toBeNull();
    expect(p).toBeInstanceOf(Promise); // still pending — pass-through, no abort
  });
});

describe("r79 G5 — non-automation tools never arm", () => {
  test("web_search: zero timers created", async () => {
    const clock = fakeClock();
    const { sentinel, trips } = makeSentinel(clock);
    const p = sentinel.observe("web_search", new Promise(() => {}), { query: "x" });
    clock.advance(DEFAULTS.stallAfterMs * 5);
    expect(clock.pending()).toBe(0);
    expect(trips).toHaveLength(0);
    expect(sentinel.state.inFlight).toBe(0);
  });
});

describe("r79 G6 — wiring: live tool-executor.js has both hooks", () => {
  const src =
    fs.readFileSync(path.join(__dirname, "../../tool-executor.js"), "utf8") +
    fs.readFileSync(path.join(__dirname, "../../tool-handlers/executor-execute-family.js"), "utf8") +
    fs.readFileSync(path.join(__dirname, "../../tool-executor-ctor-family.js"), "utf8"); // [AME C499] pin follows executeTool family into the mixin; [C748] ctor hooks live in tool-executor-ctor-family.js (u647 ctor-init split)
  test("constructor injects sharedStallSentinel with screenshot + yoy-learning-event notify", () => {
    expect(src).toContain('require("./tools/stall-sentinel").sharedStallSentinel');
    expect(src).toContain('win.webContents.send("yoy-learning-event", payload)');
    // [u647 ctor-init split] the raw `this._stallSentinel = null` assign became the
    // initSubsystem single owner (non-fatal is enforced inside that wrapper).
    // [u647 longfn split 2026-11-20] pin re-pointed same-PR: owner moved into
    // _initExecutorStallSentinel(self) — this→self is the only wording change.
    expect(src).toContain('initSubsystem(self, "stall-sentinel", "_stallSentinel", () =>');
  });
  test("executeTool choke-point wraps core through observe()", () => {
    expect(src).toContain("const _coreCall = this._executeToolCore(toolName, args);");
    expect(src).toContain("this._stallSentinel.observe(toolName, _coreCall, args)");
    // 2026-10-22: PR #890 formatter reflowed the ternary to a single line —
    // assert the wiring, not the whitespace (formatting-proof).
    expect(src.replace(/\s+/g, " ")).toContain(
      "this._stallSentinel ? this._stallSentinel.observe(toolName, _coreCall, args) : _coreCall",
    );
  });
});

describe("r79 G7 — watch-list = live dispatch family, a11y_record excluded", () => {
  const FAMILY = [
    "a11y_click",
    "a11y_find",
    "a11y_replay",
    "a11y_snapshot",
    "desktop_agent",
    "desktop_verify", // [re-anchor 2026-12-25] desktop-lane wire (PR #5580) — new dispatch case, watched like its desktop_agent sibling
    "keyboard_type",
    "mouse_click",
    "mouse_drag",
    "mouse_scroll",
    "perceive",
    "press_key",
    "take_screenshot",
  ];
  test("every grep-verified automation case (2026-10-20) is watched", () => {
    for (const t of FAMILY) expect(DEFAULT_WATCH.has(t)).toBe(true);
    expect(DEFAULT_WATCH.has("a11y_record")).toBe(false); // user-driven, minutes-legit
    expect(DEFAULT_WATCH.has("web_search")).toBe(false);
    expect(DEFAULT_WATCH.size).toBe(13); // 12 (2026-10-20) + desktop_verify (2026-12-25)
  });
});

describe("r79 G8 — module contract + spec default", () => {
  test("exports + 45s heartbeat per spec P3", () => {
    expect(typeof createStallSentinel).toBe("function");
    expect(typeof require("../../tools/stall-sentinel").sharedStallSentinel).toBe("function");
    expect(DEFAULTS.stallAfterMs).toBe(45000);
    expect(DEFAULTS.screenshotTimeoutMs).toBe(8000);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
