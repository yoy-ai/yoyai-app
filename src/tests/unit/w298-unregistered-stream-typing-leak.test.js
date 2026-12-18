const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

/**
 * W298 — D20-h follow-up (second pass): UNREGISTERED ROOM STILL GOT THE ANSWER.
 *
 * W297 gated history / settings / topics. But the actual conversation content
 * leaves through three other doors, and all three iterated `deviceSessions`
 * (keyed by ROOM TOKEN, never by registration):
 *
 *   1. send()            — HTTP POST to relay /api/send/<token> per room token
 *   2. sendTyping()      — broadcast WS "typing" frame
 *   3. _flushStreamBuf() — broadcast WS "stream" frame (the AI answer, token by token)
 *
 * A room minted by an invite that was never scanned (leaked URL: screenshot,
 * forwarded link, clipboard) sits in deviceSessions with the invite token and is
 * in NO registeredDevices entry — so it received every reply in real time.
 *
 * These tests fail on the pre-W298 code and pass on the fix.
 */
describe("W298 — unregistered room must not receive live AI output", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const makeHandler = () => {
    const handler = new YOYLinkHandler();
    handler.relay = { topicManager: {}, getTopicsList: () => [], _activeTopicId: "home" };
    return handler;
  };

  const spyFetch = () => {
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, body: options && options.body });
      return { json: async () => ({ sent: 1 }), ok: true };
    };
    return calls;
  };

  const openSession = (handler, token) => {
    const sent = [];
    handler.deviceSessions.set(token, {
      phonesOnline: 1,
      ws: { readyState: 1, send: (b) => sent.push(b) },
    });
    return sent;
  };

  it("does NOT HTTP-send an AI reply to a room that never registered", async () => {
    const handler = makeHandler();
    const calls = spyFetch();
    openSession(handler, "leaked-invite-room");

    await handler.send("TOP SECRET answer text", null, {});

    const leaked = calls.some((c) => String(c.body || "").includes("TOP SECRET"));
    expect(leaked).toBe(false);
  });

  it("does NOT send typing frames to a room that never registered", () => {
    const handler = makeHandler();
    const sent = openSession(handler, "leaked-invite-room");

    handler.sendTyping();

    expect(sent.length).toBe(0);
  });

  it("does NOT stream AI chunks to a room that never registered", () => {
    const handler = makeHandler();
    const sent = openSession(handler, "leaked-invite-room");

    handler._streamBuf = "TOP SECRET partial answer";
    handler._flushStreamBuf({ done: true });

    expect(sent.length).toBe(0);
  });

  // ── no regressions for a REGISTERED room ────────────────────────────────
  const register = (handler, token) => {
    handler.registeredDevices.push({
      id: "dev1",
      token,
      inviteCode: "INV1",
      deviceName: "iPhone",
      platform: "ios",
      firstSeen: Date.now(),
      lastSeen: Date.now(),
    });
  };

  it("still HTTP-sends to a registered room", async () => {
    const handler = makeHandler();
    const calls = spyFetch();
    register(handler, "paired-room");
    openSession(handler, "paired-room");

    await handler.send("normal reply", null, {});

    expect(calls.length).toBe(1);
    expect(String(calls[0].url)).toContain("paired-room");
    expect(String(calls[0].body)).toContain("normal reply");
  });

  it("still streams and types to a registered room", () => {
    const handler = makeHandler();
    register(handler, "paired-room");
    const sent = openSession(handler, "paired-room");

    handler.sendTyping();
    handler._streamBuf = "chunk";
    handler._flushStreamBuf({ done: true });

    expect(sent.length).toBe(2);
    expect(sent.some((b) => String(b).includes('"stream"'))).toBe(true);
  });

  it("keeps the explicit allowUnregistered escape hatch for pairing frames", async () => {
    const handler = makeHandler();
    const calls = spyFetch();
    openSession(handler, "pending-invite-room");

    await handler.send("registered_ok", null, { allowUnregistered: true });

    expect(calls.length).toBe(1);
  });

  it("mixes registered + unregistered rooms: only the registered one is served", async () => {
    const handler = makeHandler();
    const calls = spyFetch();
    register(handler, "paired-room");
    openSession(handler, "paired-room");
    openSession(handler, "leaked-invite-room");

    await handler.send("mixed broadcast", null, {});

    const urls = calls.map((c) => String(c.url));
    expect(urls.some((u) => u.includes("paired-room"))).toBe(true);
    expect(urls.some((u) => u.includes("leaked-invite-room"))).toBe(false);
  });
});
