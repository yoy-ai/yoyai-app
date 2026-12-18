/**
 * AME W1110-A22 (2026-11-10): chatroom WebSocket listener-lifecycle pins.
 *
 * The Class-B census (scripts/audit-listener-lifecycle.cjs) flags slack.js / qq.js
 * / discord.js at 4 long-lived listeners each with zero removal primitives. All
 * three reconnect by `this.ws = new WebSocket(url)` — the previous socket is
 * replaced WITHOUT removing its handlers, so a half-open socket keeps the channel
 * handler alive through 4 closures, and a stale "close" can schedule a second
 * reconnect (zombie socket). Fixed with the proven pattern:
 *   detach (removeAllListeners) → terminate → single-flight reconnect → unref.
 *
 * Guards:
 *   G1 source: every `new WebSocket(` is preceded by a `_detachWs()` call.
 *   G2 source: each file owns a removal primitive (removeAllListeners) + unref().
 *   G3 source: slack `_scheduleReconnect` bails when `!this.initialized`
 *      (stop()/restart() used to resurrect a dead socket — qq already had this).
 *   G4 runtime: discord connect() twice ⇒ first socket has 0 listeners + terminated.
 *   G5 runtime: discord close ⇒ exactly one reconnect timer; a 2nd close does not
 *      stack; stop() clears it.
 *   G6 runtime: slack `_detachWs` clears listeners + terminates; `_scheduleReconnect`
 *      is a no-op after stop().
 *   G7 runtime: qq `_detachWs` clears listeners + terminates; disconnect() detaches.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const FILES = ["src/chatroom/slack.js", "src/chatroom/qq.js", "src/chatroom/discord.js"];

// ── Fake ws, injected into the CJS cache BEFORE the handlers are required ──────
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
    const arr = this._listeners.get(ev) || [];
    this._listeners.set(
      ev,
      arr.filter((f) => f !== fn),
    );
    return this;
  }
  removeAllListeners(ev) {
    if (ev) this._listeners.delete(ev);
    else this._listeners.clear();
    return this;
  }
  listenerCount(ev) {
    if (ev) return (this._listeners.get(ev) || []).length;
    let n = 0;
    for (const arr of this._listeners.values()) n += arr.length;
    return n;
  }
  emit(ev, ...args) {
    for (const fn of (this._listeners.get(ev) || []).slice()) fn(...args);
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
FakeWs.instances = [];
FakeWs.OPEN = 1;
FakeWs.CLOSED = 3;

const wsPath = require.resolve("ws");
require.cache[wsPath] = {
  id: wsPath,
  filename: wsPath,
  loaded: true,
  exports: FakeWs,
  children: [],
  paths: [],
};

const { DiscordHandler } = require("../../chatroom/discord.js");
const { SlackHandler } = require("../../chatroom/slack.js");
const { QQHandler } = require("../../chatroom/qq.js");

const src = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("W1110-A22 chatroom ws listener lifecycle", () => {
  it("G1 — every `new WebSocket(` in the three handlers is preceded by _detachWs()", () => {
    const NEEDLE = "new WebSocket(";
    for (const rel of FILES) {
      const s = src(rel);
      let idx = s.indexOf(NEEDLE);
      let found = 0;
      while (idx !== -1) {
        found++;
        // detach must appear immediately before this creation site (not after)
        const window = s.slice(Math.max(0, idx - 300), idx);
        expect(window, rel + " detaches before socket creation at " + idx).toContain("this._detachWs();");
        idx = s.indexOf(NEEDLE, idx + NEEDLE.length);
      }
      expect(found, rel + " has at least one socket creation").toBeGreaterThan(0);
    }
  });

  it("G2 — each handler owns a removal primitive and unrefs its timers", () => {
    for (const rel of FILES) {
      const s = src(rel);
      expect(s).toContain("removeAllListeners()");
      expect(s).toContain("_detachWs()");
      expect(s.split("unref()").length - 1, rel + " unrefs its timers").toBeGreaterThanOrEqual(2);
    }
  });

  it("G3 — slack reconnect cannot resurrect a dead socket", () => {
    const s = src("src/chatroom/slack.js");
    const block = s.slice(s.indexOf("_scheduleReconnect()"));
    expect(block).toContain("if (!this.initialized) return;");
  });

  it("G4 — discord connect() twice leaves the first socket detached, not leaking", () => {
    FakeWs.instances.length = 0;
    const h = new DiscordHandler();
    h.initialized = true;
    h.connect("ws://first");
    const first = FakeWs.instances[0];
    expect(first.listenerCount("close")).toBeGreaterThan(0);

    h.connect("ws://second");
    const second = FakeWs.instances[1];

    expect(FakeWs.instances.length).toBe(2);
    expect(first.listenerCount()).toBe(0); // no listeners retained
    expect(first.terminated).toBe(true); // handle dropped, not half-open
    expect(second.listenerCount("close")).toBe(1);
    h.stop();
    expect(second.terminated).toBe(true);
  });

  it("G5 — discord close stacks at most one reconnect timer; stop() clears it", () => {
    FakeWs.instances.length = 0;
    const h = new DiscordHandler();
    h.initialized = true;
    h.connect("ws://gw");
    const ws = FakeWs.instances[0];

    ws.emit("close", 1006, "gone");
    const t1 = h._reconnectTimer;
    expect(t1).toBeTruthy();

    ws.emit("close", 1006, "gone again"); // stale double close
    expect(h._reconnectTimer).toBe(t1); // same timer, not stacked

    h.stop();
    expect(h._reconnectTimer).toBe(null);
    expect(ws.listenerCount("close")).toBe(0);
  });

  it("G6 — slack _detachWs clears listeners + terminates; no reconnect after stop()", () => {
    const h = new SlackHandler();
    const ws = new FakeWs("ws://slack");
    h.ws = ws;
    h.connected = true;
    ws.on("open", () => {});
    ws.on("message", () => {});
    ws.on("close", () => {});
    ws.on("error", () => {});
    expect(ws.listenerCount()).toBe(4);

    h._detachWs();
    expect(ws.listenerCount()).toBe(0);
    expect(ws.terminated).toBe(true);
    expect(h.ws).toBe(null);
    expect(h.connected).toBe(false);

    h.initialized = false; // as after stop()
    h._scheduleReconnect();
    expect(h.reconnectTimer).toBe(null);
  });

  it("G7 — qq _detachWs clears listeners + terminates; disconnect() detaches", () => {
    const h = new QQHandler();
    const ws = new FakeWs("ws://qq");
    h.ws = ws;
    h.connected = true;
    ws.on("open", () => {});
    ws.on("message", () => {});
    ws.on("close", () => {});
    ws.on("error", () => {});

    h.disconnect();
    expect(ws.listenerCount()).toBe(0);
    expect(ws.terminated).toBe(true);
    expect(h.ws).toBe(null);
    expect(h.connected).toBe(false);
  });
});
