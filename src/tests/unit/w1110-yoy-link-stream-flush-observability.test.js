const {
  YOYLinkHandler,
  __getStreamFlushSendFailures,
  __resetStreamFlushSendFailures,
} = require("../../chatroom/yoy-link.js");
const logger = require("../../runtime/logger.js");

/**
 * W1110 A132 — phone STREAM flush was a silent black hole.
 *
 * `_flushStreamBuf()` broadcasts the AI answer token-by-token to every phone room.
 * Its per-device send was wrapped in `catch (e) { /* ignore *\/ }`:
 *
 *   - a half-open phone socket (readyState still OPEN, underlying pipe dead) threw
 *     on EVERY chunk and every throw vanished;
 *   - the phone rendered a blank / frozen bubble while the desktop had no way to
 *     distinguish "slow phone" from "this device's stream is dead";
 *   - the W306 delivery registry only covers the FINAL message, never streaming —
 *     so nothing else in the system noticed either.
 *
 * Fix contract pinned here:
 *   1. one failing device must NOT stop the broadcast to healthy devices;
 *   2. the failure is COUNTED (module-scope) and WARNED once — not per chunk;
 *   3. the caught error is never inspected (A128: a hostile getter would re-throw);
 *   4. the healthy path is byte-behaviour-identical (no warn, no count);
 *   5. the counter is module-scope, so a flapping session cannot reset it per turn.
 */

const OPEN = 1;

const makeHandler = () => {
  const handler = new YOYLinkHandler();
  handler.relay = { topicManager: {}, getTopicsList: () => [], _activeTopicId: "home" };
  return handler;
};

// A device must be REGISTERED or the W297 gate (which replaces _flushStreamBuf —
// i.e. the live path) filters the room out before any send is attempted.
const addSession = (handler, token, send) => {
  handler.registeredDevices.push({
    id: "dev-" + token,
    token,
    inviteCode: "INV-" + token,
    deviceName: token,
    platform: "ios",
    firstSeen: Date.now(),
    lastSeen: Date.now(),
  });
  handler.deviceSessions.set(token, { phonesOnline: 1, ws: { readyState: OPEN, send } });
};

describe("W1110 A132 — stream flush failures are surfaced, not swallowed", () => {
  let warnSpy;

  beforeEach(() => {
    __resetStreamFlushSendFailures(); // warn-once budget is process-global
    warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("A132-1 keeps broadcasting to healthy devices when one device's send throws", () => {
    const handler = makeHandler();
    const healthy = [];
    addSession(handler, "dead-phone", () => {
      throw new Error("EPIPE");
    });
    addSession(handler, "live-phone", (b) => healthy.push(b));

    handler._streamBuf = "chunk-for-everyone";

    expect(() => handler._flushStreamBuf({ done: true })).not.toThrow();
    expect(healthy).toHaveLength(1);
    expect(String(healthy[0])).toContain("chunk-for-everyone");
  });

  it("A132-2 counts the failure and warns exactly ONCE across repeated chunks", () => {
    const before = __getStreamFlushSendFailures();
    const handler = makeHandler();
    addSession(handler, "dead-phone", () => {
      throw new Error("EPIPE");
    });

    for (let i = 0; i < 5; i++) {
      handler._streamBuf = `chunk-${i}`;
      handler._flushStreamBuf({});
    }

    // 5 chunks thrown, all 5 counted
    expect(__getStreamFlushSendFailures() - before).toBe(5);
    // ...but only ONE warning reaches the operator (not one per token)
    const a132 = warnSpy.mock.calls.filter((c) => String(c[0]).includes("phone stream flush FAILED"));
    expect(a132).toHaveLength(1);
    // the warning must state the consequence, not just "error"
    expect(String(a132[0][0])).toContain("misses partial output");
  });

  it("A132-3 never touches the caught error (hostile getter must not break the broadcast)", () => {
    const handler = makeHandler();
    const healthy = [];
    const hostile = {};
    Object.defineProperty(hostile, "message", {
      get() {
        throw new Error("hostile getter");
      },
    });
    addSession(handler, "hostile-phone", () => {
      throw hostile;
    });
    addSession(handler, "live-phone", (b) => healthy.push(b));

    handler._streamBuf = "survives-hostile-error";

    expect(() => handler._flushStreamBuf({ done: true })).not.toThrow();
    expect(healthy).toHaveLength(1);
  });

  it("A132-4 healthy path is unchanged — no warn, no count increment", () => {
    const before = __getStreamFlushSendFailures();
    const handler = makeHandler();
    const sent = [];
    addSession(handler, "live-phone", (b) => sent.push(b));

    handler._streamBuf = "all-good";
    handler._flushStreamBuf({ done: true });

    expect(sent).toHaveLength(1);
    expect(__getStreamFlushSendFailures() - before).toBe(0);
    expect(warnSpy.mock.calls.filter((c) => String(c[0]).includes("phone stream flush FAILED"))).toHaveLength(0);
  });

  it("A132-5 counter is module-scope — a fresh handler does not reset it", () => {
    const h1 = makeHandler();
    addSession(h1, "dead-1", () => {
      throw new Error("EPIPE");
    });
    h1._streamBuf = "x";
    h1._flushStreamBuf({});
    const afterFirst = __getStreamFlushSendFailures();

    // a brand-new handler instance must NOT restart the count at 0
    const h2 = makeHandler();
    addSession(h2, "dead-2", () => {
      throw new Error("EPIPE");
    });
    h2._streamBuf = "y";
    h2._flushStreamBuf({});

    expect(afterFirst).toBeGreaterThan(0);
    expect(__getStreamFlushSendFailures()).toBe(afterFirst + 1);
  });
});
