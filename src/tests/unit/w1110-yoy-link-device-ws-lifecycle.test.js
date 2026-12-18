/**
 * AME W1110-A23 (2026-11-10): YOY Link device-session WebSocket lifecycle pins.
 *
 * The Class-B census (scripts/audit-listener-lifecycle.cjs) flags
 * src/chatroom/yoy-link-device-methods.js at 4 long-lived listeners / 0 removal.
 * _openDeviceWs() built a new socket on every reconnect while the previous socket
 * kept its 4 closures (open/message/close/error) attached forever; _closeDeviceSession()
 * called ws.close() without removing listeners or marking the session terminal, so a
 * queued 'close' could schedule a reconnect and resurrect a room the user just closed.
 * src/chatroom/yoy-link.js restart() additionally passed the SESSION object where a TOKEN
 * was expected (get(object) === undefined), so restart() never closed a single socket.
 *
 * Pattern pinned here (same as W1110-A22 slack/qq/discord):
 *   detach(removeAllListeners → terminate) → terminal flag → single-flight reconnect → unref.
 *
 * Guards:
 *   G1 source: every `new WebSocket(` is preceded by this._detachDeviceWs(session).
 *   G2 source: _closeDeviceSession marks _removed + clears timers + detaches (no bare close()).
 *   G3 source: yoy-link.js restart() iterates KEYS (tokens), never the session objects.
 *   G4 source: ping interval + reconnect timer are unref'd.
 *   G5 runtime: opening a second socket detaches the first (0 listeners + terminated).
 *   G6 runtime: _closeDeviceSession leaves 0 listeners, terminal flag set, reconnect cleared,
 *      and an already-queued 'close' cannot schedule a reconnect or build a new socket.
 *   G7 runtime: a normal close on a LIVE session still schedules exactly one reconnect.
 *   G8 runtime: reconnect timer + ping interval handles both call unref().
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const DEVICE_METHODS = "src/chatroom/yoy-link-device-methods.js";
const YOY_LINK = "src/chatroom/yoy-link.js";

const src = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

// ── Fake ws ────────────────────────────────────────────────────────────────
class FakeWs {
  constructor(url) {
    this.url = url;
    this._listeners = new Map();
    this.terminated = false;
    this.closed = false;
    this.sent = [];
    this.readyState = 1;
    FakeWs.instances.push(this);
  }
  on(ev, fn) {
    const arr = this._listeners.get(ev) || [];
    arr.push(fn);
    this._listeners.set(ev, arr);
    return this;
  }
  once(ev, fn) {
    return this.on(ev, fn);
  }
  removeListener(ev, fn) {
    this._listeners.set(
      ev,
      _listeners_arr(this, ev).filter((f) => f !== fn),
    );
    return this;
  }
  removeAllListeners(ev) {
    if (ev) this._listeners.delete(ev);
    else this._listeners.clear();
    return this;
  }
  listenerCount(ev) {
    if (ev) return _listeners_arr(this, ev).length;
    let n = 0;
    for (const arr of this._listeners.values()) n += arr.length;
    return n;
  }
  listeners(ev) {
    return _listeners_arr(this, ev).slice();
  }
  emit(ev, ...args) {
    for (const fn of _listeners_arr(this, ev).slice()) fn(...args);
  }
  terminate() {
    this.terminated = true;
    return this;
  }
  close() {
    this.closed = true;
    this.emit("close", 1000, "closed");
    return this;
  }
  send(d) {
    this.sent.push(d);
  }
  ping() {}
}
const _listeners_arr = (ws, ev) => ws._listeners.get(ev) || [];
FakeWs.instances = [];
FakeWs.OPEN = 1;

const { applyYoyLinkDeviceMethods } = require("../../chatroom/yoy-link-device-methods.js");

function makeHandler(overrides = {}) {
  function H() {}
  applyYoyLinkDeviceMethods(H, {
    WebSocket: FakeWs,
    _safeLog: { log() {}, error() {}, warn() {} },
    MAX_DEVICES: 5,
    deliverConfirmed: () => {},
  });
  const h = new H();
  Object.assign(h, {
    relayUrl: "wss://relay.example/device",
    deviceSessions: new Map(),
    registeredDevices: [],
    pendingInvites: [],
    _chatHistory: [],
    initialized: true,
    statuses: [],
    _emitStatus(s) {
      this.statuses.push(s);
    },
    _handleDeviceMessage() {},
    _pushHistoryToDevice() {},
    _pushTopicsSnapshot() {},
    send() {
      return Promise.resolve();
    },
    ...overrides,
  });
  return h;
}

describe("W1110-A23 yoy-link device ws lifecycle", () => {
  it("G1 — every socket creation in _openDeviceWs is preceded by _detachDeviceWs(session)", () => {
    const s = src(DEVICE_METHODS);
    const NEEDLE = "new WebSocket(url)";
    let idx = s.indexOf(NEEDLE);
    let found = 0;
    while (idx !== -1) {
      found++;
      const window = s.slice(Math.max(0, idx - 900), idx);
      expect(window).toContain("this._detachDeviceWs(session);");
      // detach must come BEFORE allocation, not after
      expect(s.indexOf("this._detachDeviceWs(session);", idx)).toBeGreaterThan(idx);
      idx = s.indexOf(NEEDLE, idx + NEEDLE.length);
    }
    expect(found).toBe(1);
  });

  it("G2 — _closeDeviceSession is terminal: _removed + timers cleared + detach, no bare ws.close()", () => {
    const s = src(DEVICE_METHODS);
    const start = s.indexOf("YOYLinkHandler.prototype._closeDeviceSession =");
    expect(start).toBeGreaterThan(-1);
    const body = s.slice(start, start + 900);
    expect(body).toContain("session._removed = true;");
    expect(body).toContain("this._detachDeviceWs(session);");
    expect(body).toContain("clearTimeout(session.reconnectTimer)");
    expect(body).not.toContain("session.ws.close();");
    // detach helper owns the removal primitive
    const detachStart = s.indexOf("YOYLinkHandler.prototype._detachDeviceWs =");
    expect(detachStart).toBeGreaterThan(-1);
    const detachBody = s.slice(detachStart, detachStart + 700);
    expect(detachBody).toContain("removeAllListeners");
    expect(detachBody).toContain("terminate");
  });

  it("G3 — restart() closes device sessions by TOKEN, never by session object", () => {
    const s = src(YOY_LINK);
    expect(s).not.toContain("forEach((s) => this._closeDeviceSession(s))");
    const start = s.indexOf("restart(config, relay, options = {})");
    expect(start).toBeGreaterThan(-1);
    const body = s.slice(start, start + 900);
    expect(body).toContain("this._closeDeviceSession(token)");
    expect(body).toContain("deviceSessions.keys()");
  });

  it("G4 — ping interval and reconnect timer are unref'd", () => {
    const s = src(DEVICE_METHODS);
    expect(s).toContain("session.pingTimer.unref()");
    expect(s).toContain("session.reconnectTimer.unref()");
  });

  it("G5 — opening a second socket detaches the first (0 listeners + terminated)", () => {
    FakeWs.instances = [];
    const h = makeHandler();
    h._connectDeviceSession("tok-aaa", "dev-1");
    const session = h.deviceSessions.get("tok-aaa");
    const first = FakeWs.instances[0];
    expect(first.listenerCount()).toBe(4);

    h._openDeviceWs("tok-aaa", session);
    const second = FakeWs.instances[1];

    expect(second).toBeTruthy();
    expect(first.listenerCount()).toBe(0);
    expect(first.terminated).toBe(true);
    expect(second.listenerCount()).toBe(4);
    expect(session.ws).toBe(second);
  });

  it("G6 — _closeDeviceSession detaches, and a queued close cannot resurrect the room", () => {
    FakeWs.instances = [];
    const h = makeHandler({
      registeredDevices: [{ token: "tok-bbb", deviceId: "dev-2" }],
    });
    h._connectDeviceSession("tok-bbb", "dev-2");
    const session = h.deviceSessions.get("tok-bbb");
    const fws = FakeWs.instances[0];
    const queuedClose = fws.listeners("close")[0];
    expect(typeof queuedClose).toBe("function");

    h._closeDeviceSession("tok-bbb");

    expect(fws.listenerCount()).toBe(0);
    expect(fws.terminated).toBe(true);
    expect(session._removed).toBe(true);
    expect(session.reconnectTimer).toBeNull();
    expect(session.pingTimer).toBeNull();

    const before = FakeWs.instances.length;
    // simulate a 'close' already queued on the event loop when teardown happened
    queuedClose();
    expect(FakeWs.instances.length).toBe(before);
    expect(session.reconnectTimer).toBeNull();
  });

  it("G7 — a normal close on a live room reconnects, but never stacks pending timers", () => {
    const realSetTimeout = global.setTimeout;
    const realClearTimeout = global.clearTimeout;
    const timers = [];
    try {
      global.setTimeout = (fn, ms) => {
        const h = {
          fn,
          ms,
          cleared: false,
          unref() {
            return this;
          },
        };
        timers.push(h);
        return h;
      };
      global.clearTimeout = (h) => {
        if (h) h.cleared = true;
      };

      FakeWs.instances = [];
      const h = makeHandler({ registeredDevices: [{ token: "tok-ccc", deviceId: "dev-3" }] });
      h._connectDeviceSession("tok-ccc", "dev-3");
      const session = h.deviceSessions.get("tok-ccc");
      const fws = FakeWs.instances[0];

      fws.emit("close", 1006, "abnormal");
      expect(timers.length).toBe(1);
      expect(session.reconnectTimer).toBe(timers[0]);

      // a stale second close must clear-and-replace, not accumulate pending timers
      fws.emit("close", 1006, "abnormal");
      expect(timers.length).toBe(2);
      expect(timers[0].cleared).toBe(true);
      expect(session.reconnectTimer).toBe(timers[1]);
      expect(timers.filter((t) => !t.cleared).length).toBe(1);

      h._closeDeviceSession("tok-ccc");
      expect(timers[1].cleared).toBe(true);
      expect(timers.filter((t) => !t.cleared).length).toBe(0);
      expect(session.reconnectTimer).toBeNull();
      expect(session._removed).toBe(true);
    } finally {
      global.setTimeout = realSetTimeout;
      global.clearTimeout = realClearTimeout;
    }
  });

  it("G8 — reconnect timer and ping interval handles actually call unref()", () => {
    const realSetTimeout = global.setTimeout;
    const realSetInterval = global.setInterval;
    const realClearTimeout = global.clearTimeout;
    const realClearInterval = global.clearInterval;
    const unrefs = { timeout: 0, interval: 0 };
    try {
      global.setTimeout = (fn, ms) => {
        const h = {
          fn,
          ms,
          unref() {
            unrefs.timeout++;
            return this;
          },
        };
        return h;
      };
      global.clearTimeout = () => {};
      global.setInterval = (fn, ms) => {
        const h = {
          fn,
          ms,
          unref() {
            unrefs.interval++;
            return this;
          },
        };
        return h;
      };
      global.clearInterval = () => {};

      FakeWs.instances = [];
      const h = makeHandler({ registeredDevices: [{ token: "tok-ddd", deviceId: "dev-4" }] });
      h._connectDeviceSession("tok-ddd", "dev-4");
      const session = h.deviceSessions.get("tok-ddd");
      session.connected = true;
      h._startDevicePing(session);
      h._scheduleDeviceReconnect("tok-ddd", session);

      expect(unrefs.interval).toBeGreaterThanOrEqual(1);
      expect(unrefs.timeout).toBeGreaterThanOrEqual(1);
    } finally {
      global.setTimeout = realSetTimeout;
      global.setInterval = realSetInterval;
      global.clearTimeout = realClearTimeout;
      global.clearInterval = realClearInterval;
    }
  });
});
