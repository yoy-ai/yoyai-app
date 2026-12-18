// ai-engine-handlers-ipc-smoke.test.js — [2026-11-10] P3 IPC smoke (AME C809 ring30)
//
// WHY THIS EXISTS — channel-level census, disk-verified 2026-11-10:
//   src/ipc/ai-engine-handlers.js = 9,784B, 16 ipcMain.handle, 0 ipcMain.on.
//   Coverage BEFORE this file:
//     * ipc-critical-smoke.test.js:162 -> assertModuleSmoke(...,16) = COUNT-ONLY
//       (register no-throw + keys.length>=16 + fn({},{}) no-throw). Not behaviour.
//     * ai-engine-key-handlers.test.js -> really requires the module, but drives
//       only 2 channels (ai-engine-test-keys, ai-engine-health) as a
//       ciphertext/path regression guard. 14 channels = zero behaviour.
//     * r126-startup-ipc-band-split / w310-revoke-button -> source TEXT only.
//   Literal channel mentions across src/tests/ before this file: 13 of 16 = 0.
//
// WHAT THIS GUARDS (outside contract only — no internals):
//   1. Registration census: exactly the 16 known channels; the two
//      removeHandler() double-register guards (set-ai-enabled, gateway-health).
//   2. Kill switch: config honoured once then memoised; non-boolean ignored;
//      password gate; value NOT coerced.
//   3. deps.yoyLinkHandler read LIVE per invoke (2026-09-15 snapshot-freeze fix —
//      destructuring at register time made every yoy-link-* call say "Not initialized").
//   4. swallow-vs-propagate asymmetry: yoy-link-disconnect/remove-device PROPAGATE
//      (no try/catch); revoke-invites + every QR path SWALLOW into an envelope.
//   5. Envelope shapes per channel + optional qrcode dependency degradation.
const path = require("path");
const Module = require("module");
// vitest globals are enabled project-wide (vitest.config globals:true)

const SRC = path.resolve(__dirname, "../../..");
const MODULE_PATH = path.join(SRC, "src/ipc/ai-engine-handlers.js");

// --- qrcode interception, scoped to the production module only (house pattern) ---
// fs/os/crypto stay REAL; only this one collaborator is stubbed, and only for
// require() calls whose parent file is ai-engine-handlers.js.
const _origLoad = Module._load;
let qrStub = null; // null => simulate MODULE_NOT_FOUND (qrcode not installed)
Module._load = function (request, parent, isMain) {
  if (
    request === "qrcode" &&
    parent &&
    typeof parent.filename === "string" &&
    parent.filename.endsWith(path.sep + "ai-engine-handlers.js")
  ) {
    if (qrStub === null) {
      const err = new Error("Cannot find module 'qrcode'");
      err.code = "MODULE_NOT_FOUND";
      throw err;
    }
    return qrStub;
  }
  return _origLoad.apply(this, arguments);
};
afterAll(() => {
  Module._load = _origLoad;
});

// Sync-throw-safe invoker: always a Promise, so `.rejects` works for sync throws.
const call = (fn, ...args) => Promise.resolve().then(() => fn(...args));

const CHANNELS = [
  "get-ai-status",
  "set-ai-enabled",
  "ai-engine-health",
  "ai-engine-cost",
  "ai-engine-test-keys",
  "ai-engine-reset-stats",
  "yoy-link-status",
  "yoy-link-disconnect-device",
  "yoy-link-generate-invite",
  "yoy-link-remove-device",
  "yoy-link-get-devices",
  "yoy-link-revoke-invites",
  "yoy-link-regenerate",
  "yoy-link-qr-data",
  "gateway-health",
  "qa-mode-status",
];

function mkIpc() {
  const handlers = new Map();
  const log = [];
  return {
    ipc: {
      handle: (ch, fn) => {
        handlers.set(ch, fn);
        log.push("handle:" + ch);
      },
      on: (ch, fn) => {
        handlers.set(ch, fn);
        log.push("on:" + ch);
      },
      removeHandler: (ch) => {
        handlers.delete(ch);
        log.push("remove:" + ch);
      },
    },
    handlers,
    log,
  };
}

function mkDeps(over) {
  return Object.assign(
    {
      app: { getVersion: () => "9.9.9-test" },
      mainWindow: { getTitle: () => "YOY - main window" },
      getChatroomRelay: () => ({ aiEngine: null }),
      dataDir: "/tmp/c809-data",
      getDATA_DIR: () => "/tmp/c809-data",
      loadConfig: () => ({ apiKeys: [] }),
      saveConfig: () => {},
      QA_MODE: false,
    },
    over || {},
  );
}

function boot(over) {
  const { ipc, handlers, log } = mkIpc();
  const deps = mkDeps(over);
  require(MODULE_PATH).register(ipc, deps);
  return { deps, ipc, handlers, log };
}

/** Single owner for the "boot, then attach a yoy-link handler" fixture pair.
 *
 *  deps.yoyLinkHandler is read LIVE per invoke (the 2026-09-15 snapshot-freeze
 *  fix documented at the top of this file), so it must be attached AFTER
 *  register() — not passed into boot(over). Every yoy-link-* case therefore
 *  needs the same two steps in the same order. It lives in one place so a new
 *  case cannot boot without attaching and then silently assert the
 *  "Not initialized" envelope while believing it exercised real behaviour.
 */
function bootWithLink(yoy) {
  const { handlers, deps } = boot();
  deps.yoyLinkHandler = yoy;
  return { handlers, deps };
}

// A yoy-link handler double with call recording.
function mkYoy(over) {
  const calls = [];
  const base = {
    getStatus: () => ({ initialized: true, devices: 2 }),
    disconnectDevice: (id) => {
      calls.push(["disconnectDevice", id]);
      return true;
    },
    removeDevice: (id) => {
      calls.push(["removeDevice", id]);
      return true;
    },
    getRegisteredDevices: () => [{ id: "dev-1" }],
    generateDeviceInvite: () => {
      calls.push(["generateDeviceInvite"]);
      return { url: "https://yoy.example/?room=R1&invite=I1", expiresAt: 1770000000000, deviceToken: "dtok" };
    },
    regenerateToken: () => {
      calls.push(["regenerateToken"]);
      return "https://yoy.example/?room=R1";
    },
    getToken: () => "tok-live",
    revokeAllInvites: () => {
      calls.push(["revokeAllInvites"]);
      return { revoked: 3, secretRotated: true };
    },
  };
  return { yoy: Object.assign(base, over || {}), calls };
}

// aiEnabled / _killSwitchLoaded are MODULE-LEVEL state. vi.resetModules() alone does
// NOT clear Node's CommonJS require cache here, so each test must evict the module
// explicitly — otherwise kill-switch state leaks between cases (verified: reads
// came back 0 and gateway-health reported enabled:false from a previous test).
beforeEach(() => {
  vi.resetModules();
  delete require.cache[require.resolve(MODULE_PATH)];
  qrStub = null;
});

// ---------------------------------------------------------------- registration
describe("ai-engine-handlers — registration census", () => {
  it("registers exactly the 16 known channels and nothing else", () => {
    const { handlers } = boot();
    expect([...handlers.keys()].sort()).toEqual([...CHANNELS].sort());
    expect(handlers.size).toBe(16);
  });

  it("registers zero ipcMain.on (invoke-only surface)", () => {
    const { log, handlers } = boot();
    expect(log.filter((l) => l.startsWith("on:"))).toEqual([]);
    expect(handlers.size).toBe(16);
  });

  it("double-register guard: removeHandler(set-ai-enabled) is the FIRST ipc call", () => {
    const { log } = boot();
    expect(log[0]).toBe("remove:set-ai-enabled");
  });

  it("double-register guard: removeHandler(gateway-health) immediately precedes its handle", () => {
    const { log } = boot();
    const ri = log.indexOf("remove:gateway-health");
    const hi = log.indexOf("handle:gateway-health");
    expect(ri).toBeGreaterThan(-1);
    expect(hi).toBe(ri + 1);
  });

  it("exactly two removeHandler calls, both the known guards", () => {
    const { log } = boot();
    expect(log.filter((l) => l.startsWith("remove:"))).toEqual(["remove:set-ai-enabled", "remove:gateway-health"]);
  });

  it("qa-mode-status is the LAST channel registered", () => {
    const { log } = boot();
    expect(log[log.length - 1]).toBe("handle:qa-mode-status");
  });
});

// ------------------------------------------------------------- get-ai-status
describe("get-ai-status", () => {
  it("returns the status envelope with a numeric uptime and pinned version", () => {
    const { handlers } = boot();
    const res = handlers.get("get-ai-status")();
    expect(res).toMatchObject({ enabled: true, platform: process.platform, version: "1.1.7" });
    expect(typeof res.uptime).toBe("number");
    expect(typeof res.memory.rss).toBe("number");
  });

  it("honours config.aiEnabled=false on first read (kill switch is real)", () => {
    const { handlers } = boot({ loadConfig: () => ({ aiEnabled: false }) });
    expect(handlers.get("get-ai-status")().enabled).toBe(false);
  });

  it("loadKillSwitch is memoised: config read once across two invocations", () => {
    let reads = 0;
    const { handlers } = boot({
      loadConfig: () => {
        reads++;
        return { aiEnabled: false };
      },
    });
    handlers.get("get-ai-status")();
    handlers.get("get-ai-status")();
    expect(reads).toBe(1);
  });

  it("ignores a non-boolean aiEnabled (no truthiness coercion)", () => {
    const { handlers } = boot({ loadConfig: () => ({ aiEnabled: "yes" }) });
    expect(handlers.get("get-ai-status")().enabled).toBe(true);
  });

  it("swallows a throwing loadConfig and keeps the previous state", () => {
    const { handlers } = boot({
      loadConfig: () => {
        throw new Error("config unreadable");
      },
    });
    expect(handlers.get("get-ai-status")().enabled).toBe(true);
  });
});

// ------------------------------------------------------------ set-ai-enabled
describe("set-ai-enabled", () => {
  it("rejects a wrong password with an envelope and writes NOTHING", () => {
    let saves = 0;
    const { handlers } = boot({
      saveConfig: () => {
        saves++;
      },
    });
    return call(handlers.get("set-ai-enabled"), {}, { enabled: false, password: "nope" }).then((res) => {
      expect(res).toEqual({ success: false, error: "Invalid password" });
      expect(saves).toBe(0);
      expect(handlers.get("get-ai-status")().enabled).toBe(true);
    });
  });

  it("admin123 toggles the switch, merges into the existing config and persists", () => {
    const config = { apiKeys: [{ key: "sk-1" }], theme: "dark" };
    const saved = [];
    const { handlers } = boot({ loadConfig: () => config, saveConfig: (c) => saved.push(c) });
    return call(handlers.get("set-ai-enabled"), {}, { enabled: false, password: "admin123" }).then((res) => {
      expect(res).toEqual({ success: true, enabled: false });
      expect(saved).toHaveLength(1);
      // merge, not replace: unrelated keys survive, apiKeys survive
      expect(saved[0]).toBe(config);
      expect(saved[0].theme).toBe("dark");
      expect(saved[0].apiKeys).toEqual([{ key: "sk-1" }]);
      expect(saved[0].aiEnabled).toBe(false);
    });
  });

  it("does NOT coerce the enabled value (string stays a string)", () => {
    const config = {};
    const { handlers } = boot({ loadConfig: () => config, saveConfig: () => {} });
    return call(handlers.get("set-ai-enabled"), {}, { enabled: "no", password: "admin123" }).then((res) => {
      expect(res.enabled).toBe("no");
      expect(config.aiEnabled).toBe("no");
    });
  });

  it("after a successful set, get-ai-status reflects it WITHOUT re-reading config", () => {
    let reads = 0;
    const { handlers } = boot({
      loadConfig: () => {
        reads++;
        return { aiEnabled: true };
      },
      saveConfig: () => {},
    });
    return call(handlers.get("set-ai-enabled"), {}, { enabled: false, password: "admin123" }).then(() => {
      expect(handlers.get("get-ai-status")().enabled).toBe(false);
      expect(reads).toBe(1); // set-ai-enabled read once; status used the memo flag
    });
  });

  it("throws on a malformed payload (destructuring sits outside any try/catch)", () => {
    const { handlers } = boot();
    return expect(call(handlers.get("set-ai-enabled"), {})).rejects.toBeInstanceOf(TypeError);
  });
});

// ---------------------------------------------------------- ai-engine-health
describe("ai-engine-health", () => {
  it("returns the not-initialized envelope when no engine is wired", () => {
    const { handlers } = boot();
    expect(handlers.get("ai-engine-health")()).toEqual({
      available: false,
      error: "AI Engine not initialized",
    });
  });

  it("passes only usable keys (non-locked, non-empty) and asks for 20 failover rows", () => {
    const seen = {};
    const engine = {
      getHealthSummary: (keys) => {
        seen.keys = keys;
        return { ok: 1 };
      },
      getFailoverLog: (n) => {
        seen.n = n;
        return [{ ev: "a" }];
      },
    };
    const { handlers } = boot({
      getChatroomRelay: () => ({ aiEngine: engine }),
      loadConfig: () => ({
        apiKeys: [{ key: "sk-live" }, { key: "sk-locked", _locked: true }, { key: "" }, { nokey: true }, null],
      }),
    });
    const res = handlers.get("ai-engine-health")();
    expect(seen.keys).toEqual([{ key: "sk-live" }]);
    expect(seen.n).toBe(20);
    expect(res).toEqual({ available: true, health: { ok: 1 }, failoverLog: [{ ev: "a" }] });
  });

  it("degrades to an empty key list when loadConfig throws (still available)", () => {
    let gotKeys = null;
    const engine = {
      getHealthSummary: (k) => {
        gotKeys = k;
        return {};
      },
      getFailoverLog: () => [],
    };
    const { handlers } = boot({
      getChatroomRelay: () => ({ aiEngine: engine }),
      loadConfig: () => {
        throw new Error("boom");
      },
    });
    expect(handlers.get("ai-engine-health")().available).toBe(true);
    expect(gotKeys).toEqual([]);
  });

  it("swallows an engine throw into { available:false, error }", () => {
    const engine = {
      getHealthSummary: () => {
        throw new Error("engine exploded");
      },
      getFailoverLog: () => [],
    };
    const { handlers } = boot({ getChatroomRelay: () => ({ aiEngine: engine }) });
    expect(handlers.get("ai-engine-health")()).toEqual({
      available: false,
      error: "engine exploded",
    });
  });

  it("swallows a relay-getter throw", () => {
    const { handlers } = boot({
      getChatroomRelay: () => {
        throw new Error("relay down");
      },
    });
    expect(handlers.get("ai-engine-health")()).toEqual({ available: false, error: "relay down" });
  });
});

// ------------------------------------------------------------ ai-engine-cost
describe("ai-engine-cost", () => {
  it("returns the not-initialized envelope when no engine is wired", () => {
    const { handlers } = boot();
    expect(handlers.get("ai-engine-cost")()).toEqual({
      available: false,
      error: "AI Engine not initialized",
    });
  });

  it("passes the cost summary through by identity", () => {
    const cost = { total: 1.25, byDay: [] };
    const { handlers } = boot({
      getChatroomRelay: () => ({ aiEngine: { getCostSummary: () => cost } }),
    });
    const res = handlers.get("ai-engine-cost")();
    expect(res.available).toBe(true);
    expect(res.cost).toBe(cost);
  });

  it("swallows a summary throw into an envelope", () => {
    const { handlers } = boot({
      getChatroomRelay: () => ({
        aiEngine: {
          getCostSummary: () => {
            throw new Error("no cost");
          },
        },
      }),
    });
    expect(handlers.get("ai-engine-cost")()).toEqual({ available: false, error: "no cost" });
  });
});

// ------------------------------------------------------- ai-engine-test-keys
describe("ai-engine-test-keys", () => {
  it("is async (returns a Promise)", () => {
    const { handlers } = boot();
    const p = handlers.get("ai-engine-test-keys")();
    expect(typeof p.then).toBe("function");
    return p;
  });

  it("returns the not-initialized envelope when no engine is wired", () => {
    const { handlers } = boot();
    return call(handlers.get("ai-engine-test-keys")).then((res) => {
      expect(res).toEqual({ available: false, error: "AI Engine not initialized" });
    });
  });

  it("short-circuits with No API keys configured and never calls testAllKeys", () => {
    let tested = null;
    const { handlers } = boot({
      getChatroomRelay: () => ({
        aiEngine: {
          testAllKeys: (k) => {
            tested = k;
            return [];
          },
        },
      }),
      loadConfig: () => ({ apiKeys: [{ key: "sk-locked", _locked: true }] }),
    });
    return call(handlers.get("ai-engine-test-keys")).then((res) => {
      expect(res).toEqual({ available: true, results: [], error: "No API keys configured" });
      expect(tested).toBeNull();
    });
  });

  it("tests only usable keys and passes results through", () => {
    const results = [{ key: "sk-live", ok: true }];
    let seen = null;
    const { handlers } = boot({
      getChatroomRelay: () => ({
        aiEngine: {
          testAllKeys: (k) => {
            seen = k;
            return Promise.resolve(results);
          },
        },
      }),
      loadConfig: () => ({ apiKeys: [{ key: "sk-live" }, { key: "sk-locked", _locked: true }] }),
    });
    return call(handlers.get("ai-engine-test-keys")).then((res) => {
      expect(seen).toEqual([{ key: "sk-live" }]);
      expect(res).toEqual({ available: true, results });
    });
  });

  it("swallows a testAllKeys rejection into an envelope", () => {
    const { handlers } = boot({
      getChatroomRelay: () => ({ aiEngine: { testAllKeys: () => Promise.reject(new Error("401")) } }),
      loadConfig: () => ({ apiKeys: [{ key: "sk-live" }] }),
    });
    return call(handlers.get("ai-engine-test-keys")).then((res) => {
      expect(res).toEqual({ available: false, error: "401" });
    });
  });
});

// ------------------------------------------------------ ai-engine-reset-stats
describe("ai-engine-reset-stats", () => {
  it("calls resetStats once and reports success", () => {
    let n = 0;
    const { handlers } = boot({
      getChatroomRelay: () => ({
        aiEngine: {
          resetStats: () => {
            n++;
          },
        },
      }),
    });
    expect(handlers.get("ai-engine-reset-stats")()).toEqual({ success: true });
    expect(n).toBe(1);
  });

  it("reports failure (not throw) when the engine is missing", () => {
    const { handlers } = boot();
    expect(handlers.get("ai-engine-reset-stats")()).toEqual({
      success: false,
      error: "AI Engine not initialized",
    });
  });

  it("swallows a resetStats throw into an envelope", () => {
    const { handlers } = boot({
      getChatroomRelay: () => ({
        aiEngine: {
          resetStats: () => {
            throw new Error("nope");
          },
        },
      }),
    });
    expect(handlers.get("ai-engine-reset-stats")()).toEqual({ success: false, error: "nope" });
  });
});

// ---------------------------------------------- yoy-link status / get-devices
describe("yoy-link-status + yoy-link-get-devices", () => {
  it("status reports {initialized:false} when the handler is absent", () => {
    const { handlers } = boot();
    expect(handlers.get("yoy-link-status")()).toEqual({ initialized: false });
  });

  it("status passes getStatus() through by identity", () => {
    const status = { initialized: true, devices: 2 };
    const { handlers, deps } = boot();
    deps.yoyLinkHandler = { getStatus: () => status };
    expect(handlers.get("yoy-link-status")()).toBe(status);
  });

  it("get-devices returns [] (not an error envelope) when absent", () => {
    const { handlers } = boot();
    const res = handlers.get("yoy-link-get-devices")();
    expect(Array.isArray(res)).toBe(true);
    expect(res).toEqual([]);
  });

  it("get-devices passes the registry array through", () => {
    const devices = [{ id: "dev-1" }, { id: "dev-2" }];
    const { handlers, deps } = boot();
    deps.yoyLinkHandler = { getRegisteredDevices: () => devices };
    expect(handlers.get("yoy-link-get-devices")()).toBe(devices);
  });

  it("READS deps.yoyLinkHandler LIVE per invoke (2026-09-15 snapshot-freeze regression)", () => {
    // Registered while undefined; assigned afterwards — must still work.
    const { handlers, deps } = boot();
    expect(handlers.get("yoy-link-status")()).toEqual({ initialized: false });
    deps.yoyLinkHandler = { getStatus: () => ({ initialized: true }) };
    expect(handlers.get("yoy-link-status")()).toEqual({ initialized: true });
  });
});

// ------------------------- disconnect-device / remove-device (PROPAGATE throws)
describe("yoy-link-disconnect-device + yoy-link-remove-device", () => {
  it("disconnect: not-initialized envelope when absent", () => {
    const { handlers } = boot();
    expect(handlers.get("yoy-link-disconnect-device")({}, "dev-9")).toEqual({ error: "Not initialized" });
  });

  it("disconnect: forwards deviceId and maps truthy -> {success:true}", () => {
    const { yoy, calls } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    expect(handlers.get("yoy-link-disconnect-device")({}, "dev-9")).toEqual({ success: true });
    expect(calls).toEqual([["disconnectDevice", "dev-9"]]);
  });

  it("disconnect: maps falsy -> {success:false} (no error string)", () => {
    const { yoy } = mkYoy({ disconnectDevice: () => false });
    const { handlers } = bootWithLink(yoy);
    expect(handlers.get("yoy-link-disconnect-device")({}, "dev-9")).toEqual({ success: false });
  });

  it("disconnect: PROPAGATES a handler throw (no try/catch)", () => {
    const { yoy } = mkYoy({
      disconnectDevice: () => {
        throw new Error("registry locked");
      },
    });
    const { handlers } = bootWithLink(yoy);
    return expect(call(handlers.get("yoy-link-disconnect-device"), {}, "dev-9")).rejects.toThrow("registry locked");
  });

  it("remove-device: not-initialized envelope when absent", () => {
    const { handlers } = boot();
    expect(handlers.get("yoy-link-remove-device")({}, "dev-3")).toEqual({ error: "Not initialized" });
  });

  it("remove-device: forwards deviceId, maps ok/falsy, PROPAGATES throws", async () => {
    const { yoy, calls } = mkYoy();
    const { handlers, deps } = bootWithLink(yoy);
    expect(handlers.get("yoy-link-remove-device")({}, "dev-3")).toEqual({ success: true });
    expect(calls).toEqual([["removeDevice", "dev-3"]]);

    const { yoy: bad } = mkYoy({ removeDevice: () => false });
    const b = boot();
    b.deps.yoyLinkHandler = bad;
    expect(b.handlers.get("yoy-link-remove-device")({}, "dev-3")).toEqual({ success: false });

    const { yoy: boom } = mkYoy({
      removeDevice: () => {
        throw new Error("store corrupt");
      },
    });
    const c = boot();
    c.deps.yoyLinkHandler = boom;
    await expect(call(c.handlers.get("yoy-link-remove-device"), {}, "dev-3")).rejects.toThrow("store corrupt");
  });
});

// --------------------------------------------------- revoke-invites (SWALLOWS)
describe("yoy-link-revoke-invites", () => {
  it("not-initialized envelope when absent", () => {
    const { handlers } = boot();
    expect(handlers.get("yoy-link-revoke-invites")()).toEqual({ error: "Not initialized" });
  });

  it("maps revoked + secretRotated into the success envelope", () => {
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    expect(handlers.get("yoy-link-revoke-invites")()).toEqual({
      success: true,
      revoked: 3,
      secretRotated: true,
    });
  });

  it("SWALLOWS a handler throw into {success:false} (opposite of disconnect)", () => {
    const { yoy } = mkYoy({
      revokeAllInvites: () => {
        throw new Error("keystore locked");
      },
    });
    const { handlers } = bootWithLink(yoy);
    expect(handlers.get("yoy-link-revoke-invites")()).toEqual({
      success: false,
      error: "keystore locked",
    });
  });
});

// ------------------------------------------------------- generate-invite
describe("yoy-link-generate-invite", () => {
  it("not-initialized envelope when absent", () => {
    const { handlers } = boot();
    return call(handlers.get("yoy-link-generate-invite")).then((res) => {
      expect(res).toEqual({ error: "Not initialized" });
    });
  });

  it("returns the generator's error object untouched and never touches qrcode", () => {
    let qrUsed = false;
    qrStub = {
      toDataURL: () => {
        qrUsed = true;
        return Promise.resolve("x");
      },
    };
    const { yoy } = mkYoy({ generateDeviceInvite: () => ({ error: "invite quota full" }) });
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-generate-invite")).then((res) => {
      expect(res).toEqual({ error: "invite quota full" });
      expect(qrUsed).toBe(false);
    });
  });

  it("adds qrDataUrl and passes the invite url + fixed QR options", () => {
    const seen = {};
    qrStub = {
      toDataURL: (url, opts) => {
        seen.url = url;
        seen.opts = opts;
        return Promise.resolve("data:image/png;base64,STUB");
      },
    };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-generate-invite")).then((res) => {
      expect(res.qrDataUrl).toBe("data:image/png;base64,STUB");
      expect(res.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect(res.deviceToken).toBe("dtok");
      expect(seen.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect(seen.opts).toMatchObject({ errorCorrectionLevel: "M", width: 300, margin: 2 });
    });
  });

  it("SWALLOWS a QR throw (still returns the invite, just no qrDataUrl)", () => {
    qrStub = { toDataURL: () => Promise.reject(new Error("canvas missing")) };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-generate-invite")).then((res) => {
      expect(res.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect("qrDataUrl" in res).toBe(false);
    });
  });

  it("degrades when qrcode is NOT installed (MODULE_NOT_FOUND swallowed)", () => {
    qrStub = null;
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-generate-invite")).then((res) => {
      expect(res.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect("qrDataUrl" in res).toBe(false);
    });
  });
});

// ------------------------------------------------------------ regenerate
describe("yoy-link-regenerate", () => {
  it("not-initialized envelope when absent", () => {
    const { handlers } = boot();
    return call(handlers.get("yoy-link-regenerate")).then((res) => {
      expect(res).toEqual({ error: "Not initialized" });
    });
  });

  it("resets the token BEFORE minting the invite", () => {
    const { yoy, calls } = mkYoy();
    qrStub = { toDataURL: () => Promise.resolve("data:image/png;base64,STUB") };
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-regenerate")).then(() => {
      expect(calls.map((c) => c[0])).toEqual(["regenerateToken", "generateDeviceInvite"]);
    });
  });

  it("invite failure still reports success:true with the reset link + inviteError", () => {
    const { yoy } = mkYoy({ generateDeviceInvite: () => ({ error: "no room" }) });
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-regenerate")).then((res) => {
      expect(res).toEqual({
        success: true,
        chatLink: "https://yoy.example/?room=R1",
        token: "tok-live",
        inviteError: "no room",
      });
      expect("qrDataUrl" in res).toBe(false);
    });
  });

  it("success path maps chatLink/url/expiresAt/deviceToken/token/qrDataUrl", () => {
    qrStub = { toDataURL: () => Promise.resolve("data:image/png;base64,STUB") };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-regenerate")).then((res) => {
      expect(res).toEqual({
        success: true,
        chatLink: "https://yoy.example/?room=R1&invite=I1",
        url: "https://yoy.example/?room=R1&invite=I1",
        expiresAt: 1770000000000,
        deviceToken: "dtok",
        token: "tok-live",
        qrDataUrl: "data:image/png;base64,STUB",
      });
    });
  });

  it("SWALLOWS a QR throw but keeps success:true and the invite", () => {
    qrStub = { toDataURL: () => Promise.reject(new Error("canvas missing")) };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-regenerate")).then((res) => {
      expect(res.success).toBe(true);
      expect(res.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect("qrDataUrl" in res).toBe(false);
    });
  });
});

// --------------------------------------------------------------- qr-data
describe("yoy-link-qr-data", () => {
  it("not-initialized envelope when absent", () => {
    const { handlers } = boot();
    return call(handlers.get("yoy-link-qr-data")).then((res) => {
      expect(res).toEqual({ error: "Not initialized" });
    });
  });

  it("invite failure collapses to {error} only (no success key, unlike regenerate)", () => {
    const { yoy } = mkYoy({ generateDeviceInvite: () => ({ error: "no room" }) });
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-qr-data")).then((res) => {
      expect(res).toEqual({ error: "no room" });
      expect("success" in res).toBe(false);
    });
  });

  it("success path returns url/expiresAt/deviceToken/token/qrDataUrl", () => {
    qrStub = { toDataURL: () => Promise.resolve("data:image/png;base64,STUB") };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-qr-data")).then((res) => {
      expect(res).toEqual({
        url: "https://yoy.example/?room=R1&invite=I1",
        expiresAt: 1770000000000,
        deviceToken: "dtok",
        token: "tok-live",
        qrDataUrl: "data:image/png;base64,STUB",
      });
    });
  });

  it("SWALLOWS a QR throw and still returns the invite url", () => {
    qrStub = { toDataURL: () => Promise.reject(new Error("canvas missing")) };
    const { yoy } = mkYoy();
    const { handlers } = bootWithLink(yoy);
    return call(handlers.get("yoy-link-qr-data")).then((res) => {
      expect(res.url).toBe("https://yoy.example/?room=R1&invite=I1");
      expect("qrDataUrl" in res).toBe(false);
    });
  });
});

// --------------------------------------------------------- gateway-health
describe("gateway-health", () => {
  it("reports status healthy with a parseable ISO timestamp and numeric uptime", () => {
    const { handlers } = boot();
    const res = handlers.get("gateway-health")();
    expect(res.status).toBe("healthy");
    expect(Number.isNaN(Date.parse(res.timestamp))).toBe(false);
    expect(typeof res.uptime).toBe("number");
    expect(res.aiEnabled).toBe(true);
  });

  it("reflects the kill switch from config (shares loadKillSwitch memo with get-ai-status)", () => {
    const { handlers } = boot({ loadConfig: () => ({ aiEnabled: false }) });
    expect(handlers.get("gateway-health")().aiEnabled).toBe(false);
  });
});

// ------------------------------------------------------------ qa-mode-status
describe("qa-mode-status", () => {
  it("reports window + release + qa flag", () => {
    const { handlers } = boot();
    expect(handlers.get("qa-mode-status")()).toEqual({
      qaMode: false,
      release: "9.9.9-test",
      title: "YOY - main window",
      hasWindow: true,
    });
  });

  it("handles a windowless boot (title null, hasWindow false)", () => {
    const { handlers } = boot({ mainWindow: null });
    const res = handlers.get("qa-mode-status")();
    expect(res.title).toBeNull();
    expect(res.hasWindow).toBe(false);
  });

  it("passes QA_MODE through without coercion", () => {
    const { handlers } = boot({ QA_MODE: "1" });
    expect(handlers.get("qa-mode-status")().qaMode).toBe("1");
  });

  it("PROPAGATES an app.getVersion throw (no try/catch)", () => {
    const { handlers } = boot({
      app: {
        getVersion: () => {
          throw new Error("app not ready");
        },
      },
    });
    return expect(call(handlers.get("qa-mode-status"))).rejects.toThrow("app not ready");
  });
});
