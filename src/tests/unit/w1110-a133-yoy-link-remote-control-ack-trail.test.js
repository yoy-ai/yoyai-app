/**
 * W1110-A133 — "the phone's only feedback channel swallowed its own failure"
 *
 * `yoy-link-remote-control-methods.js` carries the two phone controls added in
 * W292: ⏹ stop and 🔑 api-key menu. Every user-visible outcome of both travels
 * through `_postToDevice()` → POST relay.yoyai.io/api/send/<token>. Three catch
 * blocks around it were empty, so:
 *
 *   • relay POST rejects (offline / 502 / token expired) → NO stop_ack, NO
 *     apikey_snapshot. The phone toolbar sits on "working…" forever and the
 *     user cannot distinguish "YOY is busy" from "the ack never arrived".
 *   • `AbortSignal.timeout` / stringify throws in a degraded runtime → same
 *     black hole, and it also silently inverted the stop result: stop_ack
 *     never sent at all.
 *   • `abortCurrentMission()` promise rejects → stop_ack still says
 *     `stopped:true, detail:"mission-aborted"` while the run may still be
 *     alive. That is a FALSE POSITIVE on a destructive control.
 *
 * Fix = module-scope counters + warn-once. Contract pinned here:
 *   A133-1  relay POST rejection is visible (warn) and never throws out
 *   A133-2  repeated failures stay quiet (module scope, not per-call)
 *   A133-3  a sync throw while building/sending the ack is visible too
 *   A133-4  abort promise rejection is visible AND stop_ack still ships
 *   A133-5  happy path is silent (noise floor = 0 new warn)
 *   A133-6  non-control JSON still falls through to the pinned dispatcher
 *
 * Hermetic: no network, no Electron, no real relay. Only the mixin is loaded.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIXIN = path.resolve(__dirname, "../../chatroom/yoy-link-remote-control-methods.js");

const flush = () => new Promise((r) => setTimeout(r, 0));

let warns;
let posts;

function loadFresh() {
  // Module-scope counters must reset between cases, so drop the cache entry.
  delete nodeRequire.cache[nodeRequire.resolve(MIXIN)];
  return nodeRequire(MIXIN);
}

function makeHandler(apply, opts = {}) {
  class FakeHandler {
    constructor() {
      this.dataDir = "/tmp/does-not-exist-a133";
      this.relay = opts.relay || null;
    }
    _handleDeviceMessage() {
      return "dispatcher";
    }
  }
  apply(FakeHandler, {
    getPath: () => "/tmp/does-not-exist-a133/config.json",
    relayFactory: opts.relayFactory || null,
  });
  return new FakeHandler();
}

beforeEach(() => {
  warns = [];
  posts = [];
  vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
  globalThis.fetch = vi.fn((url, init) => {
    posts.push({ url, init });
    return Promise.reject(new Error("relay down"));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
});

describe("W1110-A133 phone control ack observability", () => {
  it("A133-1: a rejected ack POST is reported, and never escapes", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply, { relay: { abortCurrentMission: () => undefined } });

    await expect(h._handleStopControl({}, "token123456")).resolves.toBeUndefined();

    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("/api/send/token123456");
    expect(warns.join("\n")).toMatch(/control ack POST failed/);
    expect(warns.join("\n")).toMatch(/count=1/);
  });

  it("A133-2: repeated failures warn once per process, not per control frame", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply, { relay: { abortCurrentMission: () => undefined } });

    await h._handleStopControl({}, "token1");
    await h._handleStopControl({}, "token2");
    await h._handleStopControl({}, "token3");
    await flush();

    expect(posts).toHaveLength(3); // every ack still attempted
    const ackWarns = warns.filter((w) => /control ack POST failed/.test(w));
    expect(ackWarns).toHaveLength(1);
    // The single warn fires on the FIRST failure, so it reports count=1 —
    // the counter then tracks silently. Warn-once is the contract, not a
    // running total in the log line (that would defeat the purpose).
    expect(ackWarns[0]).toMatch(/count=1/);
  });

  it("A133-3: a sync throw while building the ack is reported, not swallowed", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply, { relay: { abortCurrentMission: () => undefined } });

    // Degraded runtime: fetch is absent → `fetch(...)` throws synchronously.
    delete globalThis.fetch;

    await expect(h._handleStopControl({}, "token9")).resolves.toBeUndefined();
    expect(warns.join("\n")).toMatch(/control ack could not be built or sent/);
  });

  it("A133-4: a rejected abort is reported AND stop_ack still ships", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply, {
      relay: { abortCurrentMission: () => Promise.reject(new Error("abort blew up")) },
    });

    await h._handleStopControl({}, "tokenAbort");
    await flush();

    expect(warns.join("\n")).toMatch(/abortCurrentMission\(\) rejected/);
    // The ack must still go out — silence is worse than a "maybe" answer.
    expect(posts).toHaveLength(1);
    const body = JSON.parse(posts[0].init.body);
    const inner = JSON.parse(body.text);
    expect(inner.type).toBe("stop_ack");
    expect(inner.stopped).toBe(true);
  });

  it("A133-5: happy path is silent (no noise floor added)", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply, { relay: { abortCurrentMission: () => undefined } });
    globalThis.fetch = vi.fn((url, init) => {
      posts.push({ url, init });
      return Promise.resolve({ ok: true });
    });

    await h._handleStopControl({}, "tokenHappy");
    await flush();

    expect(posts).toHaveLength(1);
    expect(warns).toHaveLength(0);
  });

  it("A133-6: a plain chat message still reaches the pinned dispatcher", async () => {
    const apply = loadFresh().applyYoyLinkRemoteControlMethods;
    const h = makeHandler(apply);

    expect(h._handleDeviceMessage({ from: "phone", text: "hello boss" }, "tok", {})).toBe("dispatcher");
    // Control-looking JSON that is not a control frame must also fall through.
    expect(h._handleDeviceMessage({ from: "phone", type: "message", text: '{"yoyControl":false}' }, "tok", {})).toBe(
      "dispatcher",
    );
    expect(warns).toHaveLength(0);
    expect(posts).toHaveLength(0);
  });
});
