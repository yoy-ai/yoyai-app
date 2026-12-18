/**
 * P3 IPC smoke — browser-sensor-handlers (C793 ring 15)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/browser-sensor-handlers.js and drives the REAL
 * registerBrowserSensorHandlers(ipcMain, deps) against a fresh in-memory
 * ipcMain. Registration boundary only — the _internals pipelines (scan
 * enrich/command addressing) already have deep coverage in p28-u006 /
 * p29-u005 sensor-panel tests via _internals; what NO test does is call the
 * registrar (that is the gap this knife closes).
 *
 * Why this module (fresh C793 census 2026-11-09 20:23, real disk bytes):
 *   src/ipc/browser-sensor-handlers.js — 5,609B / 135 lines /
 *   2 ipcMain.handle (browser-sensor:scan, browser-sensor:command) /
 *   0 ipcMain.on. Production wiring: src/main/ipc-wiring.js:81 calls
 *   registerBrowserSensorHandlers(ipcMain) with NO deps.
 *   Layer 1 (a *ipc-smoke* file naming it) ............ ABSENT
 *        (27 ipc-smoke files in src/tests/unit; the only files mentioning
 *        browser-sensor are header census notes in sc/backup/tts-stt smokes)
 *   Layer 2 (a test that really calls the registrar) .. ABSENT. p28-u006 and
 *        p29-u005 require { _internals } only (line 7 both files); their W1
 *        test greps ipc-wiring.js SOURCE TEXT for registerBrowserSensorHandlers
 *        — a pin, not a call. grep 'registerBrowserSensorHandlers(' across
 *        src/tests => 0 invocations.
 *   Layer 3 (ipc-critical-smoke minHandlers) .......... ABSENT — grep
 *        'browser-sensor' in ipc-critical-smoke.test.js => 0 hits.
 *   => TRUE-ZERO on all three layers. C792-discovered true-zero queue after
 *   this knife: qa-nerve-zone-registration 2ch/17169B (r74/r87 readFileSync
 *   only), media-convert-handler 1ch/2659B (d38:79 registers ffmpeg-handlers,
 *   NOT media-convert). Not candidates (L2-covered by real register calls,
 *   verified C792): security-config 15ch, workspace 6ch, memory-skill 6ch,
 *   update 4ch, fetch-og 1ch.
 *
 * Blast radius: the entire Browser Sensor panel surface. Registration-boundary
 * contracts pinned here: handle-only 2-channel surface in source order;
 * registration itself constructs NOTHING (production boots with no deps —
 * inert-deps safety); the scan channel's outer error envelope
 * { ok:false, browsers:[], error } for discover() throws (scan() itself never
 * catches those — the channel wrapper is the only net); enrichReport opts
 * shape {thumbDir, maxThumbs:6, captureFn} with debugPort stamped BEFORE
 * enrich; makeWsTransports default at CDP_TIMEOUT_MS 6000 when deps.transports
 * absent (and not called when present); command-channel guards that fire
 * before any I/O ("no cmd" / null payload → no reportProvider call); selector
 * precedence (p.selector verbatim, else {targetId}); the close double-gate
 * allowDestructive === (cmd==="close" && confirmClose===true); command
 * success/failure envelopes; and the transports identity contract (injected
 * deps.transports gives sendToTab/sendToBrowser from the SAME instance).
 *
 * Deterministic disk policy: zero writes, zero real-file reads. The one
 * readFileSync branch exercised (unreadable thumb → thumbPath stripped) hits
 * a guaranteed-absent path (ENOENT miss only); real-file inlining is already
 * covered at _internals layer by p28 S1.
 *
 * Collaborators ../tools/browser-sensor-mac, ../tools/browser-sensor-enrich,
 * ../tools/browser-addressed-commands are intercepted via Module._load scoped
 * STRICTLY to requires whose parent is browser-sensor-handlers.js (house
 * pattern: p3-ipc-zero-coverage-call-smoke). deps-param collaborators
 * (sensor/transports/captureFn/thumbDir/reportProvider/maxThumbs) injected
 * directly. The module arms NO timers at registration (verified: zero
 * setTimeout in source) so no timer stub is needed. No network, no spawn,
 * no electron.
 */
"use strict";

const path = require("path");
const Module = require("module");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "browser-sensor-handlers.js");

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = ["browser-sensor:scan", "browser-sensor:command"];

// ── intercepted collaborators (mutable per test) ─────────────────────────────
const sensorConstructions = [];
let sensorDiscoverImpl = async () => ({ browsers: [] });
function makeSensorMock() {
  const inst = {
    discover: async (...a) => {
      inst.discoverCalls.push(a);
      return sensorDiscoverImpl();
    },
    discoverCalls: [],
  };
  sensorConstructions.push(inst);
  return inst;
}
const browserSensorMacMock = class MacBrowserSensor {
  constructor(...a) {
    this.args = a;
    this.inner = makeSensorMock();
  }
  discover(...a) {
    return this.inner.discover(...a);
  }
};

const enrichCalls = [];
const browserSensorEnrichMock = {
  enrichReport: async (report, opts) => {
    enrichCalls.push({ report, opts });
    return report;
  },
};

const resolveCalls = [];
let resolveImpl = () => ({ error: "no match", candidates: null });
const execCalls = [];
let execImpl = async () => ({ ok: true, from: "executeCommand" });
const wsConstructions = [];
const wsMock = {
  sendToTab: async () => ({ result: { data: "aGk=" } }),
  sendToBrowser: async () => ({}),
};
const addressedCommandsMock = {
  resolveTarget: (report, sel) => {
    resolveCalls.push({ report, sel });
    return resolveImpl();
  },
  executeCommand: (browser, tab, cmd, params, opts) => {
    const rec = { browser, tab, cmd, params, opts };
    execCalls.push(rec);
    return execImpl(rec);
  },
  makeWsTransports: (timeout) => {
    wsConstructions.push(timeout);
    return wsMock;
  },
};

const _origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const p = (parent && parent.filename) || "";
  if (p.includes("browser-sensor-handlers.js")) {
    if (request === "../tools/browser-sensor-mac") return browserSensorMacMock;
    if (request === "../tools/browser-sensor-enrich") return browserSensorEnrichMock;
    if (request === "../tools/browser-addressed-commands") return addressedCommandsMock;
  }
  return _origLoad.call(this, request, parent, isMain);
};

const { registerBrowserSensorHandlers } = require(MODULE_PATH);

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
  sensorConstructions.length = 0;
  sensorDiscoverImpl = async () => ({ browsers: [] });
  enrichCalls.length = 0;
  resolveCalls.length = 0;
  execCalls.length = 0;
  wsConstructions.length = 0;
  resolveImpl = () => ({ error: "no match", candidates: null });
  execImpl = async () => ({ ok: true, from: "executeCommand" });
});

/** deps-param injection: the whole collaborator surface is injectable. */
const deps = (overrides) => {
  return Object.assign(
    {
      sensor: { discover: async () => sensorDiscoverImpl() },
      transports: wsMock,
      captureFn: async () => "aGk=",
      thumbDir: "/injected/thumb/dir",
      reportProvider: async () => ({ browsers: [] }),
      maxThumbs: undefined,
    },
    overrides,
  );
};

// ═══════════════ G-tests: registration surface ═══════════════

describe("G: browser-sensor-handlers registration contract", () => {
  test("G1 registers exactly the 2 census channels in exact source order, handle-only", () => {
    const ipc = makeIpc();
    registerBrowserSensorHandlers(ipc, deps());
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]); // handle-only module
  });

  test("G2 no duplicates, no extras (handle-only count == 2)", () => {
    const ipc = makeIpc();
    registerBrowserSensorHandlers(ipc, deps());
    const chans = ipc.handles.map((h) => h.ch);
    expect(new Set(chans).size).toBe(chans.length);
    expect(chans).toHaveLength(2);
  });

  test("G3 deterministic — two fresh ipcMain yield the identical surface", () => {
    const a = makeIpc();
    const b = makeIpc();
    registerBrowserSensorHandlers(a, deps());
    registerBrowserSensorHandlers(b, deps());
    expect(a.handles.map((h) => h.ch)).toEqual(b.handles.map((h) => h.ch));
    expect(a.ons).toEqual(b.ons);
  });

  test("G4 inert-deps boot safety — registering with NO deps constructs nothing", () => {
    // Production wiring (src/main/ipc-wiring.js:81) passes no deps at all.
    const ipc = makeIpc();
    registerBrowserSensorHandlers(ipc);
    expect(ipc.handles).toHaveLength(2);
    expect(sensorConstructions).toHaveLength(0); // no MacBrowserSensor built
    expect(wsConstructions).toHaveLength(0); // no CDP transports built
    expect(enrichCalls).toHaveLength(0);
    expect(resolveCalls).toHaveLength(0);
    expect(execCalls).toHaveLength(0);
  });
});

// ═══════════════ B-tests: registration-boundary behaviour ═══════════════

describe("B: browser-sensor:scan channel contracts", () => {
  test("B1 discover() throw → outer channel envelope { ok:false, browsers:[], error } (scan() itself never catches)", async () => {
    const ipc = makeIpc();
    const d = deps();
    d.sensor.discover = async () => {
      throw new Error("boom");
    };
    registerBrowserSensorHandlers(ipc, d);
    const out = await call(ipc, "browser-sensor:scan");
    expect(out).toEqual({ ok: false, browsers: [], error: "boom" });
    expect(enrichCalls).toHaveLength(0); // died before enrich
  });

  test("B2 happy path: ok:true + ms, enrichReport opts shape, debugPort stamped BEFORE enrich, thumbs stripped", async () => {
    const ipc = makeIpc();
    const captureFn = async () => "aGk=";
    const absent = path.join("/definitely", "absent", "c793-" + Date.now() + ".jpg");
    const report = {
      browsers: [
        {
          debugPort: 9222,
          tabs: [
            { targetId: "t1" }, // no thumbPath → skipped
            { targetId: "t2", thumbPath: absent }, // ENOENT miss → stripped
          ],
        },
      ],
    };
    const d = deps({
      sensor: { discover: async () => report },
      captureFn,
      thumbDir: "/injected/thumb/dir",
    });
    registerBrowserSensorHandlers(ipc, d);
    const out = await call(ipc, "browser-sensor:scan");

    expect(out.ok).toBe(true);
    expect(typeof out.ms).toBe("number");
    expect(out.ms).toBeGreaterThanOrEqual(0);
    expect(out.browsers).toHaveLength(1);

    // enrichReport called exactly once with the exact opts shape
    expect(enrichCalls).toHaveLength(1);
    const { opts } = enrichCalls[0];
    expect(opts.thumbDir).toBe("/injected/thumb/dir");
    expect(opts.maxThumbs).toBe(6); // production default
    expect(opts.captureFn).toBe(captureFn); // identity — deps passthrough

    // tabs were stamped with the parent browser's debugPort BEFORE enrich ran
    expect(enrichCalls[0].report.browsers[0].tabs[0].debugPort).toBe(9222);
    expect(enrichCalls[0].report.browsers[0].tabs[1].debugPort).toBe(9222);

    // inline loop: unreadable thumb dropped quietly, disk paths never cross IPC
    const tabs = out.browsers[0].tabs;
    expect(tabs[0].thumbDataUri).toBeUndefined();
    expect(tabs[1].thumbDataUri).toBeUndefined();
    expect(tabs[1]).not.toHaveProperty("thumbPath");
    expect(tabs[0]).not.toHaveProperty("thumbPath");
  });

  test("B3 transports default: deps.transports absent → makeWsTransports(CDP_TIMEOUT_MS=6000); present → never called", async () => {
    const report = { browsers: [{ debugPort: 9222, tabs: [] }] };
    // absent: captureFn injected so the default WS path is not exercised,
    // but transports is still resolved eagerly by scan()
    let ipc = makeIpc();
    registerBrowserSensorHandlers(ipc, deps({ sensor: { discover: async () => report }, transports: undefined }));
    await call(ipc, "browser-sensor:scan");
    expect(wsConstructions).toEqual([6000]);

    // present: zero constructions
    wsConstructions.length = 0;
    ipc = makeIpc();
    registerBrowserSensorHandlers(ipc, deps({ sensor: { discover: async () => report } }));
    await call(ipc, "browser-sensor:scan");
    expect(wsConstructions).toHaveLength(0);
  });
});

describe("B: browser-sensor:command channel contracts", () => {
  test("B4 'no cmd' guard fires before any I/O — reportProvider never called, never throws", async () => {
    const ipc = makeIpc();
    let providerCalls = 0;
    const d = deps({
      reportProvider: async () => {
        providerCalls++;
        return { browsers: [] };
      },
    });
    registerBrowserSensorHandlers(ipc, d);
    const out = await call(ipc, "browser-sensor:command", { targetId: "t1" }); // no cmd
    expect(out).toEqual({ ok: false, error: "no cmd" });
    expect(providerCalls).toBe(0);
    expect(resolveCalls).toHaveLength(0);
    expect(execCalls).toHaveLength(0);
  });

  test("B5 null payload → same early guard (payload || {}), zero I/O", async () => {
    const ipc = makeIpc();
    const d = deps({ reportProvider: async () => ({ browsers: [] }) });
    registerBrowserSensorHandlers(ipc, d);
    const out = await call(ipc, "browser-sensor:command", null);
    expect(out).toEqual({ ok: false, error: "no cmd" });
    expect(resolveCalls).toHaveLength(0);
  });

  test("B6 target resolution failure envelope — error + candidates passed through, executeCommand never reached", async () => {
    const ipc = makeIpc();
    resolveImpl = () => ({ error: "no match", candidates: [{ targetId: "c1" }] });
    registerBrowserSensorHandlers(ipc, deps());
    const out = await call(ipc, "browser-sensor:command", { cmd: "navigate", targetId: "nope" });
    expect(out).toEqual({ ok: false, error: "no match", candidates: [{ targetId: "c1" }] });
    expect(execCalls).toHaveLength(0);
  });

  test("B6b resolved:null → fallback 'target not found' error with candidates null", async () => {
    const ipc = makeIpc();
    resolveImpl = () => null;
    registerBrowserSensorHandlers(ipc, deps());
    const out = await call(ipc, "browser-sensor:command", { cmd: "navigate", targetId: "nope" });
    expect(out).toEqual({ ok: false, error: "target not found", candidates: null });
  });

  test("B7 selector precedence — p.selector verbatim when present, else { targetId }", async () => {
    const ipc = makeIpc();
    resolveImpl = () => ({ browser: { debugPort: 9222 }, tab: { targetId: "t1" } });
    registerBrowserSensorHandlers(ipc, deps());
    await call(ipc, "browser-sensor:command", {
      cmd: "navigate",
      selector: { title: "Docs" },
      targetId: "ignored-when-selector-present",
    });
    expect(resolveCalls[0].sel).toEqual({ title: "Docs" });

    await call(ipc, "browser-sensor:command", { cmd: "navigate", targetId: "t9" });
    expect(resolveCalls[1].sel).toEqual({ targetId: "t9" });
  });

  test("B8 close double-gate — allowDestructive === (cmd==='close' && confirmClose===true)", async () => {
    const ipc = makeIpc();
    resolveImpl = () => ({ browser: { debugPort: 9222 }, tab: { targetId: "t1" } });
    registerBrowserSensorHandlers(ipc, deps());

    await call(ipc, "browser-sensor:command", { cmd: "close", targetId: "t1" }); // no confirm
    expect(execCalls[0].opts.allowDestructive).toBe(false);

    await call(ipc, "browser-sensor:command", { cmd: "close", targetId: "t1", confirmClose: true });
    expect(execCalls[1].opts.allowDestructive).toBe(true);

    await call(ipc, "browser-sensor:command", { cmd: "navigate", targetId: "t1", confirmClose: true });
    expect(execCalls[2].opts.allowDestructive).toBe(false); // non-close never destructive
  });

  test("B9 success passthrough — executeCommand result verbatim, SAME injected transports instance for both senders, thumbDir passthrough", async () => {
    const ipc = makeIpc();
    resolveImpl = () => ({ browser: { debugPort: 9222 }, tab: { targetId: "t1" } });
    execImpl = async () => ({ ok: true, navigated: true, url: "https://yoy.ai" });
    registerBrowserSensorHandlers(ipc, deps());
    const out = await call(ipc, "browser-sensor:command", {
      cmd: "navigate",
      targetId: "t1",
      params: { url: "https://yoy.ai" },
    });

    expect(out).toEqual({ ok: true, navigated: true, url: "https://yoy.ai" });
    expect(execCalls).toHaveLength(1);
    const rec = execCalls[0];
    expect(rec.browser).toEqual({ debugPort: 9222 });
    expect(rec.tab).toEqual({ targetId: "t1" });
    expect(rec.cmd).toBe("navigate");
    expect(rec.params).toEqual({ url: "https://yoy.ai" });
    // both CDP senders bound to the SAME injected instance (no double construction)
    expect(rec.opts.sendToTab).toBe(wsMock.sendToTab);
    expect(rec.opts.sendToBrowser).toBe(wsMock.sendToBrowser);
    expect(rec.opts.thumbDir).toBe("/injected/thumb/dir");
    expect(wsConstructions).toHaveLength(0);
  });

  test("B10 executeCommand throw → channel catch envelope { ok:false, error }, never rejects", async () => {
    const ipc = makeIpc();
    resolveImpl = () => ({ browser: { debugPort: 9222 }, tab: { targetId: "t1" } });
    execImpl = async () => {
      throw new Error("cdp dead");
    };
    registerBrowserSensorHandlers(ipc, deps());
    const out = await call(ipc, "browser-sensor:command", { cmd: "navigate", targetId: "t1" });
    expect(out).toEqual({ ok: false, error: "cdp dead" });
  });
});
