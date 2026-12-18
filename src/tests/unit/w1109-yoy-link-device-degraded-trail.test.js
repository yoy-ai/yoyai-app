import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, test, expect, vi, afterEach } from "vitest";

/**
 * W1109 — yoy-link-device-methods: 6 swallowed errors on the device/phone
 * session path now record a BOUNDED degraded trail.
 *
 * Before: `/* ignore *\/` / empty `{}` — a phone session could wedge (close,
 * ping, ack, topic-control parse, dedupe evict, pairing-expired notice) with
 * zero evidence anywhere. Census: 6 EMPTY sites in this file.
 * After: every site calls module-scope logError(code, err) — once per code,
 * capped at 10 codes, reporting only err.code || err.name (never .message,
 * which can carry room tokens / absolute paths).
 */
const nodeRequire = createRequire(import.meta.url);
const MOD = path.resolve(__dirname, "../../chatroom/yoy-link-device-methods.js");
const SRC = fs.readFileSync(MOD, "utf8");
// [re-anchor 2026-11-18 beat0548] debt 9.0 carved the phone-message family out of
// device-methods.js: topic_control_parse + group_forward_send now live in
// yoy-link-phone-message-methods.js. The static census therefore reads the owner
// FAMILY (both files). Guarantee unchanged: every code must be wired exactly once,
// so deleting any site still re-reds this test.
const MOD_PHONE = path.resolve(__dirname, "../../chatroom/yoy-link-phone-message-methods.js");
const SRC_FAMILY = SRC + fs.readFileSync(MOD_PHONE, "utf8");
const logger = nodeRequire("../../runtime/logger.js");

const CODES = [
  "device_ws_close",
  "device_ping_send",
  "pairing_expired_fetch",
  "pairing_expired_notice",
  "topic_control_parse",
  "recent_msg_ids_evict",
  "phone_ack_send",
  // [2026-11-14 debt sweep] last 5 empty sinks in this file were still silent:
  // _deferDeviceTask timer body, reconnect toast, _detachDeviceWs listener
  // removal, token-rotated WS send, group-chat forward. Same one owner, no new
  // mechanism — ast_empty in this file is now 0.
  "defer_device_task",
  "reconnect_toast",
  "device_ws_listener_detach",
  "token_rotated_ws_send",
  "group_forward_send",
];

function makeHandler(deps = {}) {
  const H = function YOYLinkHandler() {};
  H.prototype.deviceSessions = new Map();
  H.prototype.registeredDevices = [];
  H.prototype.pendingInvites = [];
  H.prototype._deviceSessionState = new Map();
  const { applyYoyLinkDeviceMethods } = nodeRequire(MOD);
  applyYoyLinkDeviceMethods(H, { MAX_DEVICES: 4, WebSocket: { OPEN: 1 }, ...deps });
  return H;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("W1109 static contract", () => {
  test("no unreported empty catch remains (audit sentinels excluded)", () => {
    const all = SRC.match(/catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?\}/g) || [];
    // The audit script exempts explicit non-fatal/best-effort sentinels; the
    // only survivor here must be that documented one, never an "ignore".
    const bare = all.filter((s) => !/non-fatal|best-effort|safe to ignore|intentional|cleanup|expected/i.test(s));
    expect(bare).toEqual([]);
    // [re-anchor 2026-11-10 #1583 → main] main's W1110-A23 sweep added two
    // documented best-effort catches AFTER this PR branched (_deferDeviceTask
    // timer body + _detachDeviceWs listener cleanup): 1 → 3, all documented
    // sentinels, zero bare. device_ws_close itself moved INTO _detachDeviceWs.
    // [re-anchor 2026-11-11 test-debt] removed dead toBe(1) assertions left
    // behind by the #1583 re-anchor (contradictory: 3 then 1).
    // [2026-11-14 debt sweep] the last 3 documented sentinels (_deferDeviceTask,
    // _detachDeviceWs, token-rotated ws.send) now report through the same
    // logError owner, so there is no empty catch left in this file at all.
    expect(all).toEqual([]);
  });

  test("all 7 swallowed-error codes are wired", () => {
    for (const c of CODES) {
      expect(SRC_FAMILY).toContain(`logError('${c}'`);
    }
    // [re-anchor 2026-11-11] device_ws_close is legitimately wired at TWO
    // sites now (terminate/close in _detachDeviceWs + session.ws.close in
    // _closeDeviceSession) — both trailed. 7 codes, 8 sites.
    // [re-anchor 2026-11-12 -> main] main carries the explicit [W1110-A23]
    // design decision inside _closeDeviceSession: _detachDeviceWs owns the
    // close primitive (terminate -> close fallback) and a duplicate
    // session.ws.close() there raced against reconnect timers, so the second
    // logError('device_ws_close') site was deliberately retired. Codes stay
    // 7, wired sites 8 -> 7 -- one site per code, no dead second site.
    const sites = SRC_FAMILY.match(/logError\('/g) || [];
    expect(sites.length).toBe(CODES.length);
  });

  test("trail helper is bounded, deduped and never logs err.message", () => {
    const helper = SRC.slice(SRC.indexOf("function logError("), SRC.indexOf("function applyYoyLinkDeviceMethods"));
    expect(helper).toContain("_degradedCodes.has(code)");
    // 12 codes are wired; the cap must exceed the vocabulary or the newest
    // sinks could never emit (the exact silent-drop class this trail removes).
    expect(helper).toContain("_degradedCodes.size >= 16");
    expect(helper).toContain("err.code || err.name");
    expect(helper).not.toContain(".message");
    expect(helper).toContain("_degradedTrailFailures += 1");
  });
});

describe("W1109 runtime trail", () => {
  test("ws.close() throw records ONE warn, then dedupes the code", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const H = makeHandler();
    const h = new H();
    const token = "room-SECRET-TOKEN-9f3a";
    h.deviceSessions.set(token, {
      ws: {
        close() {
          throw new Error("close failed at /Users/boss/secret " + token);
        },
      },
      connected: true,
      reconnectTimer: null,
      pingTimer: null,
    });

    expect(() => h._closeDeviceSession(token)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("device_ws_close");
    expect(line).not.toContain("SECRET");
    expect(line).not.toContain("/Users/boss");

    // same code on a fresh session -> deduped, no second line
    const h2 = new H();
    h2.deviceSessions.set("t2", {
      ws: {
        close() {
          throw new Error("again");
        },
      },
      connected: true,
      reconnectTimer: null,
      pingTimer: null,
    });
    h2._closeDeviceSession("t2");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("ping send throw is traced and never escapes the interval callback", () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const H = makeHandler();
    const h = new H();
    const session = {
      ws: {
        readyState: 1,
        send() {
          throw new Error("send boom SECRET");
        },
      },
      pingTimer: null,
      _lastPong: Date.now(),
      deviceId: "dev-1",
    };
    h._startDevicePing(session);
    expect(() => vi.advanceTimersByTime(30000)).not.toThrow();
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("device_ping_send"))).toBe(true);
    expect(lines.join(" ")).not.toContain("SECRET");
    h._stopDevicePing(session);
  });

  test("a throwing logger cannot kill the session path", () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {
      throw new Error("logger down");
    });
    const H = makeHandler();
    const h = new H();
    h.deviceSessions.set("t3", {
      ws: {
        close() {
          throw new Error("x");
        },
      },
      connected: true,
      reconnectTimer: null,
      pingTimer: null,
    });
    expect(() => h._closeDeviceSession("t3")).not.toThrow();
  });
});
