/**
 * Slack poll overlap pins (Eric Chan, 2026-11-09)
 *
 * The 2026-11-09 poll-overlap fix changed src/chatroom/slack.js polling in
 * three ways. These pins guard each contract:
 *
 *  1. REJECTION OWNER: the 4s interval callback is sync and gives _poll()'s
 *     rejection an explicit .catch — no orphan unhandledRejection.
 *  2. RE-ENTRANCY GUARD: _handleMessageEvent awaits relay.receiveMessage (an
 *     LLM round-trip that can outlast the 4s interval). A second _poll()
 *     while one is in flight must be skipped (fetch NOT called again), and
 *     the guard must release on every path (success AND error).
 *  3. ZOMBIE ABANDONMENT: if stop()/restart() swaps/clears the owning
 *     interval mid-poll, the in-flight poll must abandon its remaining
 *     batch instead of processing it after processedMessages was cleared
 *     (which would double-process on the new session).
 *
 * NOTE (module identity): deliberately CommonJS — production module loads
 * logger via require(); an ESM copy would test a different instance (same
 * trap documented in failover-silent-catch-observability.test.js).
 */
const { SlackHandler } = require("../../chatroom/slack.js");

function makeHandler() {
  const h = new SlackHandler();
  h.botToken = "xoxb-test";
  h.channelId = "C123";
  h.botUserId = "U_BOT";
  h._lastTs = "0";
  return h;
}

// Controllable fetch stub: resolves with a Slack conversations.history body
function stubFetch(pages) {
  const calls = [];
  global.fetch = vi.fn(() => {
    calls.push(Date.now());
    const body = pages[Math.min(calls.length - 1, pages.length - 1)];
    return Promise.resolve({ json: () => Promise.resolve(body) });
  });
  return calls;
}

describe("slack poll overlap pins (2026-11-09)", () => {
  let errSpy;
  beforeEach(() => {
    errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    errSpy.mockRestore();
    vi.useRealTimers();
  });

  it("in-flight poll: second _poll() is skipped (no second fetch) and guard releases after completion", async () => {
    const h = makeHandler();
    let releaseMsg;
    stubFetch([{ ok: true, messages: [{ ts: "1000.1", text: "hello", user: "U_USER" }] }]);
    h._handleMessageEvent = vi.fn(() => new Promise((r) => (releaseMsg = r)));

    const p1 = h._poll();
    await Promise.resolve(); // let fetch resolve + enter message loop
    expect(h._pollRunning).toBe(true);

    await h._poll(); // must skip — in flight
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(h._pollRunning).toBe(true); // still owned by p1

    releaseMsg();
    await p1;
    expect(h._pollRunning).toBe(false); // finally released
    expect(h._handleMessageEvent).toHaveBeenCalledTimes(1);
    expect(h._lastTs).toBe("1000.1");
  });

  it("guard releases on the error path: fetch rejection is swallowed (fail-open) and the next poll proceeds", async () => {
    const h = makeHandler();
    global.fetch = vi.fn(() => Promise.reject(new Error("network down")));

    await expect(h._poll()).resolves.toBeUndefined(); // fail-open, no throw
    expect(h._pollRunning).toBe(false); // finally ran despite the error
    expect(errSpy).toHaveBeenCalledWith("[Slack] Poll error:", "network down");

    // next tick must actually poll again (guard not stuck)
    global.fetch = vi.fn(() => Promise.resolve({ json: () => Promise.resolve({ ok: false }) }));
    await h._poll();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("zombie poll abandons its remaining batch after stop() clears the owning interval", async () => {
    const h = makeHandler();
    // Slack API returns messages NEWEST-FIRST (like the real
    // conversations.history endpoint); _poll() reverses into chronological
    // order before processing.
    stubFetch([
      {
        ok: true,
        messages: [
          { ts: "2000.2", text: "second", user: "U_USER" },
          { ts: "2000.1", text: "first", user: "U_USER" },
        ],
      },
    ]);
    let releaseFirst;
    h._handleMessageEvent = vi.fn(
      (ev) =>
        new Promise((r) => {
          if (ev.ts === "2000.1") releaseFirst = r;
          else throw new Error("second message must never be reached");
        }),
    );

    h._startPolling(); // creates the real interval + fires the first poll
    // fetch() + .json() are two promise hops — drain microtasks fully
    // (setImmediate runs after the microtask queue empties) before
    // asserting the poll is mid-batch.
    await new Promise((r) => setImmediate(r));
    expect(h._handleMessageEvent).toHaveBeenCalledTimes(1); // mid-batch
    expect(h._pollInterval).not.toBe(null); // a real owning interval exists

    h.stop(); // clears _pollInterval — in-flight poll must abandon
    releaseFirst();
    // If the guard were missing, the loop would process msg 2 immediately
    // after release (pure microtasks). 50ms real time is ample to catch it.
    await new Promise((r) => setTimeout(r, 50));

    expect(h._handleMessageEvent).toHaveBeenCalledTimes(1); // batch abandoned
    expect(h._lastTs).toBe("2000.1"); // cursor not advanced past abandoned msg
    expect(h._pollInterval).toBe(null); // interval cleared, nothing left armed
  });

  it("interval tick has a rejection owner: _poll rejection is caught, logged, and never unhandled", async () => {
    vi.useFakeTimers();
    const h = makeHandler();
    const unhandled = [];
    const onUnhandled = (r) => unhandled.push(r);
    process.on("unhandledRejection", onUnhandled);

    h._poll = vi.fn(() => Promise.reject(new Error("boom")));
    h._startPolling(); // initial tick fires immediately
    await vi.advanceTimersByTimeAsync(4100); // + one interval tick

    const lines = errSpy.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("Poll tick failed"));
    expect(lines.some((l) => l.includes("boom"))).toBe(true);
    expect(h._poll.mock.calls.length).toBeGreaterThanOrEqual(2); // initial + interval tick

    h.stop();
    process.off("unhandledRejection", onUnhandled);
    await Promise.resolve();
    expect(unhandled).toEqual([]); // every rejection had an owner
  });
});
