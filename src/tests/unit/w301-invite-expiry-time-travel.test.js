const fs = require("fs");
const path = require("path");
const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

/**
 * W301 — T2 rig follow-up (deferred from W299): TIME-TRAVEL invite replay.
 *
 * W299 proved the live-app T2 "BYPASS_SUSPECTED" was a rig misjudgment: the rig
 * only tampered the URL `?exp=` — a pure UI mirror — while the desktop-side
 * `pendingInvites[].expiresAt` (minted at yoy-link.js generateDeviceInvite,
 * TTL 15min) is the single source of truth. This suite lands that lesson as
 * permanent unit tests, using a fake clock (vi.setSystemTime) instead of
 * tampering the URL:
 *
 *   T2'  replay a real invite code 16 minutes after mint (1 min past expiry),
 *        with a forged far-future `exp` field in the hello message →
 *        pairing_expired + zero registrations + invite pruned + room evicted
 *   T2b  boundary: hello arrives at EXACTLY expiresAt → rejected (strict >)
 *   T2c  forged PAST exp on a still-live invite → desktop clock is authority,
 *        registration still succeeds (client exp is never read)
 *   T2d  reconnect re-check (device-methods isPending): room whose invite
 *        expired before the reconnect timer fired → session deleted, no ws reopen
 *   T2e  structural pin: every expiry gate is strict `>` and client-supplied
 *        exp is never compared on the desktop side
 *   T2f  positive control on the same fake clock: unexpired invite registers
 *
 * These fail if the `expiresAt > now` prune at device-methods.js:329 is ever
 * weakened (removed, `>=`, or replaced by a client-supplied exp).
 */
describe("W301 — invite expiry is desktop-clock authority (time-travel replay)", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z")); // T0
  });

  afterEach(() => {
    vi.useRealTimers();
    global.fetch = originalFetch;
  });

  const makeHandler = () => {
    const handler = new YOYLinkHandler();
    handler.relay = { topicManager: {}, getTopicsList: () => [], _activeTopicId: "home" };
    // Disk + network side effects are out of scope here (covered by r5/r38).
    handler._saveToken = () => {};
    handler._connectDeviceSession = () => {};
    handler._closeDeviceSession = () => {};
    handler._notifyRelayDeviceRemoved = () => {};
    handler._stopDevicePing = () => {};
    handler._startDevicePing = () => {};
    handler._openDeviceWs = () => {};
    return handler;
  };

  const spyFetch = () => {
    const posted = [];
    global.fetch = async (url, options) => {
      posted.push(String((options && options.body) || ""));
      return { json: async () => ({ sent: 1 }), ok: true };
    };
    return posted;
  };

  /** Mint a real invite under the fake clock; returns {code, token, expiresAt}. */
  const mintInvite = (handler) => {
    const res = handler.generateDeviceInvite();
    expect(res.error).toBeUndefined();
    expect(handler.pendingInvites.length).toBe(1);
    return { code: res.code, token: res.deviceToken, expiresAt: res.expiresAt };
  };

  const openSession = (handler, token) => {
    const sent = [];
    handler.deviceSessions.set(token, {
      phonesOnline: 1,
      connected: true,
      ws: { readyState: 1, OPEN: 1, send: (b) => sent.push(b), close: () => {} },
    });
    return sent;
  };

  const hello = (code, extra) => ({
    type: "device_hello",
    deviceName: "Attacker iPhone",
    platform: "iOS",
    invite: code,
    ...(extra || {}),
  });

  const MIN = 60 * 1000;

  // ── T2' real code, expired, forged far-future exp ───────────────────────
  it("rejects an expired invite replay even with a forged far-future exp", async () => {
    const handler = makeHandler();
    const posted = spyFetch();
    const { code, token, expiresAt } = mintInvite(handler);
    openSession(handler, token);
    expect(expiresAt).toBe(Date.now() + 15 * MIN); // minted TTL 15min at T0

    // Time travel: 16 minutes after mint (1 minute past real expiry).
    vi.setSystemTime(new Date(expiresAt + 1 * MIN));
    await handler._handleDeviceMessage(
      hello(code, { exp: Date.now() + 90 * 24 * 60 * MIN }), // forged "valid for 90 days"
      token,
      handler.deviceSessions.get(token),
    );
    await vi.advanceTimersByTimeAsync(1100); // let the 900ms eviction grace pass

    expect(posted.some((b) => b.includes("pairing_expired"))).toBe(true);
    expect(handler.registeredDevices.length).toBe(0); // nothing registered
    expect(handler.pendingInvites.length).toBe(0); // expired invite pruned
    expect(handler.deviceSessions.has(token)).toBe(false); // W297 eviction fired
  });

  // ── T2b boundary: expiresAt === now is already expired (strict >) ───────
  it("rejects at the exact expiry boundary (strict >, not >=)", async () => {
    const handler = makeHandler();
    const posted = spyFetch();
    const { code, token, expiresAt } = mintInvite(handler);
    openSession(handler, token);

    vi.setSystemTime(new Date(expiresAt)); // exactly at expiry
    await handler._handleDeviceMessage(hello(code), token, handler.deviceSessions.get(token));
    await vi.advanceTimersByTimeAsync(1100);

    expect(posted.some((b) => b.includes("pairing_expired"))).toBe(true);
    expect(handler.registeredDevices.length).toBe(0);
  });

  // ── T2c forged PAST exp on a live invite: desktop clock wins ────────────
  it("still registers a live invite that carries a forged already-expired exp", async () => {
    const handler = makeHandler();
    const posted = spyFetch();
    const { code, token } = mintInvite(handler);
    openSession(handler, token);

    vi.setSystemTime(new Date(Date.now() + 1 * MIN)); // 1 min after mint: still live
    await handler._handleDeviceMessage(
      hello(code, { exp: Date.now() - 24 * 60 * MIN }), // client claims "expired yesterday"
      token,
      handler.deviceSessions.get(token),
    );

    expect(handler.registeredDevices.length).toBe(1);
    expect(posted.some((b) => b.includes("pairing_expired"))).toBe(false);
    // single-use: consumed exactly once
    expect(handler.pendingInvites.some((i) => i.code === code)).toBe(false);
  });

  // ── T2d reconnect re-check drops rooms whose invite expired meanwhile ───
  it("does not reopen a room whose invite expired before the reconnect timer fired", async () => {
    const handler = makeHandler();
    handler.initialized = true;
    const token = "stale-invite-room";
    let reopened = 0;
    handler._openDeviceWs = () => {
      reopened += 1;
    };
    const session = { connected: false, reconnectDelay: 50, reconnectTimer: null, _removed: false };
    handler.deviceSessions.set(token, session);
    handler.pendingInvites = [{ code: "c1", deviceToken: token, expiresAt: Date.now() + 40 }];

    handler._scheduleDeviceReconnect(token, session);
    await vi.advanceTimersByTimeAsync(60); // timer fires at +50ms, invite died at +40ms

    expect(handler.deviceSessions.has(token)).toBe(false); // dropped, not resurrected
    expect(reopened).toBe(0); // no ws reopen for an expired room
  });

  // ── T2e structural pins: strict > everywhere, no client-exp comparison ──
  it("pins every desktop-side expiry gate as strict > (and none as >=)", () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, "../../chatroom", f), "utf8");
    const link = read("yoy-link.js");
    const dev = read("yoy-link-device-methods.js");
    // 2026-11-05: upstream split moved the mint prune to yoy-link-parts.js
    // (verified strict > there too); yoy-link.js keeps load/save/init prunes.
    const parts = read("yoy-link-parts.js");

    // yoy-link.js: init reconnect, load prune, save prune; parts: mint prune
    const linkGates = (link.match(/i\.expiresAt\s*>\s*(?:now|Date\.now\(\))/g) || []).length;
    // device-methods: ws-close isPending (123), reconnect re-check (170), consume prune (329)
    const devGates = (dev.match(/i\.expiresAt\s*>\s*(?:now|Date\.now\(\))/g) || []).length;
    const partsGates = (parts.match(/i\.expiresAt\s*>\s*(?:now|Date\.now\(\))/g) || []).length;
    expect(linkGates).toBeGreaterThanOrEqual(3);
    expect(partsGates).toBeGreaterThanOrEqual(1);
    expect(devGates).toBeGreaterThanOrEqual(3);

    // Weakening `>` to `>=` anywhere would extend invites by one ms-forever — pin zero.
    expect(link.match(/expiresAt\s*>=/g)).toBeNull();
    expect(dev.match(/expiresAt\s*>=/g)).toBeNull();
    expect(parts.match(/expiresAt\s*>=/g)).toBeNull();

    // Desktop must never trust a client-supplied exp: no comparison against msg.exp
    // (the URL ?exp= is UI-mirror only — W299 T2 lesson).
    expect(dev.match(/msg\.exp\b/g)).toBeNull();
    expect(link.match(/msg\.exp\b/g)).toBeNull();
  });

  // ── T2f positive control: same clock, live invite registers ─────────────
  it("registers an unexpired invite on the same fake clock (control)", async () => {
    const handler = makeHandler();
    const posted = spyFetch();
    const { code, token } = mintInvite(handler);
    openSession(handler, token);

    await handler._handleDeviceMessage(
      hello(code, { deviceName: "Legit iPhone" }),
      token,
      handler.deviceSessions.get(token),
    );

    expect(handler.registeredDevices.length).toBe(1);
    expect(handler.registeredDevices[0].deviceName).toBe("Legit iPhone");
    expect(posted.some((b) => b.includes("registered_ok"))).toBe(true);
    expect(posted.some((b) => b.includes("pairing_expired"))).toBe(false);
  });
});
