/**
 * P3 IPC smoke — mlx-handlers (C791 ring 13)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/mlx-handlers.js and drives the REAL
 * registerMlxHandlers(ipcMain, deps) against a fresh in-memory ipcMain.
 *
 * Why this module (fresh C791 census 2026-11-09 19:16, real disk bytes):
 *   src/ipc/mlx-handlers.js — 3,157B / 92 lines / 6 ipcMain.handle / 0 ipcMain.on
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (ls src/tests/unit | grep ipc-smoke: 25 files, none for mlx)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. The ONLY test
 *        mentioning registerMlxHandlers is r126-startup-ipc-band-split.test.js,
 *        which pins main.js SOURCE TEXT (require-order needles like
 *        'registerMlxHandlers(ipcMain, { ... })' as a string) and never
 *        require()s the module nor calls the registrar (verified: grep
 *        registerMlxHandlers across src/tests + tests/ => r126 text pins only).
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — grep 'mlx'
 *        in src/tests/unit/ipc-critical-smoke.test.js => 0 hits; the module is
 *        not in its require/minHandlers list at all.
 *   => TRUE-ZERO on all three layers; 6 channels. This is a NEW true-zero the
 *   C790 census missed (it believed the true-zero set was exhausted): C790's
 *   candidate list omitted mlx-handlers entirely. Remaining competitors are
 *   all L3 count-only, not true-zero: window-startup 10ch/4573B, topic
 *   8ch/6931B, registry-proactive 7ch/3833B, knowledge 4ch/12922B, behaviour
 *   2ch/2057B. True-zero outranks L3-only per protocol. (Also L1-absent but
 *   L2-covered, hence not candidates: file-shell 16ch via r05/d32 real
 *   register, ai-engine 16ch via ai-engine-key-handlers.test.js:64 real
 *   register, personality 11ch via personality-security-save-immediate.test.js.)
 *
 * Blast radius: every renderer local-AI surface — hardware info panel,
 * MLX install/start/stop lifecycle, and the local-AI setup entry point —
 * flows through these 6 channels, AND the Apple-Silicon guard contracts
 * (mlx-install must refuse with reason "not_apple_silicon" BEFORE any
 * MLXBridge.installMLX call; mlx-get-status/start/stop must fail CLOSED to
 * inert {installed:false, running:false} shapes when no bridge exists), AND
 * the exact error envelopes the renderer matches on ({success:false,
 * reason:<e.message>} never throws), AND the fail-open get-hardware-info
 * contract (os failure => success:false with default ramGB:8, platform/arch
 * always present), AND mlx-progress event forwarding through
 * BrowserWindow.fromWebContents(event.sender) with silent-catch safety.
 *
 * Collaborators: deps param { BrowserWindow, MLXBridge, mlxBridge,
 * IS_APPLE_SILICON, app } is injected directly (bridge() accepts both a
 * value and a getter function); the module's lazy internal require("os")
 * inside get-hardware-info is intercepted via Module._load scoped STRICTLY
 * to requires whose parent is mlx-handlers.js (house pattern:
 * p3-ipc-zero-coverage-call-smoke). No disk, no network, no spawn, no
 * timers, no electron.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "mlx-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = [
  "get-hardware-info",
  "mlx-get-status",
  "mlx-install",
  "mlx-start-server",
  "mlx-stop-server",
  "trigger-local-ai-setup",
];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const osMock = {
  totalmem: () => 16 * 1024 * 1024 * 1024,
  cpus: () => [{ model: "Apple M2 Pro" }, { model: "Apple M2 Pro" }],
};

let gpuInfoResult = { auxAttributes: { glVendor: "Apple", glRenderer: "Apple M2 Pro GPU" } };
let gpuInfoErr = null;
const gpuInfoCalls = [];
const appMock = {
  getGPUInfo: async (t) => {
    gpuInfoCalls.push(t);
    if (gpuInfoErr) throw gpuInfoErr;
    return gpuInfoResult;
  },
};

let fromWebContentsResult = null; // BrowserWindow.fromWebContents(event.sender)
const progressEvents = [];        // win.webContents.send("mlx-progress", d)
const browserWindowMock = {
  fromWebContents: () => fromWebContentsResult,
};

const installCalls = [];          // MLXBridge.installMLX(send) invocations
const mlxBridgeMock = {
  installMLX: async (send) => {
    installCalls.push(send);
    return { success: true };
  },
};

// mutable bridge supplier: null / object / throwing getStatus etc.
let bridgeSupplier = null;

function deps(overrides) {
  return Object.assign(
    {
      BrowserWindow: browserWindowMock,
      MLXBridge: mlxBridgeMock,
      mlxBridge: () => bridgeSupplier,
      IS_APPLE_SILICON: true,
      app: appMock,
    },
    overrides
  );
}

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("mlx-handlers.js")) {
    if (request === "os") return osMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerMlxHandlers } = require(MODULE_PATH);


const unhandled = [];
beforeAll(() => {
  process.on("unhandledRejection", (r) => unhandled.push(r));
});
afterAll(() => {
  process.removeAllListeners("unhandledRejection");
  Module._load = _origLoad;
  if (unhandled.length) throw new Error(`unhandled rejections: ${unhandled.length}`);
});

beforeEach(() => {
  gpuInfoResult = { auxAttributes: { glVendor: "Apple", glRenderer: "Apple M2 Pro GPU" } };
  gpuInfoErr = null;
  gpuInfoCalls.length = 0;
  fromWebContentsResult = { webContents: { send: (ch, d) => progressEvents.push({ ch, d }) } };
  progressEvents.length = 0;
  installCalls.length = 0;
  bridgeSupplier = null;
  osMock.totalmem = () => 16 * 1024 * 1024 * 1024;
  osMock.cpus = () => [{ model: "Apple M2 Pro" }, { model: "Apple M2 Pro" }];
});


// ═══════════════ G-tests: registration surface ═══════════════

describe("G: mlx-handlers registration contract", () => {
  test("G1 registers exactly the 6 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 6)", () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    expect(ipc.handles).toHaveLength(6);
    expect(new Set(ipc.handles.map((h) => h.ch)).size).toBe(6);
  });

  test("G3 deterministic — two fresh ipcMain give identical registration", () => {
    const a = makeIpc();
    const b = makeIpc();
    registerMlxHandlers(a, deps());
    registerMlxHandlers(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
  });

  test("G4 inert-deps boot safety — registration never touches collaborators", () => {
    const ipc = makeIpc();
    expect(() => registerMlxHandlers(ipc, {})).not.toThrow();
    expect(ipc.handles).toHaveLength(6);
    expect(installCalls).toHaveLength(0);
    expect(gpuInfoCalls).toHaveLength(0);
  });
});

// ═══════════════ B-tests: behaviour contracts (intercepted deps only) ═══════

describe("B: mlx-handlers behaviour contracts", () => {
  test("B1 mlx-install Apple-Silicon guard fires BEFORE any installMLX call", async () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps({ IS_APPLE_SILICON: false }));
    const out = await call(ipc, "mlx-install", undefined);
    expect(out).toEqual({ success: false, reason: "not_apple_silicon" });
    expect(installCalls).toHaveLength(0); // guard precedes all I/O
  });

  test("B2 mlx-install happy path — installMLX(send) once, mlx-progress forwarded, result passthrough", async () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    const origInstall = mlxBridgeMock.installMLX;
    mlxBridgeMock.installMLX = async (send) => {
      installCalls.push(send);
      send({ stage: "download", pct: 50 });
      return { success: true };
    };
    try {
      const out = await call(ipc, "mlx-install", undefined);
      expect(out).toEqual({ success: true });
      expect(installCalls).toHaveLength(1);
      expect(progressEvents).toEqual([{ ch: "mlx-progress", d: { stage: "download", pct: 50 } }]);
    } finally {
      mlxBridgeMock.installMLX = origInstall;
    }
  });

  test("B2b mlx-install progress send is silent-catch safe when window is gone (fromWebContents -> null)", async () => {
    fromWebContentsResult = null;
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    mlxBridgeMock.installMLX = async (send) => {
      installCalls.push(send);
      send({ stage: "download" }); // win is null — must be swallowed, not thrown
      return { success: true };
    };
    const out = await call(ipc, "mlx-install", undefined);
    expect(out).toEqual({ success: true });
  });

  test("B3 mlx-install thrown error resolves as envelope { success:false, reason:<msg> } — never rejects", async () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    mlxBridgeMock.installMLX = async () => {
      throw new Error("disk full");
    };
    const out = await call(ipc, "mlx-install", undefined);
    expect(out).toEqual({ success: false, reason: "disk full" });
  });

  test("B4 mlx-get-status fails CLOSED with no bridge — exact inert shape", async () => {
    bridgeSupplier = null; // bridge() -> null
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps({ IS_APPLE_SILICON: true }));
    const out = await call(ipc, "mlx-get-status", undefined);
    expect(out).toEqual({ isAppleSilicon: false, installed: false, running: false });
  });

  test("B5 mlx-get-status bridge error => fail-closed envelope carrying IS_APPLE_SILICON + error", async () => {
    bridgeSupplier = {
      getStatus: async () => {
        throw new Error("bridge dead");
      },
    };
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps({ IS_APPLE_SILICON: true }));
    const out = await call(ipc, "mlx-get-status", undefined);
    expect(out).toEqual({
      isAppleSilicon: true,
      installed: false,
      running: false,
      error: "bridge dead",
    });
  });

  test("B6 mlx-stop-server: no bridge => { stopped:false, reason:'not_apple_silicon' }; bridge => stopServer() then { stopped:true }", async () => {
    // no bridge
    bridgeSupplier = null;
    let ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    let out = await call(ipc, "mlx-stop-server", undefined);
    expect(out).toEqual({ stopped: false, reason: "not_apple_silicon" });

    // real bridge
    const stopCalls = [];
    bridgeSupplier = {
      stopServer: async () => {
        stopCalls.push(1);
      },
    };
    ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    out = await call(ipc, "mlx-stop-server", undefined);
    expect(out).toEqual({ stopped: true });
    expect(stopCalls).toHaveLength(1);
  });

  test("B7 trigger-local-ai-setup routes by silicon: non-silicon => ollama URL action, silicon => show-mlx-setup", async () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps({ IS_APPLE_SILICON: false }));
    expect(await call(ipc, "trigger-local-ai-setup", undefined)).toEqual({
      action: "show-ollama-install",
      url: "https://ollama.com/download",
    });

    const ipc2 = makeIpc();
    registerMlxHandlers(ipc2, deps({ IS_APPLE_SILICON: true }));
    expect(await call(ipc2, "trigger-local-ai-setup", undefined)).toEqual({
      action: "show-mlx-setup",
    });
  });

  test("B8 get-hardware-info happy path — os + GPU data assembled into the exact success shape", async () => {
    const ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    const out = await call(ipc, "get-hardware-info", undefined);
    expect(out).toEqual({
      success: true,
      ramGB: 16,
      platform: process.platform,
      arch: process.arch,
      cpuModel: "Apple M2 Pro",
      cpuCores: 2,
      gpuVendor: "Apple",
      gpuRenderer: "Apple M2 Pro GPU",
    });
    expect(gpuInfoCalls).toEqual(["basic"]);
  });

  test("B9 get-hardware-info fail-open contracts: os failure => success:false + default ramGB:8 + platform/arch still present; GPU failure alone => still success:true with null GPU fields", async () => {
    // os throws => outer catch envelope, platform/arch survive, ramGB defaults to 8
    osMock.totalmem = () => {
      throw new Error("no-ram");
    };
    let ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    let out = await call(ipc, "get-hardware-info", undefined);
    expect(out).toEqual({
      success: false,
      error: "no-ram",
      ramGB: 8,
      platform: process.platform,
      arch: process.arch,
    });

    // GPU probe throws => non-critical, success:true, GPU fields null
    osMock.totalmem = () => 16 * 1024 * 1024 * 1024;
    gpuInfoErr = new Error("gpu n/a");
    ipc = makeIpc();
    registerMlxHandlers(ipc, deps());
    out = await call(ipc, "get-hardware-info", undefined);
    expect(out.success).toBe(true);
    expect(out.gpuVendor).toBeNull();
    expect(out.gpuRenderer).toBeNull();
    expect(out.ramGB).toBe(16);
  });
});
