/**
 * P3 IPC smoke — topic-handlers (C796 ring 18)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/topic-handlers.js and drives the REAL
 * registerTopicHandlers(ipcMain, deps) against a fresh in-memory ipcMain.
 * Registration boundary only — before this knife NO test calling the
 * registrar pinned a single channel name, order, guard, or envelope.
 *
 * Why this module (fresh C796 census 2026-11-09 22:2x, origin/main @901e00144):
 *   src/ipc/topic-handlers.js — 6,931B / 161 lines / 8 real ipcMain.handle /
 *   0 ipcMain.on (a naive grep counts 9 — the 9th is the header comment
 *   "NO ipcMain.handle was registered" at L5; real registrations are L46-148).
 *   Production wiring: src/main.js:605 calls
 *   require("./ipc/topic-handlers").registerTopicHandlers(ipcMain,
 *   { getChatroomRelay: () => relayState.chatroomRelay }) — a LIVE GETTER,
 *   the module's ONLY collaborator. The module itself has ZERO require()
 *   calls (no fs, no electron) — so, unlike C795, no Module._load
 *   interception is needed; the whole dependency surface is the deps getter.
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (30 ipc-smoke files on origin/main @901e00144; topic-handlers
 *        appears only as a census note at
 *        window-startup-handlers-ipc-smoke.test.js:28)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT — the only
 *        invocation anywhere is ipc-critical-smoke.test.js:174-175
 *        assertModuleSmoke("topic-handlers", registerTopicHandlers,
 *        baseDeps(), 8), which is L3 count-only; no test pins a single
 *        channel name, order, guard, or envelope.
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... PRESENT (8, weak)
 *   => L1+L2 zero with L3 count-only. True-zero queue is EMPTY (verified
 *      C795 from disk; re-verified C796 — qa-nerve-zone shipped #1499,
 *      media-convert closed by C794's G4 chain pin), so this knife takes
 *      the head of the L1-absent fallback queue: MOST channels (topic 8ch
 *      leads registry-proactive 7ch / workspace 6ch / knowledge 4ch /
 *      behaviour 2ch / autoloop-abort 1ch).
 *
 * Blast radius: the entire TopicSidebar surface — every topic list render
 * after restart (the "no chat history after restart" boot-race fix), topic
 * creation/switch/deletion/rename/archive/pin, and the topic:history EBUSY
 * retry that keeps a momentary file lock from blanking the chatroom.
 * Contracts pinned: exact 8-channel surface in source order handle-only;
 * deterministic double-boot; inert-deps {} registration safety (the module
 * destructures { getChatroomRelay } = deps at register time — undefined
 * deps would crash destructuring, which is NOT a production shape; the
 * production wiring always passes the object); the getter-throw guard
 * ("[Topics] relay unavailable:" → null relay, never a throw); the
 * BOOT-RACE SPLIT — exactly topic:list/history/create/switch go through
 * _awaitRelayReady() (poll 25ms + Promise.race against the default 8000ms
 * timeout when _relayReady is thenable) while topic:delete/rename/archive/
 * pin use the synchronous _relay() and NEVER arm a timer; per-channel
 * not-available envelopes (list carries topics:[]/activeTopicId:null,
 * history carries history:[], the rest carry only success/error); the
 * topic:list _activeTopicId short-circuit over topicManager.getActiveTopicId;
 * the topic:history retry contract (150ms delay, exactly 2 retries, only a
 * NON-EMPTY array counts as recovery, final error keeps the FIRST
 * exception's message); topic:create/rename empty-name guards firing
 * BEFORE any relay I/O; topic:switch error passthrough + result spread;
 * topic:delete deleted-field extraction; archive/pin boolean coercion
 * (!!archived / !!pinned).
 *
 * Determinism: zero disk, zero network, zero spawn, zero electron, zero
 * real timers. The fake clock stubs global.setTimeout (captured, fired
 * synchronously so poll loops iterate via microtasks) and Date.now
 * (steps +1000ms per call so the 8000ms deadline passes in ~8 iterations)
 * strictly inside the withFakeClock() stack and restores both in finally;
 * console.error is stack-scoped captured where a prefix is asserted. A
 * process-level unhandledRejection watchdog fails the file on leaks.
 */
"use strict";

const path = require("path");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "topic-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "topic:list",
  "topic:history",
  "topic:append-turn",
  "topic:create",
  "topic:switch",
  "topic:delete",
  "topic:rename",
  "topic:archive",
  "topic:pin",
];

const UNAVAILABLE = "Topics system not available";
const EMPTY_NAME = "Topic name cannot be empty";

const { registerTopicHandlers } = require(MODULE_PATH);
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

// ── fake clock: capture timers (fire synchronously), step Date.now ───────────
const _realSetTimeout = global.setTimeout;
const _realDateNow = Date.now;
const capturedTimers = [];
async function withFakeClock(fn, { stepMs = 1000 } = {}) {
  let fakeNow = 1_000_000;
  capturedTimers.length = 0;
  global.setTimeout = (f, delay) => {
    capturedTimers.push({ f, delay });
    if (typeof f === "function") f();
    return capturedTimers.length;
  };
  Date.now = () => (fakeNow += stepMs);
  try {
    return await fn();
  } finally {
    global.setTimeout = _realSetTimeout;
    Date.now = _realDateNow;
  }
}

// ── console.error capture (stack-scoped where asserted) ─────────────────────
const _realConsoleError = console.error;
const consoleErrors = [];
async function withConsoleCaptured(fn) {
  consoleErrors.length = 0;
  console.error = (...args) => consoleErrors.push(args.join(" "));
  try {
    return await fn();
  } finally {
    console.error = _realConsoleError;
  }
}

// ── relay mock (mutable per test) ────────────────────────────────────────────
function makeRelay(overrides) {
  const relay = {
    calls: {
      getTopicsList: 0,
      getActiveTopicId: 0,
      loadTopicHistory: [],
      createNewTopic: [],
      switchToTopic: [],
      deleteTopicById: [],
      renameTopicById: [],
      archiveTopicById: [],
      pinTopicById: [],
    },
    _relayReady: Promise.resolve(),
    _activeTopicId: null,
    topics: [{ id: "t1", name: "Work" }],
    historyReturn: [{ role: "user", content: "hi" }],
    getTopicsList() {
      this.calls.getTopicsList++;
      if (this.throwList) throw new Error(this.throwList);
      return this.topics;
    },
    topicManager: {
      getActiveTopicId() {
        relay.calls.getActiveTopicId++;
        return "tm-active";
      },
      loadTopicHistory(id) {
        relay.calls.loadTopicHistory.push(id);
        if (relay.historyPlan && relay.calls.loadTopicHistory.length <= relay.historyPlan.length) {
          const step = relay.historyPlan[relay.calls.loadTopicHistory.length - 1];
          if (step === "throw") throw new Error("EBUSY lock");
          if (step === "empty") return []; // empty array — NOT recovery
          if (step === null || step === undefined) return relay.historyReturn; // default good history
          return step; // an explicit array
        }
        return relay.historyReturn;
      },
    },
    async createNewTopic(name) {
      this.calls.createNewTopic.push(name);
      return { topic: { id: "new-1", name } };
    },
    async switchToTopic(id) {
      this.calls.switchToTopic.push(id);
      return this.switchResult !== undefined ? this.switchResult : { switchedTo: id };
    },
    async deleteTopicById(id) {
      this.calls.deleteTopicById.push(id);
      return { deleted: 3 };
    },
    async renameTopicById(id, name) {
      this.calls.renameTopicById.push({ id, name });
      return { topic: { id, name } };
    },
    async archiveTopicById(id, archived) {
      this.calls.archiveTopicById.push({ id, archived });
      return { topic: { id, archived } };
    },
    async pinTopicById(id, pinned) {
      this.calls.pinTopicById.push({ id, pinned });
      return { topic: { id, pinned } };
    },
  };
  return Object.assign(relay, overrides);
}

// ── per-test state ───────────────────────────────────────────────────────────
let relayCurrent = null;
let getterImpl = () => relayCurrent;

/** deps-param injection mirroring production shape (src/main.js:605-607). */
function deps(overrides) {
  return Object.assign({ getChatroomRelay: () => getterImpl() }, overrides);
}

/** Register against a fresh ipcMain and return it. */
function boot() {
  const ipc = makeIpc();
  registerTopicHandlers(ipc, deps());
  return ipc;
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  global.setTimeout = _realSetTimeout;
  Date.now = _realDateNow;
  console.error = _realConsoleError;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});
beforeEach(() => {
  relayCurrent = null;
  getterImpl = () => relayCurrent;
});

describe("G: topic-handlers registration contract", () => {
  test("G1 exact 8-channel surface in source order, handle-only", () => {
    const ipc = boot();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only: no ipcMain.on anywhere
    for (const h of ipc.handles) expect(typeof h.fn).toBe("function");
  });

  test("G2 no dupes, no extras (set identity)", () => {
    const ipc = boot();
    // [ROW54 2026-11-21] 8→9: topic:append-turn added (rescue-path persistence).
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(9);
  });

  test("G3 deterministic double-boot: two fresh ipcMain → identical surface", () => {
    const a = boot();
    const b = boot();
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.handles.map((h) => h.fn.toString())).toEqual(b.handles.map((h) => h.fn.toString()));
  });

  test("G4 inert-deps boot safety: registerTopicHandlers(ipc, {}) never throws", () => {
    // PRODUCTION TRUTH: the module destructures { getChatroomRelay } = deps at
    // register time — production ALWAYS passes the object (main.js:606);
    // undefined deps would crash destructuring, which is not a production
    // shape. The inert shape is the EMPTY OBJECT.
    const ipc = makeIpc();
    expect(() => registerTopicHandlers(ipc, {})).not.toThrow();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
  });

  test("G5 getChatroomRelay-throw guard: '[Topics] relay unavailable:' + null, never throws", async () => {
    getterImpl = () => {
      throw new Error("relay exploded");
    };
    const ipc = boot();
    const res = await withConsoleCaptured(async () => call(ipc, "topic:delete", "t1"));
    expect(res).toEqual({ success: false, error: UNAVAILABLE });
    expect(consoleErrors.some((m) => m.includes("[Topics] relay unavailable:") && m.includes("relay exploded"))).toBe(
      true
    );
  });

  test("G6 await-ready path arms the default 8000ms race timeout (list)", async () => {
    relayCurrent = makeRelay(); // _relayReady: Promise.resolve() — thenable
    const ipc = boot();
    const res = await withFakeClock(() => call(ipc, "topic:list"));
    expect(res.success).toBe(true);
    const delays = capturedTimers.map((t) => t.delay);
    expect(delays).toContain(8000); // Promise.race arm from _awaitRelayReady()
    expect(delays).not.toContain(25); // relay was ready on first poll — no 25ms poll timer
  });
});

describe("B: topic-handlers behaviour contracts", () => {
  test("B1 topic:list happy path + _activeTopicId short-circuit", async () => {
    relayCurrent = makeRelay({ _activeTopicId: "active-9" });
    const ipc = boot();
    const res = await withFakeClock(() => call(ipc, "topic:list"));
    expect(res).toEqual({ success: true, topics: [{ id: "t1", name: "Work" }], activeTopicId: "active-9" });
    expect(relayCurrent.calls.getTopicsList).toBe(1);
    expect(relayCurrent.calls.getActiveTopicId).toBe(0); // short-circuit: _activeTopicId wins
  });

  test("B2 topic:list activeTopicId falls back to topicManager.getActiveTopicId()", async () => {
    relayCurrent = makeRelay({ _activeTopicId: null }); // falsy → fallback
    const ipc = boot();
    const res = await withFakeClock(() => call(ipc, "topic:list"));
    expect(res.activeTopicId).toBe("tm-active");
    expect(relayCurrent.calls.getActiveTopicId).toBe(1);
  });

  test("B3 topic:list getTopicsList throw → error envelope + '[Topics] list failed:'", async () => {
    relayCurrent = makeRelay({ throwList: "boom-list" });
    const ipc = boot();
    const res = await withConsoleCaptured(async () => withFakeClock(() => call(ipc, "topic:list")));
    expect(res).toEqual({ success: false, topics: [], error: "boom-list" });
    expect(consoleErrors.some((m) => m.includes("[Topics] list failed:"))).toBe(true);
  });

  test("B4 await-ready channels: relay never ready → per-channel unavailable envelopes, 25ms polls only", async () => {
    relayCurrent = null; // getter returns null forever
    const ipc = boot();
    const rList = await withFakeClock(() => call(ipc, "topic:list"));
    expect(rList).toEqual({ success: false, topics: [], activeTopicId: null, error: UNAVAILABLE });
    const rHist = await withFakeClock(() => call(ipc, "topic:history", "t1"));
    expect(rHist).toEqual({ success: false, history: [], error: UNAVAILABLE });
    const rCreate = await withFakeClock(() => call(ipc, "topic:create", "x"));
    expect(rCreate).toEqual({ success: false, error: UNAVAILABLE });
    const rSwitch = await withFakeClock(() => call(ipc, "topic:switch", "t1"));
    expect(rSwitch).toEqual({ success: false, error: UNAVAILABLE });
    // every captured timer on the not-ready path is a 25ms poll — never the race
    expect(capturedTimers.length).toBeGreaterThan(0);
    for (const t of capturedTimers) expect(t.delay).toBe(25);
  });

  test("B5 BOOT-RACE SPLIT: delete/rename/archive/pin are synchronous — zero timers when relay missing", async () => {
    relayCurrent = null;
    const ipc = boot();
    await withFakeClock(async () => {
      expect(await call(ipc, "topic:delete", "t1")).toEqual({ success: false, error: UNAVAILABLE });
      expect(await call(ipc, "topic:rename", "t1", "n")).toEqual({ success: false, error: UNAVAILABLE });
      expect(await call(ipc, "topic:archive", "t1", true)).toEqual({ success: false, error: UNAVAILABLE });
      expect(await call(ipc, "topic:pin", "t1", true)).toEqual({ success: false, error: UNAVAILABLE });
      // these four NEVER armed a timer — inside the fake clock, none captured
      expect(capturedTimers.length).toBe(0);
    });
  });

  test("B6 topic:history retry: 150ms × 2 retries, non-empty recovery, first-error message kept", async () => {
    // throw, throw, then non-empty success on 3rd call (1 initial + 2 retries)
    relayCurrent = makeRelay({ historyPlan: ["throw", "throw", null] });
    const ipc = boot();
    const res = await withConsoleCaptured(async () => {
      return await withFakeClock(() => call(ipc, "topic:history", "t9"));
    });
    expect(res).toEqual({ success: true, history: [{ role: "user", content: "hi" }] });
    expect(relayCurrent.calls.loadTopicHistory).toEqual(["t9", "t9", "t9"]); // exactly 3 calls
    const delays = capturedTimers.filter((t) => t.delay === 150).map((t) => t.delay);
    expect(delays).toEqual([150, 150]); // exactly two 150ms retry delays
    expect(capturedTimers.every((t) => t.delay === 150 || t.delay === 8000)).toBe(true);
  });

  test("B6b topic:history: empty-array retry is NOT recovery; all-throw keeps first message", async () => {
    // initial throws; attempt 1 returns [] (not recovery — loop CONTINUES);
    // attempt 2 returns [] again; final envelope carries the FIRST error.
    relayCurrent = makeRelay({ historyPlan: ["throw", "empty", "empty"] });
    const ipc = boot();
    const res = await withConsoleCaptured(async () =>
      withFakeClock(() => call(ipc, "topic:history", "t1"))
    );
    expect(res).toEqual({ success: false, history: [], error: "EBUSY lock" });
    expect(relayCurrent.calls.loadTopicHistory.length).toBe(3); // 1 initial + 2 attempts, both empty
    expect(consoleErrors.some((m) => m.includes("[Topics] history failed:"))).toBe(true);
  });

  test("B7 topic:create empty-name guard fires BEFORE any relay I/O", async () => {
    relayCurrent = makeRelay();
    const ipc = boot();
    const rEmpty = await withFakeClock(() => call(ipc, "topic:create", "   "));
    expect(rEmpty).toEqual({ success: false, error: EMPTY_NAME });
    const rNotString = await withFakeClock(() => call(ipc, "topic:create", 42));
    expect(rNotString).toEqual({ success: false, error: EMPTY_NAME });
    expect(relayCurrent.calls.createNewTopic).toEqual([]); // guard before I/O
    const rOk = await withFakeClock(() => call(ipc, "topic:create", "  Talk  "));
    expect(rOk).toEqual({ success: true, topic: { id: "new-1", name: "Talk" } }); // trimmed
    expect(relayCurrent.calls.createNewTopic).toEqual(["Talk"]);
  });

  test("B8 topic:switch error passthrough + result spread", async () => {
    relayCurrent = makeRelay({ switchResult: { error: "topic missing" } });
    const ipc = boot();
    const rErr = await withFakeClock(() => call(ipc, "topic:switch", "t1"));
    expect(rErr).toEqual({ success: false, error: "topic missing" });
    relayCurrent = makeRelay({ switchResult: { switchedTo: "t7", extra: 1 } });
    const ipc2 = boot();
    const rOk = await withFakeClock(() => call(ipc2, "topic:switch", "t7"));
    expect(rOk).toEqual({ success: true, switchedTo: "t7", extra: 1 }); // ...result spread
  });

  test("B9 delete deleted-extraction + rename empty-guard + archive/pin boolean coercion", async () => {
    relayCurrent = makeRelay();
    const ipc = boot();
    expect(await call(ipc, "topic:delete", "t1")).toEqual({ success: true, deleted: 3 });
    // rename empty guard before I/O
    expect(await call(ipc, "topic:rename", "t1", "  ")).toEqual({ success: false, error: EMPTY_NAME });
    expect(relayCurrent.calls.renameTopicById).toEqual([]);
    expect(await call(ipc, "topic:rename", "t1", " New ")).toEqual({
      success: true,
      topic: { id: "t1", name: "New" },
    });
    // archive/pin coerce with !! — truthy junk must arrive as strict booleans
    await call(ipc, "topic:archive", "t1", "0"); // truthy STRING -> true
    await call(ipc, "topic:pin", "t1", 0); // falsy -> false
    expect(relayCurrent.calls.archiveTopicById).toEqual([{ id: "t1", archived: true }]);
    expect(relayCurrent.calls.pinTopicById).toEqual([{ id: "t1", pinned: false }]);
  });
});
