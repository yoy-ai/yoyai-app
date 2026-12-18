// qa-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C781 Ring 5)
//
// WHY THIS EXISTS — fresh disk census (2026-11-09 15:05, re-derived from
// src/ipc on disk, NOT cached from C780):
//   src/ipc/qa-handlers.js = 24,213 bytes, 13 ipcMain.handle calls,
//   ZERO references from any *ipc-smoke* test file.
//
// HONESTY NOTE (census correction, this is why the claim below is precise):
//   p925-f8-nerve-getstatus.test.js DOES register this whole module on a mock
//   ipcMain — but only as a side-effect of the #925 F8 nerve regression fix, and
//   it pins exactly ONE channel (nerve:get-status). The other 11 channels, the
//   EXACT source order, the no-unexpected-extras Set, and the two-fresh-ipcMain
//   determinism contract have never been asserted anywhere.
//   ipc-critical-smoke.test.js does NOT list this module (no minHandlers entry).
//   => Accurate statement: qa-handlers has NO FULL registration contract. That
//      is not the same as "zero references", and this file says so out loud
//      rather than dressing a partial gap up as a total one.
//
// BLAST RADIUS if a channel is silently renamed/unregistered here:
//   - the entire QA eval harness (qa-self-chat-run, qa-memory-behavioral-run)
//   - nerve health UI (nerve:get-status, nerve:trigger-heal)
//   - app identity / build drift banner (get-build-info, get-brand,
//     get-build-config, get-config)
//   - every paste/upload attachment path (media-normalize)
//   ...and no other test would go red.
//
// WHAT THIS GUARDS (outside contract only — no internals, no behaviour change):
//  1. the module exports its register function
//  2. registering on a fresh ipcMain wires EXACTLY the 13 known channels, in order
//  3. no unexpected extras (Set equality + size)
//  4. every registered value is a callable function
//  5. registration is deterministic across two fresh ipcMain instances
//  6. registration does not throw on a minimal deps object
//  7. handle-only surface: NO ipcMain.on listeners
//  8. get-config returns the REAL loadConfig() payload (identity, not a copy)
//  9. qa-log-event really delegates to telemetry.logEvent, defaulting
//     process -> "renderer" and honouring meta.process
// 10. qa-log-event never fakes success when telemetry is missing
// 11. media-normalize delegates to normalizeIncomingDataUri with the exact
//     mapped payload and fires the right telemetry event kind
// 12. media-normalize never leaks a dep exception to the renderer
//
// No disk writes, no network, no timers, no relaunch, no internals.
const { registerQaHandlers } = require("../../ipc/qa-handlers");

// True source order, extracted with:
//   grep -nE 'ipcMain\.(handle|on)\(' src/ipc/qa-handlers.js
const EXPECTED_CHANNELS = [
  // ── Nerve ──
  "nerve:get-status",
  "nerve:trigger-heal",
  // ── Config ──
  "get-config",
  // ── Approval scope notice: take-once (2026-11-24, eb8d36a4e #4624) ──
  // Hands the narrowed-grants count to the renderer once, then clears it.
  "approval-scope-notice:take",
  // ── Build identity (version + commit + drift) ──
  "get-build-info",
  // ── Brand (dual-brand) ──
  "get-brand",
  "get-build-config",
  // ── QA telemetry ──
  "qa-log-event",
  "qa-get-run-context",
  "qa-get-runtime-wiring",
  // ── QA self-chat / memory behavioural ──
  "qa-self-chat-run",
  "qa-memory-behavioral-run",
  // ── Media normalize ──
  "media-normalize",
];

// [L115 32c9366c-pair fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcMapOn). Local alias keeps call sites.
const { makeIpcMapOn: makeIpcMain } = require("../helpers/ipc-fixture.js");

// Minimal deps: registration destructures
// { telemetry, getChatroomRelay, getAgentRuntime, getChatroomRelayInitialized,
//   aiEnabled, fs, path, app, normalizeIncomingDataUri, DATA_DIR, HQ_CONFIG,
//   loadConfig }
// Unknown keys resolve to inert stubs so a future dep addition cannot explode
// at registration time.
function makeDeps(overrides) {
  const base = {
    telemetry: null,
    getChatroomRelay: () => null,
    getAgentRuntime: () => null,
    getChatroomRelayInitialized: () => false,
    aiEnabled: () => false,
    fs: {
      existsSync: () => false,
      readdirSync: () => [],
      readFileSync: () => "",
      mkdirSync: () => {},
      writeFileSync: () => {},
    },
    path: {
      join: (...parts) => parts.join("/"),
      dirname: (p) => String(p).replace(/\/[^/]*$/, ""),
    },
    app: { getPath: () => "/tmp/yoy-smoke-userdata" },
    normalizeIncomingDataUri: () => ({}),
    DATA_DIR: "/tmp/yoy-smoke-data",
    HQ_CONFIG: null,
    loadConfig: () => ({}),
    ...(overrides || {}),
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === "then") return undefined;
      const stub = () => undefined;
      target[key] = stub;
      return stub;
    },
    has() {
      return true;
    },
  });
}

describe("qa-handlers — IPC registration contract", () => {
  it("exports registerQaHandlers as a function", () => {
    expect(typeof registerQaHandlers).toBe("function");
  });

  it("registers exactly the 13 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
    expect(ipcMain.order.length).toBe(13);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, channel + " should be callable").toBe("function");
    }
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    registerQaHandlers(a, makeDeps());
    registerQaHandlers(b, makeDeps());
    expect(a.order).toEqual(b.order);
    expect(new Set(a.handlers.keys())).toEqual(new Set(b.handlers.keys()));
  });

  it("does not throw on a minimal deps object", () => {
    const ipcMain = makeIpcMain();
    expect(() => registerQaHandlers(ipcMain, makeDeps())).not.toThrow();
  });

  it("registers a handle-only surface — NO ipcMain.on listeners", () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps());
    expect(ipcMain.onCalls).toEqual([]);
  });
});

// ── Minimal BEHAVIOUR + error-contract asserts (C781 ring 5)
// Registration order alone cannot catch a handler that is WIRED BUT DOES
// NOTHING — the E01 class (returns success while doing nothing). These pin the
// outside behaviour of the highest-risk surfaces: app identity (get-config),
// the QA telemetry sink every eval run depends on, and the single funnel that
// every paste/upload attachment passes through (media-normalize).
describe("qa-handlers — behaviour + error contract", () => {
  it("get-config returns the REAL loadConfig() payload (identity, not a copy)", () => {
    const cfg = { personality: { aiName: "Boss" }, marker: [1, 2, 3] };
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps({ loadConfig: () => cfg }));
    const out = ipcMain.handlers.get("get-config")({});
    expect(out).toBe(cfg);
  });

  it("qa-log-event really delegates to telemetry.logEvent, defaulting process to renderer", async () => {
    const calls = [];
    const ipcMain = makeIpcMain();
    registerQaHandlers(
      ipcMain,
      makeDeps({
        telemetry: {
          logEvent: (...args) => {
            calls.push(args);
            return { success: true, logged: true };
          },
        },
      }),
    );
    const fn = ipcMain.handlers.get("qa-log-event");

    const res = await fn({}, { eventType: "evt_a", payload: { a: 1 } });
    expect(res).toEqual({ success: true, logged: true }); // real dep return, not a fake
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toBe("evt_a");
    expect(calls[0][1]).toEqual({ a: 1 });
    expect(calls[0][2]).toEqual({ process: "renderer" });

    // meta.process must survive (main-process callers tag themselves)
    await fn({}, { eventType: "evt_b", meta: { process: "main", extra: 7 } });
    expect(calls.length).toBe(2);
    expect(calls[1][2]).toEqual({ process: "main", extra: 7 });
  });

  it("qa-log-event never fakes success when telemetry is missing", async () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(ipcMain, makeDeps({ telemetry: null }));
    const fn = ipcMain.handlers.get("qa-log-event");

    const noTelemetry = await fn({}, { eventType: "evt" });
    expect(noTelemetry.success).toBe(false);
    expect(typeof noTelemetry.error).toBe("string");
    expect(noTelemetry.error.length).toBeGreaterThan(0);

    const noEventType = await fn({}, {});
    expect(noEventType.success).toBe(false);
  });

  it("media-normalize delegates to normalizeIncomingDataUri with the exact mapped payload", async () => {
    const seen = [];
    const events = [];
    const media = { id: "m-1", mimeType: "image/png" };
    const ipcMain = makeIpcMain();
    registerQaHandlers(
      ipcMain,
      makeDeps({
        DATA_DIR: "/data",
        normalizeIncomingDataUri: (args) => {
          seen.push(args);
          return media;
        },
        telemetry: {
          logEvent: (name, payload) => {
            events.push([name, payload]);
          },
        },
      }),
    );

    const out = await ipcMain.handlers.get("media-normalize")(
      {},
      {
        source: "paste",
        dataUri: "data:image/png;base64,AAA",
        name: "a.png",
        mimeType: "image/png",
        provider: "p1",
        model: "m1",
        originalUrl: "https://example.invalid/x.png",
        isRemote: true,
        isSigned: true,
        prompt: "describe",
      },
    );

    expect(out).toEqual({ success: true, media });
    expect(out.media).toBe(media); // identity, not a copy — proves real delegation
    expect(seen).toEqual([
      {
        dataDir: "/data",
        source: "paste",
        dataUri: "data:image/png;base64,AAA",
        name: "a.png",
        mimeType: "image/png",
        provider: "p1",
        model: "m1",
        originalUrl: "https://example.invalid/x.png",
        isRemote: true,
        isSigned: true,
        prompt: "describe",
      },
    ]);
    // side-effect contract: paste -> attachment_normalized, and mimeType recorded
    expect(events.length).toBe(1);
    expect(events[0][0]).toBe("attachment_normalized");
    expect(events[0][1]).toEqual({ source: "paste", mimeType: "image/png" });
  });

  it("media-normalize never leaks a dep exception to the renderer", async () => {
    const ipcMain = makeIpcMain();
    registerQaHandlers(
      ipcMain,
      makeDeps({
        normalizeIncomingDataUri: () => {
          throw new Error("decode failed");
        },
      }),
    );
    const out = await ipcMain.handlers.get("media-normalize")({}, { dataUri: "x" });
    expect(out).toEqual({ success: false, error: "decode failed" });
  });
});
