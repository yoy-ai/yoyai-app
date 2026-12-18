/**
 * AME W1110-A23 (2026-11-10): WeCom channel — SDK client listener-lifecycle pins.
 *
 * The Class-B census (scripts/audit-listener-lifecycle.cjs) flags
 * src/chatroom/wecom.js at 8 long-lived listeners on `this.client` (the
 * @wecom/aibot-node-sdk WSClient) with zero removal primitives. `_connect()`
 * built a *new* WSClient every time without settling the previous one, and
 * `disconnect()` only called `client.disconnect()` — it never removed the 8
 * handler closures and never dropped the reference. The SDK's own disconnect()
 * early-returns when `started === false`, so a client that failed to start kept
 * its heartbeat/reconnect timers AND its listeners.
 *
 * Fixed with the proven settle-once pattern:
 *   _detachClient(): null the ref → SDK disconnect() → removeAllListeners()
 *   _connect():      single-flight guard + detach before `new WSClient(`
 *   disconnect():    routed through _detachClient()
 *
 * Guards:
 *   G1 source  — `_connect()` detaches BEFORE constructing a new WSClient.
 *   G2 source  — a single `_detachClient()` primitive owns removeAllListeners,
 *                and both `_connect()` and `disconnect()` route through it.
 *   G3 runtime — calling `_connect()` twice: first client ends with 0 listeners
 *                and has been disconnected; handler points at the 2nd client.
 *   G4 runtime — `disconnect()` leaves client=null, connected=false, 0 listeners,
 *                and `send()` fails closed instead of writing to a dead client.
 *   G5 runtime — `restart()` tears the old client down (no stacked listeners).
 *   G6 runtime — if the SDK `disconnect()` throws (or early-returns), listener
 *                removal STILL happens (it is not conditional on the SDK).
 *   G7 runtime — the single-flight flag prevents a re-entrant second client.
 */
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const FILE = "src/chatroom/wecom.js";
const SRC = fs.readFileSync(path.join(REPO, FILE), "utf8");

// ── Fake SDK client, injected into the CJS cache BEFORE wecom.js is required ──
class FakeWSClient {
  constructor(opts) {
    this.opts = opts;
    this._listeners = new Map();
    this.connectCalls = 0;
    this.disconnectCalls = 0;
    this.removeAllCalls = 0;
    this.throwOnDisconnect = false;
    FakeWSClient.instances.push(this);
  }
  on(ev, fn) {
    const arr = this._listeners.get(ev) || [];
    arr.push(fn);
    this._listeners.set(ev, arr);
    return this;
  }
  removeAllListeners(ev) {
    this.removeAllCalls += 1;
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
  connect() {
    this.connectCalls += 1;
    return this;
  }
  disconnect() {
    this.disconnectCalls += 1;
    if (this.throwOnDisconnect) throw new Error("sdk disconnect boom");
  }
}
FakeWSClient.instances = [];

const sdkPath = require.resolve("@wecom/aibot-node-sdk", { paths: [REPO] });
const modPath = path.join(REPO, FILE);

function loadHandler() {
  FakeWSClient.instances = [];
  require.cache[sdkPath] = {
    id: sdkPath,
    filename: sdkPath,
    loaded: true,
    exports: { WSClient: FakeWSClient, generateReqId: () => "req-1" },
    children: [],
    paths: [],
  };
  delete require.cache[modPath];
  return require(modPath).WeComHandler;
}

function makeHandler() {
  const WeComHandler = loadHandler();
  const h = new WeComHandler();
  h.botId = "bot-1234";
  h.secret = "secret-1";
  h.initialized = true;
  return h;
}

beforeEach(() => {
  FakeWSClient.instances = [];
});

describe("W1110-A23 wecom.js — source-level wiring", () => {
  it("G1: _connect() detaches before constructing a new WSClient", () => {
    const body = SRC.slice(SRC.indexOf("_connect()"));
    const detachAt = body.indexOf("this._detachClient();");
    const ctorAt = body.indexOf("this.client = new WSClient(");
    expect(detachAt).toBeGreaterThan(-1);
    expect(ctorAt).toBeGreaterThan(-1);
    expect(detachAt).toBeLessThan(ctorAt);
  });

  it("G2: one _detachClient() primitive owns listener removal and is used by connect + disconnect", () => {
    expect(SRC).toContain("_detachClient() {");
    const detachBody = SRC.slice(
      SRC.indexOf("_detachClient() {"),
      SRC.indexOf("disconnect() {", SRC.indexOf("_detachClient() {")),
    );
    expect(detachBody).toContain("removeAllListeners");
    expect(detachBody).toContain("this.client = null");
    // eslint-disable-next-line no-unused-vars
    expect(SRC.match(/this\._detachClient\(\)/g) || []).toHaveLength(2);
  });
});

describe("W1110-A23 wecom.js — runtime teardown behaviour", () => {
  it("G3: a second _connect() settles the first client (0 listeners, disconnected)", () => {
    const h = makeHandler();
    h._connect();
    const first = FakeWSClient.instances[0];
    expect(first.listenerCount()).toBe(8);
    expect(first.connectCalls).toBe(1);

    h._connect();
    const second = FakeWSClient.instances[1];

    expect(FakeWSClient.instances).toHaveLength(2);
    expect(first.listenerCount()).toBe(0); // closures released
    expect(first.removeAllCalls).toBeGreaterThan(0);
    expect(first.disconnectCalls).toBe(1); // SDK timers cleared
    expect(second.listenerCount()).toBe(8);
    expect(h.client).toBe(second);
  });

  it("G4: disconnect() drops the client and send() fails closed", async () => {
    const h = makeHandler();
    h._connect();
    const client = FakeWSClient.instances[0];
    h.connected = true;

    h.disconnect();

    expect(h.client).toBeNull();
    expect(h.connected).toBe(false);
    expect(client.listenerCount()).toBe(0);
    expect(client.disconnectCalls).toBe(1);
    await expect(h.send("hello", { chatId: "chat-1" })).resolves.toBe(false);
  });

  it("G5: restart() tears the old client down — no stacked listeners", () => {
    const h = makeHandler();
    h._connect();
    const first = FakeWSClient.instances[0];

    h.restart(
      { channels: { wecom: { enabled: true, botId: "bot-1234", secret: "secret-1" } } },
      { receiveMessage: () => {} },
    );

    expect(FakeWSClient.instances).toHaveLength(2);
    expect(first.listenerCount()).toBe(0);
    expect(first.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(FakeWSClient.instances[1].listenerCount()).toBe(8);
    expect(h.client).toBe(FakeWSClient.instances[1]);
  });

  it("G6: listener removal is NOT conditional on the SDK disconnect() succeeding", () => {
    const h = makeHandler();
    h._connect();
    const client = FakeWSClient.instances[0];
    client.throwOnDisconnect = true; // SDK early-return / throw case

    expect(() => h.disconnect()).not.toThrow();
    expect(client.disconnectCalls).toBe(1);
    expect(client.removeAllCalls).toBeGreaterThan(0);
    expect(client.listenerCount()).toBe(0);
    expect(h.client).toBeNull();
  });

  it("G7: single-flight flag blocks a re-entrant second client", () => {
    const h = makeHandler();
    h._connecting = true; // e.g. a second init() landing mid-_connect()
    h._connect();
    expect(FakeWSClient.instances).toHaveLength(0);
  });
});
