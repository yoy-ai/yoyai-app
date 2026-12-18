/**
 * P3 IPC smoke — tts-stt-utility-handlers (C792 ring 14)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/tts-stt-utility-handlers.js and drives the REAL
 * register(ipcMain, deps) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C792 census 2026-11-09 19:56, real disk bytes):
 *   src/ipc/tts-stt-utility-handlers.js — sha256:1e7ef19d2549 / 153 lines /
 *   3 direct ipcMain.handle (tts:piper-speak, tts:detect-lang,
 *   stt:transcribe-local) + 1 delegated registration (fetch-og via
 *   require("./fetch-og-handler.js").register(ipcMain)) / 0 ipcMain.on.
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (ls src/tests/unit | grep ipc-smoke: 26 files, none for tts-stt-utility)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. Every test hit
 *        is source-text only: stt-hallucination-r4/r5, d39-stt-third-strike,
 *        p25-u04/u05 fs.readFileSync the module (needle pins); zero
 *        require()+register invocations (grep 'register' in r4/u04/u05 => 0).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — grep
 *        'tts-stt-utility' in ipc-critical-smoke.test.js => 0 hits.
 *   => TRUE-ZERO on all three layers. Fresh C792 census found FOUR true-zeros
 *   after C791 believed the set exhausted (L1 lesson, third occurrence):
 *   tts-stt-utility-handlers 3ch/sha256:1e7ef19d2549 (this knife — leads on channels),
 *   browser-sensor-handlers 2ch/sha256:42fbac2307cf (p28/p29 touch _internals + source-text
 *   only), qa-nerve-zone-registration 2ch/sha256:6ef6194d4be3 (r74/r87 readFileSync only),
 *   media-convert-handler 1ch/sha256:062ba40bbe90 (d38:79 registers ffmpeg-handlers, NOT
 *   media-convert; ffmpeg-smoke header note is about argv shape).
 *   Not candidates (L2-covered by REAL register calls, verified):
 *   security-config 15ch (personality-security-save-immediate.test.js:22),
 *   workspace-handlers 6ch (p3-workspace-handlers.test.js:12),
 *   memory-skill 6ch (c773-memory-atomic-writes.test.js:62),
 *   update-handlers 4ch (d43-busy-probe-live-wiring.test.js:119),
 *   fetch-og 1ch (p3-fetch-og-handler.test.js:9).
 *
 * Blast radius: the entire voice surface — every Piper TTS speak call
 * (Route 3 stand-in tier for all non-premium voices), language detection feeding
 * dictation routing, and local Whisper STT (every PTT press) flow through
 * these 3 channels; the fetch-og delegation is the link-preview pipeline.
 * Watched contracts (highest blast radius): empty-text checks fire BEFORE any
 * PyWorker call (piper fail-OPEN {success:true}, detect-lang fail-CLOSED
 * {success:false}), exact worker action payloads + timeouts (piper_tts/20000ms,
 * detect_lang/10000ms), default modelKey stand-in (en_US-lessac-low), verbatim
 * stt:transcribe-local delegation to stt-local-transcribe.localSTT with error
 * propagation, and the fetch-og register delegation receiving the SAME ipcMain.
 * The 8s STT prewarm setTimeout is captured by a stack-scoped stub and NEVER
 * fired — its fs/electron/whisper-server body never executes in tests.
 *
 * Collaborators: deps param { _pyWorkerCall } injected directly;
 * ./ffmpeg-resolver.js, ../runtime/whisper-capability-probe,
 * ./stt-local-transcribe.js and ./fetch-og-handler.js are intercepted via
 * Module._load scoped STRICTLY to requires whose parent is
 * tts-stt-utility-handlers.js (house pattern: p3-ipc-zero-coverage-call-smoke).
 * No disk, no network, no spawn, no real timers, no electron.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "tts-stt-utility-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "tts:piper-speak",
  "tts:detect-lang",
  "stt:transcribe-local",
  "fetch-og", // delegated via require("./fetch-og-handler.js").register(ipcMain)
];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const ffCalls = [];
const deadCalls = [];
const ffmpegResolverMock = {
  resolveFfmpeg: (...a) => {
    ffCalls.push(a);
    return "/fake/ffmpeg";
  },
  markFfmpegDead: (...a) => {
    deadCalls.push(a);
  },
};

const probeCalls = [];
const tuneCalls = [];
const whisperProbeMock = {
  probeWhisperFlags: (...a) => {
    probeCalls.push(a);
    return [];
  },
  u05TuneArgs: (...a) => {
    tuneCalls.push(a);
    return [];
  },
};

const localCalls = [];
let localImpl = async () => ({ ok: true, from: "localSTT" });
const sttLocalMock = {
  localSTT: async (args) => {
    localCalls.push(args);
    return localImpl(args);
  },
};

const ogRegisters = [];
const fetchOgMock = {
  register: (ipcMain) => {
    ogRegisters.push(ipcMain);
    ipcMain.handle("fetch-og", async () => null);
  },
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("tts-stt-utility-handlers.js")) {
    if (request === "./ffmpeg-resolver.js") return ffmpegResolverMock;
    if (request === "../runtime/whisper-capability-probe") return whisperProbeMock;
    if (request === "./stt-local-transcribe.js") return sttLocalMock;
    if (request === "./fetch-og-handler.js") return fetchOgMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { register } = require(MODULE_PATH);

// ── stack-scoped setTimeout stub: capture the module's 8s prewarm timer,
//    never schedule it; every other caller (incl. the test runner) gets the
//    REAL timer so nothing in the harness can stall. ─────────────────────────
const capturedTimers = [];
const _realSetTimeout = global.setTimeout;
global.setTimeout = function (fn, delay, ...rest) {
  const stack = new Error().stack || "";
  if (stack.includes("tts-stt-utility-handlers.js")) {
    const t = { fn, delay, unrefCalled: false, fired: false };
    t.unref = () => {
      t.unrefCalled = true;
    };
    capturedTimers.push(t);
    return t;
  }
  return _realSetTimeout.call(global, fn, delay, ...rest);
};

const workerCalls = [];
const deps = (overrides) => {
  return Object.assign(
    {
      _pyWorkerCall: async (payload, timeout) => {
        workerCalls.push({ payload, timeout });
        return { success: true, spoken: true };
      },
    },
    overrides,
  );
};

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
  ffCalls.length = 0;
  deadCalls.length = 0;
  probeCalls.length = 0;
  tuneCalls.length = 0;
  localCalls.length = 0;
  ogRegisters.length = 0;
  workerCalls.length = 0;
  capturedTimers.length = 0;
  localImpl = async () => ({ ok: true, from: "localSTT" });
});

// ═══════════════ G-tests: registration surface ═══════════════

describe("G: tts-stt-utility-handlers registration contract", () => {
  test("G1 registers exactly the 4 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    register(ipc, deps());
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 4)", () => {
    const ipc = makeIpc();
    register(ipc, deps());
    expect(ipc.handles).toHaveLength(4);
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(4);
  });

  test("G3 deterministic — two fresh ipcMain give identical registration", () => {
    const a = makeIpc();
    const b = makeIpc();
    register(a, deps());
    register(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
  });

  test("G4 inert-deps boot safety — registration touches zero collaborators", () => {
    const ipc = makeIpc();
    expect(() => register(ipc, {})).not.toThrow();
    expect(ipc.handles).toHaveLength(4); // fetch-og delegation still lands
    expect(ffCalls).toHaveLength(0); // ffmpeg-resolver never probed
    expect(probeCalls).toHaveLength(0); // whisper capability probe never runs
    expect(localCalls).toHaveLength(0); // localSTT never invoked
    expect(workerCalls).toHaveLength(0); // no PyWorker traffic at boot
  });
});

// ═══════════════ B-tests: behaviour contracts (intercepted deps only) ═══════

describe("B: tts-stt-utility-handlers behaviour contracts", () => {
  test("B1 tts:piper-speak empty-text check fail-OPEN before any PyWorker call", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    await expect(call(ipc, "tts:piper-speak", { text: "   " })).resolves.toEqual({ success: true });
    await expect(call(ipc, "tts:piper-speak", {})).resolves.toEqual({ success: true });
    expect(workerCalls).toHaveLength(0);
  });

  test("B2 tts:piper-speak happy path — exact piper_tts payload, default modelKey, 20000ms", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    const out = await call(ipc, "tts:piper-speak", { text: "hello world" });
    expect(out).toEqual({ success: true, spoken: true });
    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0]).toEqual({
      payload: { action: "piper_tts", text: "hello world", modelKey: "en_US-lessac-low" },
      timeout: 20000,
    });
  });

  test("B3 tts:piper-speak explicit modelKey passes through verbatim", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    await call(ipc, "tts:piper-speak", { text: "你好", modelKey: "zh_HK-yoy-high" });
    expect(workerCalls[0].payload.modelKey).toBe("zh_HK-yoy-high");
    expect(workerCalls[0].timeout).toBe(20000);
  });

  test("B4 tts:piper-speak worker failure rejects with the original error (no envelope swallowing)", async () => {
    const ipc = makeIpc();
    register(
      ipc,
      deps({
        _pyWorkerCall: async () => {
          throw new Error("piper-boom");
        },
      }),
    );
    await expect(call(ipc, "tts:piper-speak", { text: "x" })).rejects.toThrow("piper-boom");
  });

  test("B5 tts:detect-lang empty-text check fail-CLOSED before any PyWorker call", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    await expect(call(ipc, "tts:detect-lang", { text: "" })).resolves.toEqual({ success: false });
    await expect(call(ipc, "tts:detect-lang", {})).resolves.toEqual({ success: false });
    expect(workerCalls).toHaveLength(0);
  });

  test("B6 tts:detect-lang happy path — exact detect_lang payload, 10000ms", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    const out = await call(ipc, "tts:detect-lang", { text: "guten tag" });
    expect(out).toEqual({ success: true, spoken: true });
    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0]).toEqual({
      payload: { action: "detect_lang", text: "guten tag" },
      timeout: 10000,
    });
  });

  test("B7 stt:transcribe-local delegates args verbatim to localSTT and passes the result through", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    const out = await call(ipc, "stt:transcribe-local", { wavPath: "/tmp/a.wav", lang: "yue" });
    expect(out).toEqual({ ok: true, from: "localSTT" });
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0]).toEqual({ wavPath: "/tmp/a.wav", lang: "yue" });
  });

  test("B8 stt:transcribe-local propagates localSTT failures unchanged", async () => {
    const ipc = makeIpc();
    register(ipc, deps());
    localImpl = async () => {
      throw new Error("stt-boom");
    };
    await expect(call(ipc, "stt:transcribe-local", { wavPath: "/tmp/b.wav" })).rejects.toThrow("stt-boom");
  });

  test("B9 fetch-og delegation — inner register receives the SAME ipcMain, lands as the 4th handle", () => {
    const ipc = makeIpc();
    register(ipc, deps());
    expect(ogRegisters).toHaveLength(1);
    expect(ogRegisters[0]).toBe(ipc); // same instance — no private bus
    expect(ipc.handles[3].ch).toBe("fetch-og");
  });

  test("B10 STT prewarm: one 8s timer armed with unref(), body NEVER fired (zero fs/electron/spawn)", () => {
    const ipc = makeIpc();
    register(ipc, deps());
    expect(capturedTimers).toHaveLength(1);
    expect(capturedTimers[0].delay).toBe(8000);
    expect(capturedTimers[0].unrefCalled).toBe(true);
    expect(capturedTimers[0].fired).toBe(false);
    expect(typeof capturedTimers[0].fn).toBe("function");
    // check did not run => none of the prewarm's collaborators were touched
    expect(ffCalls).toHaveLength(0);
    expect(probeCalls).toHaveLength(0);
    expect(localCalls).toHaveLength(0);
  });
});
