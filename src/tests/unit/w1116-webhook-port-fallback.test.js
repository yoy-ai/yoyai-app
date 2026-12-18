/**
 * w1116-webhook-port-fallback.test.js — behavior pin for the ONE EADDRINUSE
 * port-fallback ladder (src/chatroom/webhook-port-fallback.js).
 *
 * The ladder was hand-copied ×3 (LINE / Zalo / Messenger webhook servers); the
 * LINE and Zalo copies carried EMPTY close-catches, and NO test anywhere pinned
 * the retry. A regression here used to cost a silently dead webhook channel —
 * the exact debt class this row family exists to delete.
 */
const fs = require("fs");
const path = require("path");
const EventEmitter = require("events");

const { attachWebhookPortFallback } = require(path.resolve(__dirname, "../../chatroom/webhook-port-fallback.js"));
const logger = require(path.resolve(__dirname, "../../runtime/logger.js"));

function fakeServer(closeImpl) {
  const ee = new EventEmitter();
  ee.close = closeImpl || function () {};
  return ee;
}
function fakeChannel() {
  return {
    webhookPort: 3000,
    webhookServer: null,
    restarts: 0,
    _startWebhookServer() { this.restarts++; },
  };
}

describe("webhook-port-fallback owner", () => {
  it("EADDRINUSE: logs, port++, closes, nulls the guard, retries after 100ms", () => {
    vi.useFakeTimers();
    const closed = [];
    const srv = fakeServer(() => closed.push(1));
    const ch = fakeChannel();
    attachWebhookPortFallback("TEST", srv, ch);
    srv.emit("error", { code: "EADDRINUSE", message: "in use" });
    expect(ch.webhookPort).toBe(3001);
    expect(ch.webhookServer).toBe(null);
    expect(closed.length).toBe(1);
    expect(ch.restarts).toBe(0); // not before the 100ms guard
    vi.advanceTimersByTime(100);
    expect(ch.restarts).toBe(1);
    vi.useRealTimers();
  });

  it("a throwing close() (un-listening server) is bounded-logged, NOT silently swallowed, and STILL retries", () => {
    vi.useFakeTimers();
    const srv = fakeServer(function () { throw new Error("ERR_SERVER_NOT_RUNNING"); });
    const ch = fakeChannel();
    const dbg = vi.spyOn(logger, "debug").mockImplementation(() => {});
    attachWebhookPortFallback("TEST", srv, ch);
    expect(() => srv.emit("error", { code: "EADDRINUSE", message: "in use" })).not.toThrow();
    vi.advanceTimersByTime(100);
    expect(ch.restarts).toBe(1); // the failed close must not cost the retry
    expect(dbg).toHaveBeenCalled(); // bounded log — the old EMPTY catch class
    dbg.mockRestore();
    vi.useRealTimers();
  });

  it("non-port errors route to logFail and do NOT bump the port or retry", () => {
    vi.useFakeTimers();
    const srv = fakeServer();
    const ch = fakeChannel();
    const fails = [];
    attachWebhookPortFallback("TEST", srv, ch, (label, detail) => fails.push([label, detail]));
    srv.emit("error", { code: "EACCES", message: "no bind" });
    expect(fails).toEqual([["Server error", "no bind"]]);
    expect(ch.webhookPort).toBe(3000);
    expect(ch.restarts).toBe(0);
    vi.advanceTimersByTime(500);
    expect(ch.restarts).toBe(0);
    vi.useRealTimers();
  });

  it("all three channels wire the shared owner — no hand copies left", () => {
    const CH = path.resolve(__dirname, "../../chatroom");
    for (const f of ["line.js", "zalo.js", "messenger.js"]) {
      const src = fs.readFileSync(path.join(CH, f), "utf8");
      expect(src.includes("attachWebhookPortFallback(")).toBe(true);
      expect(src.includes('webhookServer.on("error"')).toBe(false); // the hand copy is gone
    }
  });
});
