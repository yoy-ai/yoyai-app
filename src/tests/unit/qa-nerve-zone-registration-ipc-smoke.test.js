/**
 * P3 IPC smoke — qa-nerve-zone-registration (C794 ring 16)
 *
 * OUTSIDE CONTRACT ONLY. No local replica: this file require()s the REAL
 * src/ipc/qa-nerve-zone-registration.js and drives the REAL
 * registerQaZone(ipcMain, ctx) against a fresh in-memory ipcMain.
 * This module is the extracted main.js wiring zone (AME C207, was L817-1133):
 * it owns 2 channels directly AND is the sole production registration site
 * for 12 sibling registrars — the registration boundary nobody tests.
 *
 * Why this module (fresh C794 census 2026-11-09 21:04, real disk bytes):
 *   src/ipc/qa-nerve-zone-registration.js — 17,169B / 401 lines /
 *   2 ipcMain.handle (send-message L99, get-file-link L371) /
 *   0 ipcMain.on. Production wiring: src/main.js:536 calls
 *   registerQaZone(ipcMain, {...16 destructured deps + 12 getter closures})
 *   and consumes the returned { aw } (audio-workers handle, quit paths).
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (28 ipc-smoke files in src/tests/unit; qa-nerve appears only in
 *        header census notes inside tts-stt-utility/browser-sensor smokes)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT — grep
 *        'registerQaZone(' across src/tests => 0 invocations (r74/r87 only
 *        readFileSync the file as text).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — grep
 *        'qa-nerve' in ipc-critical-smoke.test.js => 0 hits.
 *   => TRUE-ZERO on all three layers.
 *   BONUS PIN: line 394 `require("../ipc/media-convert-handler").register(
 *   ipcMain)` is media-convert-handler's ONLY production registration site —
 *   G4's identity assertion is the first test in the repo that exercises the
 *   media-convert registration chain, closing its true-zero gap too.
 *
 * Blast radius: every desktop chat send + the whole main.js IPC wiring order.
 * Registration-boundary contracts pinned here: own-channel surface
 * [send-message, get-file-link] in exact source order, handle-only; the
 * 13-step sub-registrar invocation ORDER (tts-native is duplicate-safe ONLY
 * because kokoro registered earlier — order is load-bearing); same-ipcMain
 * identity handed to every sibling; the DI chains production relies on
 * (audio-workers aw → returned AND → tts-stt _pyWorkerCall; model-handlers
 * _isSafeUrl/_isSafePath → file-operation deps); qa-handlers receiving LIVE
 * getter closures (C204 lesson: getters, not snapshots); send-message
 * fail-closed AI-disabled guard firing BEFORE any relay/memory work; the
 * 800ms IPC dedup window (OBS-03/BUG-C02 defence-in-depth) swallowing
 * duplicate sends while R02-F003 clientEventId identity keeps deliberate
 * re-sends alive; relay passthrough verbatim + payload shape (messageId
 * `desktop:<clientEventId>`, topicId forwarded at send-time, thinkDepth/
 * contextProfile defaults); falsy-relay-result {success:true} fallback; and
 * the get-file-link 4-way envelope (no-server / outside-workspace / success /
 * throw-never-rejects).
 *
 * Determinism: zero disk writes, zero network, zero spawn, zero electron
 * (require("electron") inside the module is intercepted), zero real timers —
 * send-message arms a 2000ms dedup-cleanup setTimeout per accepted send,
 * captured by a stack-scoped stub that records and NEVER fires (tts-stt
 * house idiom). 12 sibling collaborators + electron intercepted via
 * Module._load scoped STRICTLY to requires whose parent is
 * qa-nerve-zone-registration.js (house pattern: p3-ipc-zero-coverage-call-
 * smoke). ctx deps injected directly. fs/path pass through to intercepted
 * mocks only — the module itself performs no I/O.
 */
"use strict";

const path = require("path");
const Module = require("module");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "qa-nerve-zone-registration.js");

/** Exact OWN channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = ["send-message", "get-file-link"];

/** Load-bearing sub-registrar invocation order (production source order). */
const EXPECTED_REG_ORDER = [
  "qa-handlers",
  "security-config-handlers",
  "workspace-project-handlers",
  "handle:send-message",
  "model-handlers",
  "file-operation-handlers",
  "file-link-server:construct",
  "handle:get-file-link",
  "audio-workers",
  "media-convert-handler",
  "tts-stt-utility-handlers",
  "tts-handlers-native",
  "memory-session-handlers",
];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const regOrder = [];
const regCalls = {}; // label -> [{ ipc, deps }]
const flsInstances = [];
let flsStartImpl = async () => ({ host: "127.0.0.1", port: 43111 });
let flsBuildImpl = () => null;

function rec(label) {
  return (ipc, deps) => {
    regOrder.push(label);
    (regCalls[label] = regCalls[label] || []).push({ ipc, deps });
  };
}

class FileLinkServerMock {
  constructor(opts) {
    this.opts = opts;
    flsInstances.push(this);
    regOrder.push("file-link-server:construct");
  }
  start() {
    return Promise.resolve().then(() => flsStartImpl());
  }
  buildUrl(p) {
    return flsBuildImpl(p);
  }
}

const MH_SENTINELS = {
  _isSafeUrl: function isSafeUrlSentinel() {},
  _isSafePath: function isSafePathSentinel() {},
};
const AW_SENTINEL = { _pyWorkerCall: async () => ({}), stopAll: () => {} };
const ELECTRON_DIALOG_SENTINEL = { showOpenDialog: () => {} };
const TTS_CLEANUP_SENTINEL = () => {};
const APP_SENTINEL = { getName: () => "qaz-test" };

function recordCall(label, ipc, deps) {
  regOrder.push(label);
  (regCalls[label] = regCalls[label] || []).push({ ipc, deps });
}

const siblingMocks = {
  "../ipc/qa-handlers": { registerQaHandlers: rec("qa-handlers") },
  "../ipc/security-config-handlers": { registerSecurityConfigHandlers: rec("security-config-handlers") },
  "../ipc/workspace-project-handlers": { registerWorkspaceProjectHandlers: rec("workspace-project-handlers") },
  "../ipc/model-handlers": (ipc, deps) => {
    recordCall("model-handlers", ipc, deps);
    return MH_SENTINELS;
  },
  "../ipc/file-operation-handlers": { registerFileOperationHandlers: rec("file-operation-handlers") },
  "../main/file-link-server": { FileLinkServer: FileLinkServerMock },
  "../main/audio-workers": {
    registerAudioWorkers: (ipc, deps) => {
      recordCall("audio-workers", ipc, deps);
      return AW_SENTINEL;
    },
  },
  "../ipc/media-convert-handler": { register: rec("media-convert-handler") },
  "../ipc/tts-stt-utility-handlers": { register: rec("tts-stt-utility-handlers") },
  // PRODUCTION TRUTH (read off source): registerTTSHandlers({ loadConfig }) is
  // called with a SINGLE deps-only argument — native TTS does NOT receive the
  // zone's ipcMain. Recorder stores it as { ipc: null, deps } on purpose.
  "../ipc-handlers/tts": {
    registerTTSHandlers: (depsOnly) => {
      regOrder.push("tts-handlers-native");
      (regCalls["tts-handlers-native"] = regCalls["tts-handlers-native"] || []).push({
        ipc: null,
        deps: depsOnly,
      });
      return undefined;
    },
    cleanupTTS: TTS_CLEANUP_SENTINEL,
  },
  "../ipc/memory-session-handlers": { registerMemorySessionHandlers: rec("memory-session-handlers") },
  electron: { dialog: ELECTRON_DIALOG_SENTINEL },
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("qa-nerve-zone-registration.js") && siblingMocks[request]) {
    return siblingMocks[request];
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerQaZone } = require(MODULE_PATH);

// [L115 Shape-A fold] base recording double = ipc-fixture owner
// (../helpers/ipc-fixture.js); this wrap adds ONLY the local regOrder
// telemetry for the module's own 2 channels — G2 asserts the interleaved
// registration order, so the recording must stay order-true.
const { makeIpc: _ownerMakeIpc } = require("../helpers/ipc-fixture.js");

function makeIpc() {
  const ipc = _ownerMakeIpc();
  const baseHandle = ipc.handle;
  ipc.handle = (ch, fn) => {
    baseHandle(ch, fn);
    if (ch === "send-message") regOrder.push("handle:send-message");
    if (ch === "get-file-link") regOrder.push("handle:get-file-link");
  };
  return ipc;
}

// ── stack-scoped setTimeout stub: capture dedup-cleanup timers, never fire ──
const _realSetTimeout = global.setTimeout;
const capturedTimers = [];
function withTimersStubbed(fn) {
  global.setTimeout = (f, delay, ...rest) => {
    capturedTimers.push({ f, delay });
    return capturedTimers.length;
  };
  try {
    return fn();
  } finally {
    global.setTimeout = _realSetTimeout;
  }
}

// ── per-test mutable ctx state ───────────────────────────────────────────────
let relayCurrent = null;
let aiEnabled = true;
let telemetryCurrent = null;
const relayCalls = [];
let relayImpl = async () => ({ success: true, response: "relay-ok" });
const saveMemoryCalls = [];
const loadConfigCalls = [];

function makeRelay() {
  return {
    receiveMessage: (from, payload) => {
      relayCalls.push({ from, payload });
      return relayImpl();
    },
  };
}

/** ctx = production main.js shape: 16 destructured deps + 12 getter closures. */
function makeCtx(overrides) {
  return Object.assign(
    {
      chatWithAI: async () => ({ success: true, response: "direct" }),
      saveMemory: (c) => saveMemoryCalls.push(c),
      loadMemory: () => [],
      searchMemory: async () => [],
      loadConfig: () => {
        loadConfigCalls.push(1);
        return { apiKeys: [] };
      },
      saveConfig: () => {},
      getPath: () => "/tmp/qaz-getpath",
      normalizeIncomingDataUri: (x) => x,
      modelProbe: { probe: true },
      InstructionEngine: class InstructionEngineStub {
        compose() {
          return "SYS";
        }
      },
      WORKSPACE_DIR: "/tmp/qaz-workspace",
      fs: require("fs"),
      path: require("path"),
      app: APP_SENTINEL,
      BrowserWindow: {},
      getTelemetry: () => telemetryCurrent,
      getChatroomRelay: () => relayCurrent,
      getChatroomRelayInitialized: () => false,
      getAgentRuntime: () => null,
      getAiEnabled: () => aiEnabled,
      getMemorySystem: () => null,
      getMainWindow: () => null,
      getDataDir: () => "/tmp/qaz-data",
      getHqConfig: () => ({}),
      getYoyLastUsage: () => null,
      getIntegrationManager: () => null,
      getSessionManager: () => null,
    },
    overrides,
  );
}

/** Full registration on a fresh ipcMain. Returns { ipc, ret }. */
async function registerFresh(overrides) {
  const ipc = makeIpc();
  const ret = registerQaZone(ipc, makeCtx(overrides));
  await new Promise((r) => setImmediate(r)); // flush FileLinkServer.start() microtasks
  return { ipc, ret };
}

function handler(ipc, ch) {
  const h = ipc.handles.find((x) => x.ch === ch);
  if (!h) throw new Error(`no handler registered for ${ch}`);
  return h.fn;
}

function send(ipc, payload) {
  return withTimersStubbed(() => handler(ipc, "send-message")({}, payload));
}

const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  global.setTimeout = _realSetTimeout;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});

beforeEach(() => {
  regOrder.length = 0;
  for (const k of Object.keys(regCalls)) delete regCalls[k];
  flsInstances.length = 0;
  flsStartImpl = async () => ({ host: "127.0.0.1", port: 43111 });
  flsBuildImpl = () => null;
  capturedTimers.length = 0;
  relayCurrent = null;
  aiEnabled = true;
  telemetryCurrent = null;
  relayCalls.length = 0;
  relayImpl = async () => ({ success: true, response: "relay-ok" });
  saveMemoryCalls.length = 0;
  loadConfigCalls.length = 0;
});

// ═══ G-tests: registration boundary ═════════════════════════════════════════

describe("G: qa-nerve-zone-registration registration boundary", () => {
  test("G1 — own-channel surface is exactly [send-message, get-file-link] in source order, handle-only", async () => {
    const { ipc } = await registerFresh();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toHaveLength(0); // handle-only module
  });

  test("G2 — deterministic: two fresh ipcMain registrations yield identical channel surfaces and wiring order", async () => {
    const a = await registerFresh();
    const aOrder = regOrder.slice();
    const aHandles = a.ipc.handles.map((h) => h.ch);
    const b = await registerFresh();
    expect(b.ipc.handles.map((h) => h.ch)).toEqual(aHandles);
    expect(regOrder.slice(aOrder.length)).toEqual(aOrder); // second boot replays the same order
    expect(b.ret.aw).toBe(AW_SENTINEL);
  });

  test("G3 — sub-registrar invocation order is the load-bearing production order; every ipc-recipient sibling gets the SAME ipcMain", async () => {
    const { ipc } = await registerFresh();
    expect(regOrder).toEqual(EXPECTED_REG_ORDER);
    // native TTS receives a deps-ONLY call ({ loadConfig }) — pinned in G4b
    const depsOnlyLabels = new Set(["tts-handlers-native"]);
    for (const label of EXPECTED_REG_ORDER) {
      if (label.startsWith("handle:") || label === "file-link-server:construct") continue;
      const calls = regCalls[label];
      expect(calls, `${label} invoked`).toBeTruthy();
      if (depsOnlyLabels.has(label)) continue;
      for (const c of calls) expect(c.ipc).toBe(ipc);
    }
  });

  test("G4b — native TTS registration is deps-ONLY: { loadConfig } verbatim reference, no ipcMain", async () => {
    const ctx = makeCtx();
    registerQaZone(makeIpc(), ctx);
    await new Promise((r) => setImmediate(r));
    const call = regCalls["tts-handlers-native"][0];
    expect(call.ipc).toBeNull();
    expect(Object.keys(call.deps)).toEqual(["loadConfig"]);
    expect(call.deps.loadConfig).toBe(ctx.loadConfig); // same ctx instance — verbatim
  });

  test("G4 — DI chains: {aw} returned AND fed to tts-stt; model-handlers sentinels reach file-operation; media-convert chain live", async () => {
    const { ipc, ret } = await registerFresh();
    // audio-workers handle: returned to main.js quit paths AND injected into tts-stt
    expect(ret).toEqual({ aw: AW_SENTINEL });
    expect(regCalls["audio-workers"][0].deps.app).toBe(APP_SENTINEL);
    expect(regCalls["tts-stt-utility-handlers"][0].deps._pyWorkerCall).toBe(AW_SENTINEL._pyWorkerCall);
    // model-handlers -> file-operation sentinel identity
    expect(regCalls["file-operation-handlers"][0].deps._isSafeUrl).toBe(MH_SENTINELS._isSafeUrl);
    expect(regCalls["file-operation-handlers"][0].deps._isSafePath).toBe(MH_SENTINELS._isSafePath);
    // L394 production chain: media-convert-handler registered on the same ipcMain
    expect(regCalls["media-convert-handler"][0].ipc).toBe(ipc);
    // electron.dialog interception proof (memory-session deps, registration-time require)
    expect(regCalls["memory-session-handlers"][0].deps.dialog).toBe(ELECTRON_DIALOG_SENTINEL);
  });

  test("G5 — inert-deps boot safety + FileLinkServer opts shape + live getters (C204)", async () => {
    relayCurrent = { marker: "live" };
    telemetryCurrent = null;
    const { ipc } = await registerFresh({
      getAiEnabled: () => false,
      getTelemetry: () => undefined,
      getChatroomRelay: () => undefined,
      getAgentRuntime: () => undefined,
      getMemorySystem: () => undefined,
      getMainWindow: () => undefined,
      getDataDir: () => undefined,
      getHqConfig: () => undefined,
      getYoyLastUsage: () => undefined,
      getIntegrationManager: () => undefined,
      getSessionManager: () => undefined,
      getChatroomRelayInitialized: () => undefined,
    });
    // boot completes, own channels live, FileLinkServer constructed with prod opts shape
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(flsInstances).toHaveLength(1);
    expect(flsInstances[0].opts.root).toBe("/tmp/qaz-workspace");
    expect(typeof flsInstances[0].opts.log).toBe("function");
    // qa-handlers deps carry LIVE getter closures, not snapshots (C204 lesson)
    expect(regCalls["qa-handlers"][0].deps.telemetry).toBeUndefined(); // inert getter read once
    expect(typeof regCalls["qa-handlers"][0].deps.getChatroomRelay).toBe("function");
  });
});

// ═══ B-tests: behaviour contracts (deps-injected only) ═══════════════════════

describe("B: send-message + get-file-link behaviour contracts", () => {
  test("B1 — AI disabled: fail-closed guard fires BEFORE any relay/memory/config work", async () => {
    aiEnabled = false;
    relayCurrent = makeRelay();
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s1", message: "hello" });
    expect(out).toEqual({
      success: false,
      error: "AI is currently disabled. Use set-ai-enabled to re-enable.",
      aiEnabled: false,
    });
    expect(relayCalls).toHaveLength(0);
    expect(saveMemoryCalls).toHaveLength(0);
    expect(loadConfigCalls).toHaveLength(0);
  });

  test("B2 — IPC dedup (OBS-03/BUG-C02): identical resend inside 800ms swallowed, relay hit exactly once", async () => {
    relayCurrent = makeRelay();
    const { ipc } = await registerFresh();
    const first = await send(ipc, { sessionId: "s1", message: "dup-me" });
    expect(first).toEqual({ success: true, response: "relay-ok" });
    const second = await send(ipc, { sessionId: "s1", message: "dup-me" });
    expect(second).toEqual({ success: true, response: "", duplicate: true });
    expect(relayCalls).toHaveLength(1);
    // each ACCEPTED send arms exactly one 2000ms dedup-cleanup timer (captured, never fired)
    expect(capturedTimers.map((t) => t.delay)).toEqual([2000]);
  });

  test("B3 — R02-F003: distinct clientEventId on identical text is NEVER swallowed", async () => {
    relayCurrent = makeRelay();
    const { ipc } = await registerFresh();
    const a = await send(ipc, { sessionId: "s1", message: "same text", clientEventId: "e1" });
    const b = await send(ipc, { sessionId: "s1", message: "same text", clientEventId: "e2" });
    expect(a.duplicate).toBeUndefined();
    expect(b.duplicate).toBeUndefined();
    expect(relayCalls).toHaveLength(2);
    expect(relayCalls[0].payload.messageId).toBe("desktop:e1");
    expect(relayCalls[1].payload.messageId).toBe("desktop:e2");
  });

  test("B4 — relay path: verbatim passthrough + payload shape (topicId forwarded, defaults applied) + telemetry event", async () => {
    relayCurrent = makeRelay();
    const logEvents = [];
    telemetryCurrent = {
      logEvent: (name, props, opts) => logEvents.push({ name, props, opts }),
    };
    const relayResult = { success: true, response: "from-relay", extra: 1 };
    relayImpl = async () => relayResult;
    const { ipc } = await registerFresh();
    const out = await send(ipc, {
      sessionId: "s9",
      message: "hi",
      clientEventId: "c1",
      attachments: [{ name: "a.png" }],
      topicId: "work",
    });
    expect(out).toBe(relayResult); // verbatim, same reference
    expect(relayCalls).toHaveLength(1);
    expect(relayCalls[0].from).toBe("desktop");
    expect(relayCalls[0].payload).toEqual({
      text: "hi",
      messageId: "desktop:c1",
      attachments: [{ name: "a.png" }],
      thinkDepth: 0,
      contextProfile: "balanced",
      topicId: "work", // TOPIC BINDING FIX: renderer topic forwarded at send-time
    });
    expect(logEvents.map((e) => e.name)).toEqual(["message_dispatched_to_relay"]);
    expect(logEvents[0].opts).toEqual({ process: "main" });
  });

  test("B5 — falsy relayResult falls back to { success: true }", async () => {
    relayCurrent = makeRelay();
    relayImpl = async () => null;
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s1", message: "quiet", clientEventId: "q1" });
    expect(out).toEqual({ success: true });
  });

  test("B6 — get-file-link with server failed to start: { success:false, 'File link server not running' }", async () => {
    flsStartImpl = async () => {
      throw new Error("port taken");
    };
    const { ipc } = await registerFresh();
    const out = await handler(ipc, "get-file-link")({}, "notes.txt");
    expect(out).toEqual({ success: false, error: "File link server not running" });
  });

  test("B7 — get-file-link outside workspace: buildUrl null ⇒ { success:false, 'Path outside workspace' }", async () => {
    const { ipc } = await registerFresh();
    flsBuildImpl = () => null;
    const out = await handler(ipc, "get-file-link")({}, "../../etc/passwd");
    expect(out).toEqual({ success: false, error: "Path outside workspace" });
  });

  test("B8 — get-file-link success url and throw envelope (handler never rejects)", async () => {
    const { ipc } = await registerFresh();
    flsBuildImpl = (p) => `http://127.0.0.1:43111/t/${p}`;
    const ok = await handler(ipc, "get-file-link")({}, "report.pdf");
    expect(ok).toEqual({ success: true, url: "http://127.0.0.1:43111/t/report.pdf" });
    flsBuildImpl = () => {
      throw new Error("boom");
    };
    const bad = await handler(ipc, "get-file-link")({}, "x");
    expect(bad).toEqual({ success: false, error: "boom" });
  });
});

// ── [w1122 / win 1b0dbdf86] streamed local-AI reply backfill ─────────────────
// A local (ollama) turn runs on the engine's streaming route: the text lands in
// the topic history while receiveMessage resolves {success:true, response:""}.
// Non-UI callers (relay, automation, API) used to receive that empty success.
describe("B9+: [w1122] streamed local reply — non-UI caller contract", () => {
  let relayTopicManager = null;
  let relayStreamWriter = null;

  beforeEach(() => {
    relayTopicManager = null;
    relayStreamWriter = null;
  });

  /** Relay whose streaming route writes into the topic DURING receiveMessage
   *  (i.e. after this turn started) and resolves an empty success envelope. */
  function makeStreamedRelay() {
    return {
      receiveMessage: async (from, payload) => {
        relayCalls.push({ from, payload });
        if (typeof relayStreamWriter === "function") relayStreamWriter();
        return { success: true, response: "" };
      },
      topicManager: relayTopicManager,
    };
  }

  test("B9 — fresh streamed assistant entry is backfilled to the non-UI caller", async () => {
    const hist = [{ role: "user", text: "hi", timestamp: Date.now() }];
    relayTopicManager = { loadTopicHistory: () => hist };
    relayStreamWriter = () => {
      hist.push({ role: "assistant", channel: "ai", text: "ST1 本地串流回覆", timestamp: Date.now() });
    };
    relayCurrent = makeStreamedRelay();
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s9", message: "local-please", clientEventId: "b9" });
    expect(out.success).toBe(true);
    expect(out.response).toBe("ST1 本地串流回覆");
    expect(out.backfilledFromTopic).toBe(true);
  });

  test("B10 — stale refusal: assistant entry older than this turn is NEVER replayed", async () => {
    const hist = [{ role: "assistant", channel: "ai", text: "PREVIOUS TURN ANSWER", timestamp: 1000 }];
    relayTopicManager = { loadTopicHistory: () => hist };
    relayStreamWriter = () => {}; // this turn streamed nothing
    relayCurrent = makeStreamedRelay();
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s10", message: "no-stream", clientEventId: "b10" });
    expect(out).toEqual({ success: true, response: "" });
  });

  test("B11 — blank bubble / user entries / unverifiable timestamps are skipped (no false backfill)", async () => {
    const hist = [
      { role: "assistant", channel: "ai", text: "   ", timestamp: Date.now() }, // blank text
      { role: "assistant", channel: "ai", text: "no timestamp" }, // unverifiable age
      { role: "user", text: "hi", timestamp: Date.now() },
    ];
    relayTopicManager = { loadTopicHistory: () => hist };
    relayStreamWriter = () => {};
    relayCurrent = makeStreamedRelay();
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s11", message: "blank-guard", clientEventId: "b11" });
    expect(out).toEqual({ success: true, response: "" });
  });

  test("B12 — content-field fallback: entry stored under `content` still backfills", async () => {
    const hist = [];
    relayTopicManager = { loadTopicHistory: () => hist };
    relayStreamWriter = () => {
      hist.push({ role: "assistant", channel: "ai", content: "CONTENT-FIELD REPLY", timestamp: Date.now() });
    };
    relayCurrent = makeStreamedRelay();
    const { ipc } = await registerFresh();
    const out = await send(ipc, { sessionId: "s12", message: "content-field", clientEventId: "b12" });
    expect(out.success).toBe(true);
    expect(out.response).toBe("CONTENT-FIELD REPLY");
    expect(out.backfilledFromTopic).toBe(true);
  });
});
