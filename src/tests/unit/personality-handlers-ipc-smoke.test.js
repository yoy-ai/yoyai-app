/**
 * personality-handlers IPC smoke coverage (P3 — AME C804 ring 25, 2026-11-10)
 *
 * WHY THIS EXISTS
 * C803 ring-24 was dispatched to close this gap and died mid-knife: the executor
 * job went DONE with a lock still marked done:false and nothing on disk. Fresh
 * census (2026-11-10, this ring) re-derived the truth instead of trusting cache:
 *   Layer 1 (a *-ipc-smoke file naming the module) ......... ABSENT
 *   Layer 2 (a test that really calls the registrar) ....... ABSENT
 *   Layer 3 (ipc-critical-smoke.test.js:178-179 minHandlers) PRESENT (11, weak)
 * => assertModuleSmoke("personality-handlers", registrar, baseDeps(), 11) pins a
 *    channel COUNT and nothing else: no test names a single channel, order,
 *    guard, envelope, or error path. This file is that layer.
 *
 * PRODUCTION TRUTH (read off src/ipc/personality-handlers.js, 268 lines, 11089B)
 *   - module.exports is the registrar directly: `function registerPersonalityHandlers(ipcMain, deps)`
 *   - deps: { loadConfig, saveConfig, BrowserWindow, chatroomRelay }
 *   - getRelay = () => deps.chatroomRelay()  — resolved at CALL time, and called
 *     MULTIPLE times per handler (never memoised), so a stateful fake is safe.
 *   - 11 channels, handle-only, in exact source order (see EXPECTED_CHANNELS)
 *   - four internal require() calls, all at CALL time, never at register time:
 *       "../runtime/sdk/context"    _flushSystemPromptCache  (save-personality, in try)
 *       "../runtime/sdk/providers"  clearProviderCache       (save-api-keys, in try)
 *       "../runtime/ollama-bridge"  OllamaBridge             (ollama-status, in try)
 *       "child_process"             spawn                    (ollama-pull, in try)
 *       "os"                        totalmem                 (ollama-status, in try)
 *
 * Contracts pinned here:
 *   - exact 11-channel surface in exact source order, handle-only
 *   - deterministic double-boot (identical channel list AND identical fn text)
 *   - registration is side-effect free (no config I/O, no relay touch, no flush,
 *     no OllamaBridge, no spawn) — everything is lazy at call time
 *   - save-personality: config.personality replaced wholesale; saveConfig result
 *     returned verbatim; relay.config repointed to the SAME config object;
 *     _flushSystemPromptCache called once per save that has a relay
 *   - save-personality aiName WIPE GUARD (2026-09-23 AI-NAME-WIPE): a non-blank,
 *     non-default stored aiName survives an incoming blank/"YOY"/"YOY AI"/
 *     "YOY AI AGENT" payload; an explicit new name still wins; a blank STORED
 *     name is replaceable (guard is prevName-gated, not incoming-gated)
 *   - save-personality payload-safety: undefined personality does not throw
 *     (2026-11-01 P0-hardening — renderer auto-save before DOM ready)
 *   - identityCore: ownerPatch built only from the three present keys, and
 *     updateOwner is NOT called at all when the patch is empty
 *   - save-skills/save-routing/save-advanced-setting all return saveConfig()'s
 *     return value; save-routing is a SPREAD MERGE (not replace) of routing
 *   - save-routing updates relay.config only AFTER a successful saveConfig — a
 *     saveConfig throw therefore leaves relay.config stale (pinned asymmetry)
 *   - save-advanced-setting creates config.advanced when absent and keys by
 *     category; second call merges without wiping the first category
 *   - save-api-keys: priorityList auto-derived "provider:index", skipping keys
 *     without a `key` (an all-keyless payload leaves priorityList UNTOUCHED);
 *     autoFailover defaults true but never flips an existing false
 *   - save-api-keys empty array ZEROES an existing priorityList
 *   - save-api-keys fan-out: clearProviderCache once, yar.updateConfig once,
 *     healthMonitor.updateConfig once, memorySystem.setProviderConfig once with
 *     { apiKeys, primaryProvider }, _skipProviders reset to [], refreshProviders
 *     once — each of the five independently failure-tolerant (hot-reload chain
 *     resilience, 2026-09-18/25)
 *   - load-* channels: existing value returned by identity (SAME reference); all
 *     four defaults pinned exactly (first-install english/kokoro voice, skills,
 *     routing {}, apiKeys [])
 *   - ollama-status: available → models mapped to {name,size,modified} with
 *     modified_at||modified fallback; unavailable → listModels NOT called;
 *     constructor throw → {available:false,error,models:[],ramGb:0}
 *   - ollama-pull: missing/falsy model short-circuits with NO spawn; stdout is
 *     line-buffered across chunk boundaries; pct = round(completed/total*100);
 *     status:"success" → step "installing"; stderr → step "status"; close(0) →
 *     {success:true}; close(non-0) → {success:false,error:"Exit code N"}; the
 *     "error" event resolves the SAME promise with the message; with no window
 *     every send is swallowed but the handler still resolves
 *   - destructuring params that sit OUTSIDE the try (save-advanced-setting,
 *     save-api-keys, ollama-pull) REJECT on an undefined payload; this is pinned
 *     so the asymmetry vs the try-wrapped bodies is never silently "fixed"
 *
 * Determinism: zero disk, zero network, zero spawn, zero electron, zero timers.
 * Module._load is patched strictly inside withStubs() and restored in finally.
 * A process-level unhandledRejection watchdog fails the file on leaks.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { EventEmitter } = require("events");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "personality-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "save-personality",
  "load-personality",
  "save-skills",
  "load-skills",
  "save-routing",
  "load-routing",
  "save-advanced-setting",
  "save-api-keys",
  "load-api-keys",
  "ollama-status",
  "ollama-pull",
];

const PRESERVE_MSG = "[MAIN] save-personality: preserving aiName";

// ── mutable stubs for the module's five internal require() targets ──────────
const sdkContextState = { flushCalls: 0, flushImpl: null };
const sdkContextStub = {
  _flushSystemPromptCache() {
    sdkContextState.flushCalls++;
    if (typeof sdkContextState.flushImpl === "function") return sdkContextState.flushImpl();
    return undefined;
  },
};

const providersState = { clearCalls: 0, clearImpl: null };
const providersStub = {
  clearProviderCache() {
    providersState.clearCalls++;
    if (typeof providersState.clearImpl === "function") return providersState.clearImpl();
    return undefined;
  },
};

const ollamaState = {
  instances: 0,
  lastOpts: null,
  availableImpl: null,
  listModelsImpl: null,
  listModelsCalls: 0,
  ctorImpl: null,
};
class OllamaBridgeStub {
  constructor(opts) {
    ollamaState.instances++;
    ollamaState.lastOpts = opts;
    if (typeof ollamaState.ctorImpl === "function") ollamaState.ctorImpl(opts);
  }
  async isAvailable() {
    if (typeof ollamaState.availableImpl === "function") return ollamaState.availableImpl();
    return { available: false };
  }
  async listModels() {
    ollamaState.listModelsCalls++;
    if (typeof ollamaState.listModelsImpl === "function") return ollamaState.listModelsImpl();
    return [];
  }
}

const spawnState = { calls: [], procFactory: null, impl: null };
function spawnStub(cmd, args, opts) {
  spawnState.calls.push({ cmd, args, opts });
  if (typeof spawnState.impl === "function") return spawnState.impl(cmd, args, opts);
  return spawnState.procFactory();
}

// NOTE: "os" is a Node CORE module — vitest resolves builtins before
// Module._load, so it cannot be stubbed this way (verified: a stub here is
// silently bypassed and the real host RAM leaks into the result). Instead we
// pin the FORMULA by recomputing the same expression from the real module:
// Math.round(os.totalmem() / 1024 ** 3). Relative specifiers below DO go
// through Module._load (verified: OllamaBridge instances/opts hit exactly 1).
const nodeOs = require("os");
const REAL_RAM_GB = Math.round(nodeOs.totalmem() / 1024 ** 3);

const STUB_TABLE = {
  "../runtime/sdk/context": sdkContextStub,
  "../runtime/sdk/providers": providersStub,
  "../runtime/ollama-bridge": { OllamaBridge: OllamaBridgeStub },
  child_process: { spawn: spawnStub },
};

const _realLoad = Module._load;
function withStubs(fn, overrides) {
  const table = Object.assign({}, STUB_TABLE, overrides || {});
  Module._load = function (request, parent, isMain) {
    if (Object.prototype.hasOwnProperty.call(table, request)) {
      const v = table[request];
      if (v instanceof Error) throw v;
      return v;
    }
    return _realLoad.apply(this, arguments);
  };
  try {
    return fn();
  } finally {
    Module._load = _realLoad;
  }
}

// ── mutable fake state for the injected deps ────────────────────────────────
let state;

function makeState() {
  return {
    config: { apiKeys: [], security: { safeMode: false }, advanced: {}, trustedSources: [] },
    loadConfigCalls: 0,
    loadConfigImpl: null,
    saveConfigCalls: [],
    saveConfigImpl: null,
    relay: null,
    window: null,
    logs: [],
  };
}

/** Full fake relay: every sub-system the save-* handlers touch, all recording. */
function makeRelay() {
  return {
    config: { stale: "boot-time" },
    yar: {
      updateConfigCalls: [],
      updateConfigImpl: null,
      updateConfig(cfg) {
        this.updateConfigCalls.push(cfg);
        if (typeof this.updateConfigImpl === "function") return this.updateConfigImpl(cfg);
        return undefined;
      },
    },
    healthMonitor: {
      updateConfigCalls: [],
      updateConfigImpl: null,
      updateConfig(cfg) {
        this.updateConfigCalls.push(cfg);
        if (typeof this.updateConfigImpl === "function") return this.updateConfigImpl(cfg);
        return undefined;
      },
    },
    memorySystem: {
      setProviderConfigCalls: [],
      refreshCalls: [],
      _skipProviders: ["stale-provider"],
      setProviderConfigImpl: null,
      refreshImpl: null,
      setProviderConfig(cfg) {
        this.setProviderConfigCalls.push(cfg);
        if (typeof this.setProviderConfigImpl === "function") return this.setProviderConfigImpl(cfg);
        return undefined;
      },
      refreshProviders(cfg, opts) {
        this.refreshCalls.push({ cfg, opts });
        if (typeof this.refreshImpl === "function") return this.refreshImpl(cfg, opts);
        return true;
      },
    },
  };
}

function deps() {
  return {
    loadConfig() {
      state.loadConfigCalls++;
      if (typeof state.loadConfigImpl === "function") return state.loadConfigImpl();
      return state.config;
    },
    saveConfig(cfg) {
      state.saveConfigCalls.push(cfg);
      if (typeof state.saveConfigImpl === "function") return state.saveConfigImpl(cfg);
      return { success: true };
    },
    BrowserWindow: {
      fromWebContents: () => state.window,
    },
    chatroomRelay: () => state.relay,
  };
}

// [L115 Shape-A fold] recording ipcMain double = ipc-fixture owner
// (../helpers/ipc-fixture.js). Local wrap keeps ONLY what is genuinely local:
// withStubs() around owner call(), so the handler's synchronous prefix still
// runs inside the stub table (call-time require()s of sdk/context,
// sdk/providers, ollama-bridge, child_process stay stubbed). Equivalences:
// owner call() is async ⇒ sync+async throws both arrive as rejections (the
// always-Promise idiom for the 9 sync handlers is preserved); its event is
// { sender: {} } where the old local copy passed { sender: { id: 1 } } —
// deps' fake BrowserWindow.fromWebContents ignores the sender and production
// only passes it through (src/ipc/personality-handlers.js L218); the dropped
// removeHandler/removeAllListeners no-ops were never called by the
// register-only registrar.
const { makeIpc, call: _ownerCall } = require("../helpers/ipc-fixture.js");

const registerPersonalityHandlers = require(MODULE_PATH);
// [Debt 31.1] real pending-sdk-config module (logger-free → no stub needed).
const pscState = require("../../chatroom/pending-sdk-config");

function boot() {
  const ipc = makeIpc();
  withStubs(() => registerPersonalityHandlers(ipc, deps()));
  return ipc;
}

/** Owner call() inside withStubs() — see fold note above for equivalences. */
function call(ipc, channel, arg) {
  return withStubs(() => _ownerCall(ipc, channel, arg));
}

/** A drivable fake child_process handle for ollama-pull. */
function makeProc() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return proc;
}

function progressSink() {
  const sends = [];
  state.window = { webContents: { send: (ch, d) => sends.push({ ch, d }) } };
  return sends;
}

const unhandled = [];
const _realConsoleLog = console.log;
// [p35 console-sweep] runtime/logger writes to process.stdout/stderr directly, so a
// console.log spy never sees it. Shim the logger module itself (same instance the
// handlers require) so log-trail assertions stay at FULL strength.
const __p35LoggerShim = require("../../runtime/logger.js");
const __p35LoggerReal = {
  debug: __p35LoggerShim.debug,
  info: __p35LoggerShim.info,
  warn: __p35LoggerShim.warn,
  error: __p35LoggerShim.error,
};

beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
  console.log = (...args) => {
    if (state) state.logs.push(args.join(" "));
  };
  for (const lvl of ["debug", "info", "warn", "error"]) {
    __p35LoggerShim[lvl] = (...args) => {
      if (state) state.logs.push(args.join(" "));
    };
  }
});

afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _realLoad;
  console.log = _realConsoleLog;
  Object.assign(__p35LoggerShim, __p35LoggerReal);
  if (unhandled.length) throw new Error("unhandled rejections: " + unhandled.length);
});

beforeEach(() => {
  state = makeState();
  sdkContextState.flushCalls = 0;
  sdkContextState.flushImpl = null;
  providersState.clearCalls = 0;
  providersState.clearImpl = null;
  pscState._resetPendingSdkConfig(); // [Debt 31.1]
  ollamaState.instances = 0;
  ollamaState.lastOpts = null;
  ollamaState.availableImpl = null;
  ollamaState.listModelsImpl = null;
  ollamaState.listModelsCalls = 0;
  ollamaState.ctorImpl = null;
  spawnState.calls.length = 0;
  spawnState.procFactory = () => makeProc();
  spawnState.impl = null;
});

// ═══════════════════════════════════════════════════════════════════════════
describe("G: personality-handlers registration contract", () => {
  test("G1 exact 11-channel surface in source order, handle-only", () => {
    const ipc = boot();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only: no ipcMain.on anywhere
    for (const h of ipc.handles) expect(typeof h.fn).toBe("function");
  });

  test("G2 no dupes, no extras (set identity)", () => {
    const ipc = boot();
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(11);
  });

  test("G3 deterministic double-boot: two fresh ipcMain -> identical surface + fn text", () => {
    const a = boot();
    const b = boot();
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.handles.map((h) => h.fn.toString())).toEqual(b.handles.map((h) => h.fn.toString()));
  });

  test("G4 minimal-deps boot safety: registrar(ipc, {loadConfig,saveConfig,BrowserWindow}) never throws", () => {
    // chatroomRelay is absent here — it is only touched at CALL time, so a
    // register-time crash would mean the module resolved the relay eagerly.
    const ipc = makeIpc();
    const bare = { loadConfig: () => state.config, saveConfig: () => ({ success: true }), BrowserWindow: {} };
    expect(() => withStubs(() => registerPersonalityHandlers(ipc, bare))).not.toThrow();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
  });

  test("G5 registration is side-effect free: no config I/O, no relay, no flush, no bridge, no spawn", () => {
    boot();
    expect(state.loadConfigCalls).toBe(0);
    expect(state.saveConfigCalls).toEqual([]);
    expect(sdkContextState.flushCalls).toBe(0);
    expect(providersState.clearCalls).toBe(0);
    expect(ollamaState.instances).toBe(0);
    expect(spawnState.calls).toEqual([]);
  });

  test("G6 module export is the registrar function itself (not {register})", () => {
    expect(typeof registerPersonalityHandlers).toBe("function");
    expect(registerPersonalityHandlers.length).toBe(2); // (ipcMain, deps)
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("P: save-personality", () => {
  test("P1 happy: replaces config.personality, returns saveConfig result verbatim, repoints relay.config", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    const saved = { success: true, marker: "from-saveConfig" };
    state.saveConfigImpl = () => saved;

    const payload = { aiName: "Hugo", langPrimary: "zh-HK", voice: "kokoro::af_bella" };
    const res = await call(ipc, "save-personality", payload);

    expect(res).toBe(saved); // identity, not a copy
    expect(state.config.personality).toEqual(payload);
    expect(state.saveConfigCalls).toEqual([state.config]);
    expect(state.relay.config).toBe(state.config); // SAME object, not a clone
    expect(sdkContextState.flushCalls).toBe(1); // SDK prompt cache flushed
  });

  test("P2 aiName WIPE GUARD: blank/default incoming never overwrites a real stored name", async () => {
    const ipc = boot();
    state.relay = makeRelay();

    for (const incoming of ["", "   ", "YOY", "YOY AI", "YOY AI AGENT"]) {
      state.config.personality = { aiName: "Hugo" };
      state.logs.length = 0;
      await call(ipc, "save-personality", { aiName: incoming, langPrimary: "en" });
      expect(state.config.personality.aiName).toBe("Hugo");
      expect(state.logs.some((l) => l.includes(PRESERVE_MSG))).toBe(true);
    }
  });

  test("P3 aiName guard is prevName-gated: an EXPLICIT new name still wins", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.personality = { aiName: "Hugo" };

    await call(ipc, "save-personality", { aiName: "Amelia" });
    expect(state.config.personality.aiName).toBe("Amelia");
    expect(state.logs.some((l) => l.includes(PRESERVE_MSG))).toBe(false);
  });

  test("P4 aiName guard does not fire when the STORED name is itself a blank default", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.personality = { aiName: "YOY" };

    await call(ipc, "save-personality", { aiName: "" });
    expect(state.config.personality.aiName).toBe(""); // replaceable, guard skipped
  });

  test("P5 undefined personality payload does not throw (2026-11-01 P0-hardening)", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.relay.memorySystem.identityCore = {
      updateOwner: () => {
        throw new Error("must not be called");
      },
    };

    await expect(call(ipc, "save-personality", undefined)).resolves.toEqual({ success: true });
    expect(state.config.personality).toBeUndefined();
  });

  test("P6 identityCore sync: ownerPatch carries only the three present keys, updateOwner once", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    const patches = [];
    state.relay.memorySystem.identityCore = { updateOwner: (p) => patches.push(p) };

    await call(ipc, "save-personality", {
      aiName: "Hugo",
      userCallMe: "Boss",
      userCity: "Hong Kong",
      userCountry: "HK",
    });
    expect(patches).toEqual([{ preferredAddress: "Boss", city: "Hong Kong", country: "HK" }]);
  });

  test("P7 identityCore sync: empty ownerPatch -> updateOwner NOT called at all", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    let called = 0;
    state.relay.memorySystem.identityCore = { updateOwner: () => called++ };

    await call(ipc, "save-personality", { aiName: "Hugo" });
    expect(called).toBe(0);
  });

  test("P8 no relay: save still persists and does NOT flush the SDK cache", async () => {
    const ipc = boot();
    state.relay = null;

    await call(ipc, "save-personality", { aiName: "Hugo" });
    expect(state.config.personality).toEqual({ aiName: "Hugo" });
    expect(sdkContextState.flushCalls).toBe(0);
  });

  test("P9 error path: saveConfig throw rejects and leaves relay.config untouched", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.relay.config = { original: true };
    state.saveConfigImpl = () => {
      throw new Error("EACCES: config.json");
    };

    await expect(call(ipc, "save-personality", { aiName: "Hugo" })).rejects.toThrow(/EACCES/);
    expect(state.relay.config).toEqual({ original: true });
    expect(sdkContextState.flushCalls).toBe(0); // never reached
  });

  test("P10 flush failure is swallowed (relay still updated, handler still resolves)", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    sdkContextState.flushImpl = () => {
      throw new Error("ctx boom");
    };

    await expect(call(ipc, "save-personality", { aiName: "Hugo" })).resolves.toEqual({ success: true });
    expect(state.relay.config).toBe(state.config);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("L: load-personality", () => {
  test("L1 returns the stored personality by identity", async () => {
    const ipc = boot();
    const stored = { aiName: "Hugo", langPrimary: "zh-HK" };
    state.config.personality = stored;

    expect(await call(ipc, "load-personality")).toBe(stored);
  });

  test("L2 first-install defaults are pinned exactly (english / kokoro bella)", async () => {
    const ipc = boot();
    delete state.config.personality;

    expect(await call(ipc, "load-personality")).toEqual({
      langPrimary: "en",
      responseLang: "en",
      responseLangMode: "auto",
      voice: "kokoro::af_bella",
      gender: "neutral",
      style: "concise",
      language: "en",
      customInstructions: "",
    });
  });

  test("L3 error path: loadConfig throw rejects (no try wrapper on this channel)", async () => {
    const ipc = boot();
    state.loadConfigImpl = () => {
      throw new Error("config store unavailable");
    };

    await expect(call(ipc, "load-personality")).rejects.toThrow(/config store unavailable/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("S: save-skills / load-skills", () => {
  test("S1 save-skills writes config.skills and returns saveConfig result", async () => {
    const ipc = boot();
    const saved = { success: true, tag: "skills" };
    state.saveConfigImpl = () => saved;

    const res = await call(ipc, "save-skills", { websearch: false, weather: true });
    expect(res).toBe(saved);
    expect(state.config.skills).toEqual({ websearch: false, weather: true });
  });

  test("S2 load-skills returns stored skills by identity", async () => {
    const ipc = boot();
    const stored = { websearch: false, webfetch: false, translate: true, weather: true };
    state.config.skills = stored;

    expect(await call(ipc, "load-skills")).toBe(stored);
  });

  test("S3 load-skills defaults pinned; S4 error path: saveConfig throw rejects", async () => {
    const ipc = boot();
    delete state.config.skills;
    expect(await call(ipc, "load-skills")).toEqual({
      websearch: true,
      webfetch: true,
      translate: false,
      weather: false,
    });

    state.saveConfigImpl = () => {
      throw new Error("ENOSPC");
    };
    await expect(call(ipc, "save-skills", { websearch: true })).rejects.toThrow(/ENOSPC/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("R: save-routing / load-routing", () => {
  test("R1 save-routing SPREAD-MERGES into existing routing (does not replace)", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.routing = { priorityList: ["openai:0"], autoFailover: false };

    await call(ipc, "save-routing", { autoFailover: true });

    expect(state.config.routing).toEqual({ priorityList: ["openai:0"], autoFailover: true });
    expect(state.relay.config).toBe(state.config);
  });

  test("R2 save-routing creates config.routing when absent", async () => {
    const ipc = boot();
    delete state.config.routing;

    await call(ipc, "save-routing", { model: "gpt-x" });
    expect(state.config.routing).toEqual({ model: "gpt-x" });
  });

  test("R3 error path: saveConfig throw rejects and relay.config stays stale", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.relay.config = { stale: true };
    state.saveConfigImpl = () => {
      throw new Error("EROFS");
    };

    await expect(call(ipc, "save-routing", { a: 1 })).rejects.toThrow(/EROFS/);
    expect(state.relay.config).toEqual({ stale: true });
  });

  test("R4 load-routing returns stored routing by identity, {} when absent", async () => {
    const ipc = boot();
    const stored = { priorityList: ["a:0"] };
    state.config.routing = stored;
    expect(await call(ipc, "load-routing")).toBe(stored);

    delete state.config.routing;
    expect(await call(ipc, "load-routing")).toEqual({});
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("A: save-advanced-setting", () => {
  test("A1 creates config.advanced when absent, keys by category, hot-reloads yar", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    delete state.config.advanced;

    const setting = { voice: "kokoro::af_bella", speed: 1.1 };
    const res = await call(ipc, "save-advanced-setting", { category: "speech", setting });

    expect(res).toEqual({ success: true });
    expect(state.config.advanced).toEqual({ speech: setting });
    expect(state.relay.yar.updateConfigCalls).toEqual([state.config]);
    expect(state.relay.config).toBe(state.config);
  });

  test("A2 second category merges without wiping the first", async () => {
    const ipc = boot();
    state.relay = makeRelay();

    await call(ipc, "save-advanced-setting", { category: "speech", setting: { voice: "a" } });
    await call(ipc, "save-advanced-setting", { category: "ui", setting: { theme: "dark" } });

    expect(state.config.advanced).toEqual({ speech: { voice: "a" }, ui: { theme: "dark" } });
  });

  test("A3 yar.updateConfig throw PROPAGATES (no try/catch here, unlike save-api-keys)", async () => {
    // Pinned production asymmetry, verified against source L111-125: the
    // advanced-setting channel calls yar.updateConfig BARE — save-api-keys
    // wraps its equivalent call in try/catch, this one does not. So a
    // hot-reload failure surfaces to the renderer even though the setting was
    // already persisted. Pinned as-is so a later "cleanup" cannot silently
    // change the failure mode without a red test.
    const ipc = boot();
    state.relay = makeRelay();
    state.relay.yar.updateConfigImpl = () => {
      throw new Error("yar boom");
    };

    await expect(call(ipc, "save-advanced-setting", { category: "speech", setting: { v: 1 } })).rejects.toThrow(
      /yar boom/,
    );
    expect(state.config.advanced.speech).toEqual({ v: 1 }); // persisted BEFORE the throw
    expect(state.saveConfigCalls).toHaveLength(1);
  });

  test("A4 error path: undefined payload rejects (destructure sits OUTSIDE the try)", async () => {
    const ipc = boot();
    await expect(call(ipc, "save-advanced-setting", undefined)).rejects.toThrow(TypeError);
    expect(state.saveConfigCalls).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("K: save-api-keys / load-api-keys", () => {
  test("K1 happy: writes keys, auto-derives provider:index priorityList, default failover true", async () => {
    const ipc = boot();
    state.relay = makeRelay();

    await call(ipc, "save-api-keys", {
      keys: [
        { provider: "openai", key: "sk-1" },
        { provider: "anthropic", key: "sk-2" },
      ],
    });

    expect(state.config.apiKeys).toHaveLength(2);
    expect(state.config.routing.priorityList).toEqual(["openai:0", "anthropic:1"]);
    expect(state.config.routing.autoFailover).toBe(true);
  });

  test("K2 autoFailover never flips an existing false to true", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.routing = { autoFailover: false };

    await call(ipc, "save-api-keys", { keys: [{ provider: "openai", key: "k" }] });
    expect(state.config.routing.autoFailover).toBe(false);
  });

  test("K3 keys without a `key` are filtered; an all-keyless payload leaves priorityList UNTOUCHED", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.routing = { priorityList: ["openai:0"] };

    await call(ipc, "save-api-keys", { keys: [{ provider: "openai" }, { key: "" }] });
    expect(state.config.routing.priorityList).toEqual(["openai:0"]); // pre-existing value preserved
  });

  test("K4 empty array ZEROES an existing priorityList", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.routing = { priorityList: ["openai:0"] };

    await call(ipc, "save-api-keys", { keys: [] });
    expect(state.config.routing.priorityList).toEqual([]);
  });

  test("K5 fan-out: provider cache + yar + healthMonitor + memorySystem all re-synced once", async () => {
    const ipc = boot();
    state.relay = makeRelay();

    await call(ipc, "save-api-keys", { keys: [{ provider: "openai", key: "k" }] });

    expect(providersState.clearCalls).toBe(1);
    expect(state.relay.yar.updateConfigCalls).toEqual([state.config]);
    expect(state.relay.healthMonitor.updateConfigCalls).toEqual([state.config]);
    expect(state.relay.memorySystem.setProviderConfigCalls).toEqual([
      { apiKeys: state.config.apiKeys, primaryProvider: null },
    ]);
    expect(state.relay.memorySystem._skipProviders).toEqual([]); // un-skipped on key change
    expect(state.relay.memorySystem.refreshCalls).toHaveLength(1);
    expect(state.relay.memorySystem.refreshCalls[0].opts).toEqual({ skipProviderIds: [] });
  });

  test("K6 internal chain re-resolve propagates primaryProvider", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    state.config.primaryProvider = "anthropic";

    await call(ipc, "save-api-keys", { keys: [{ provider: "anthropic", key: "k" }] });
    expect(state.relay.memorySystem.setProviderConfigCalls[0].primaryProvider).toBe("anthropic");
  });

  test("K7 each of the five hot-reload steps is independently failure-tolerant", async () => {
    const ipc = boot();
    state.relay = makeRelay();
    providersState.clearImpl = () => {
      throw new Error("providers boom");
    };
    state.relay.yar.updateConfigImpl = () => {
      throw new Error("yar boom");
    };
    state.relay.healthMonitor.updateConfigImpl = () => {
      throw new Error("health boom");
    };
    state.relay.memorySystem.setProviderConfigImpl = () => {
      throw new Error("mem boom");
    };

    await expect(call(ipc, "save-api-keys", { keys: [{ provider: "openai", key: "k" }] })).resolves.toEqual({
      success: true,
    });
    expect(state.config.apiKeys).toHaveLength(1); // config still persisted
    // [re-pin 2026-11-14] The three steps now run through the file's single
    // `safely(label, fn)` owner, which warns `[Personality] <label> skipped:
    // <reason>`. The old assertions pinned the previous inline wording
    // ("<label> failed"), which no longer exists anywhere in the product — the
    // tolerance behaviour is intact and, if anything, stronger (one owner).
    expect(state.logs.some((l) => l.includes("SDK agent hot-reload skipped"))).toBe(true);
    expect(state.logs.some((l) => l.includes("Health monitor sync skipped"))).toBe(true);
    expect(state.logs.some((l) => l.includes("Internal chain re-resolve skipped"))).toBe(true);
  });

  test("K8 no relay: persists keys without touching any sub-system", async () => {
    const ipc = boot();
    state.relay = null;

    await expect(call(ipc, "save-api-keys", { keys: [{ provider: "openai", key: "k" }] })).resolves.toEqual({
      success: true,
    });
    expect(state.config.apiKeys).toHaveLength(1);
    expect(providersState.clearCalls).toBe(0);
    // [Debt 31.1] no-relay save is no longer a dead end: config queued for
    // the relay-init consumer + one bounded warn (was: total silence).
    expect(pscState.hasPendingSdkConfig()).toBe(true);
    expect(state.logs.some((l) => l.includes("queued for hot-reload"))).toBe(true);
  });

  test("K9 error path: undefined payload rejects (destructure sits OUTSIDE the try)", async () => {
    const ipc = boot();
    await expect(call(ipc, "save-api-keys", undefined)).rejects.toThrow(TypeError);
    expect(state.saveConfigCalls).toEqual([]);
  });

  test("K10 load-api-keys returns stored array by identity, [] when absent", async () => {
    const ipc = boot();
    const stored = [{ provider: "openai", key: "k" }];
    state.config.apiKeys = stored;
    expect(await call(ipc, "load-api-keys")).toBe(stored);

    delete state.config.apiKeys;
    expect(await call(ipc, "load-api-keys")).toEqual([]);
  });

  // [Debt 31.1 2026-11-22] Acceptance (i): a key saved while the relay/agent
  // is not yet live is APPLIED to the agent the moment it appears. The
  // consumer half lives in relay-init-wiring (apply at init); here we pin the
  // producer half + the module seam it feeds.
  test("K11 no-relay save queues pending config; live relay save does not", async () => {
    const ipc = boot();
    state.relay = null;
    await call(ipc, "save-api-keys", { keys: [{ provider: "openai", key: "k" }] });
    expect(pscState.hasPendingSdkConfig()).toBe(true);
    const fake = { got: null, updateConfig(cfg) { this.got = cfg; } };
    const taken = pscState.takeAndApplyPendingSdkConfig(fake);
    expect(taken.applied).toBe(true);
    expect(fake.got.apiKeys).toEqual([{ provider: "openai", key: "k" }]);
    expect(pscState.hasPendingSdkConfig()).toBe(false);

    state.relay = makeRelay(); // live path: relay + yar present
    await call(ipc, "save-api-keys", { keys: [{ provider: "google", key: "g" }] });
    expect(pscState.hasPendingSdkConfig()).toBe(false); // live path untouched
    expect(state.relay.yar.updateConfigCalls).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("O: ollama-status", () => {
  test("O1 available: models mapped to {name,size,modified} with modified_at||modified fallback", async () => {
    const ipc = boot();
    ollamaState.availableImpl = async () => ({ available: true, version: "0.5.1" });
    ollamaState.listModelsImpl = async () => [
      { name: "llama3", size: 111, modified_at: "2026-01-01T00:00:00Z" },
      { name: "qwen2", size: 222, modified: "2026-02-02T00:00:00Z" },
      { name: "tiny", size: 333 },
    ];

    const r = await call(ipc, "ollama-status");

    expect(ollamaState.instances).toBe(1);
    expect(ollamaState.lastOpts).toEqual({ host: "http://127.0.0.1:11434" });
    expect(r).toEqual({
      available: true,
      version: "0.5.1",
      models: [
        { name: "llama3", size: 111, modified: "2026-01-01T00:00:00Z" },
        { name: "qwen2", size: 222, modified: "2026-02-02T00:00:00Z" },
        { name: "tiny", size: 333, modified: undefined },
      ],
      ramGb: REAL_RAM_GB,
    });
  });

  test("O2 unavailable: listModels NOT called, version null, empty models", async () => {
    const ipc = boot();
    ollamaState.availableImpl = async () => ({ available: false });

    const r = await call(ipc, "ollama-status");
    expect(r).toEqual({ available: false, version: null, models: [], ramGb: REAL_RAM_GB });
    expect(ollamaState.listModelsCalls).toBe(0);
  });

  test("O3 error path: constructor throw -> {available:false,error,models:[],ramGb:0}", async () => {
    const ipc = boot();
    ollamaState.ctorImpl = () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
    };

    const r = await call(ipc, "ollama-status");
    expect(r).toEqual({
      available: false,
      error: "connect ECONNREFUSED 127.0.0.1:11434",
      models: [],
      ramGb: 0,
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("U: ollama-pull", () => {
  test("U1 missing model short-circuits with NO spawn", async () => {
    const ipc = boot();
    progressSink();

    expect(await call(ipc, "ollama-pull", { model: "" })).toEqual({
      success: false,
      error: "No model specified",
    });
    expect(await call(ipc, "ollama-pull", {})).toEqual({
      success: false,
      error: "No model specified",
    });
    expect(spawnState.calls).toEqual([]);
  });

  test("U2 happy: spawn args, line-buffered progress, installing + done envelope", async () => {
    const ipc = boot();
    const sends = progressSink();
    let proc;
    spawnState.procFactory = () => (proc = makeProc());

    const pending = call(ipc, "ollama-pull", { model: "llama3" });
    expect(spawnState.calls[0].cmd).toBe("ollama");
    expect(spawnState.calls[0].args).toEqual(["pull", "llama3"]);
    expect(spawnState.calls[0].opts).toMatchObject({ windowsHide: true, timeout: 600000 });

    // partial line must NOT be parsed yet (buffer discipline)
    proc.stdout.emit("data", Buffer.from('{"total":100,"completed":4'));
    expect(sends).toHaveLength(0);

    // completing the line parses it
    proc.stdout.emit("data", Buffer.from('0}\n{"status":"success"}\n'));
    proc.emit("close", 0);

    await expect(pending).resolves.toEqual({ success: true, model: "llama3" });
    expect(sends[0].ch).toBe("ollama-pull-progress");
    expect(sends[0].d).toMatchObject({ step: "downloading", model: "llama3", pct: 40, completed: 40, total: 100 });
    expect(sends.some((s) => s.d.step === "installing")).toBe(true);
    expect(sends[sends.length - 1].d).toMatchObject({ step: "done", model: "llama3", code: 0 });
  });

  test("U3 stderr is forwarded as step 'status'", async () => {
    const ipc = boot();
    const sends = progressSink();
    let proc;
    spawnState.procFactory = () => (proc = makeProc());

    const pending = call(ipc, "ollama-pull", { model: "llama3" });
    proc.stderr.emit("data", Buffer.from("pulling manifest\n"));
    proc.emit("close", 0);
    await pending;

    expect(sends[0].d).toEqual({ step: "status", model: "llama3", status: "pulling manifest" });
  });

  test("U4 error path: non-zero exit -> {success:false,'Exit code N'} + step 'error'", async () => {
    const ipc = boot();
    const sends = progressSink();
    let proc;
    spawnState.procFactory = () => (proc = makeProc());

    const pending = call(ipc, "ollama-pull", { model: "ghost:1b" });
    proc.emit("close", 2);

    await expect(pending).resolves.toEqual({ success: false, error: "Exit code 2" });
    expect(sends[sends.length - 1].d).toMatchObject({ step: "error", code: 2 });
  });

  test("U5 error path: spawn 'error' event resolves the same promise with e.message", async () => {
    const ipc = boot();
    progressSink();
    let proc;
    spawnState.procFactory = () => (proc = makeProc());

    const pending = call(ipc, "ollama-pull", { model: "llama3" });
    proc.emit("error", new Error("spawn ollama ENOENT"));

    await expect(pending).resolves.toEqual({ success: false, error: "spawn ollama ENOENT" });
  });

  test("U6 no window: every progress send is swallowed, handler still resolves", async () => {
    const ipc = boot();
    state.window = null; // BrowserWindow.fromWebContents -> null
    let proc;
    spawnState.procFactory = () => (proc = makeProc());

    const pending = call(ipc, "ollama-pull", { model: "llama3" });
    expect(() => proc.stdout.emit("data", Buffer.from('{"total":10,"completed":5}\n'))).not.toThrow();
    expect(() => proc.stderr.emit("data", Buffer.from("noise\n"))).not.toThrow();
    proc.emit("close", 0);

    await expect(pending).resolves.toEqual({ success: true, model: "llama3" });
  });

  test("U7 error path: undefined payload rejects (destructure sits OUTSIDE the try)", async () => {
    const ipc = boot();
    await expect(call(ipc, "ollama-pull", undefined)).rejects.toThrow(TypeError);
    expect(spawnState.calls).toEqual([]);
  });
});
