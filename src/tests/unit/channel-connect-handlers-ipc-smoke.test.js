// channel-connect-handlers-ipc-smoke.test.js — [2026-11-09] P3 smoke gap (Hugo, C778 Ring 3)
//
// WHY THIS EXISTS:
// Fresh disk census (2026-11-09 13:40), re-derived from source, NOT cached:
//   src/ipc/channel-connect-handlers.js = 14 ipcMain.handle calls, ZERO contract
//   coverage. The only "ref" in tests/ was a COMMENT (line 130 of
//   ipc-critical-smoke.test.js: "// ── 2. channel-connect-h…") — a section banner.
// This file is the CONNECT/SEND surface for whatsapp, messenger, line, twilio,
// wechat/weixin (+QR), qq, kakaotalk, teams, googlechat. If a channel silently
// drops out of registration the whole integration disappears with zero red tests.
//
// WHAT THIS GUARDS (outside contract only — no internals, no behaviour change):
// 1. module exports register as a function
// 2. registering on a fresh ipcMain wires EXACTLY the 14 known channels, in order
// 3. every registered value is a callable function
// 4. registering twice records the same channel set (deterministic re-registration)
// 5. registration does not throw with minimal deps
//
// NOTE: this module lazy-requires ../chatroom/weixin INSIDE register(), and only
// constructs WeixinHandler inside the weixin-qr handlers — never at registration.
const { register } = require("../../ipc/channel-connect-handlers");

const EXPECTED_CHANNELS = [
  "connect-whatsapp",
  "send-whatsapp",
  "connect-messenger",
  "connect-line",
  "connect-twilio",
  "send-twilio-sms",
  "connect-wechat",
  "connect-weixin",
  "weixin-get-qr",
  "weixin-check-qr",
  "connect-qq",
  "connect-kakaotalk",
  "connect-teams",
  "connect-googlechat",
];

// [L115 c11efead-pair fold] hand-copied ipcMain double -> ipc-fixture owner
// (../helpers/ipc-fixture.js makeIpcMap). Local alias keeps call sites.
const { makeIpcMap: makeIpcMain } = require("../helpers/ipc-fixture.js");

function makeDeps(overrides = {}) {
  const base = { ...overrides };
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

describe("channel-connect-handlers — IPC registration contract", () => {
  it("exports register as a function", () => {
    expect(typeof register).toBe("function");
  });

  it("registers exactly the 14 known channels, in source order", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    expect(ipcMain.order).toEqual(EXPECTED_CHANNELS);
  });

  it("has no unexpected extras beyond the known channel set", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    expect(new Set(ipcMain.handlers.keys())).toEqual(new Set(EXPECTED_CHANNELS));
    expect(ipcMain.handlers.size).toBe(EXPECTED_CHANNELS.length);
  });

  it("every registered handler is a function", () => {
    const ipcMain = makeIpcMain();
    register(ipcMain, makeDeps());
    for (const [channel, fn] of ipcMain.handlers) {
      expect(typeof fn, `${channel} should be callable`).toBe("function");
    }
  });

  it("registration is deterministic across two fresh ipcMain instances", () => {
    const a = makeIpcMain();
    const b = makeIpcMain();
    register(a, makeDeps());
    register(b, makeDeps());
    expect(a.order).toEqual(b.order);
  });

  it("does not throw on a minimal deps object", () => {
    const ipcMain = makeIpcMain();
    expect(() => register(ipcMain, makeDeps())).not.toThrow();
  });
});
