const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

/**
 * W297 — D20-h follow-up: UNREGISTERED-ROOM DATA LEAK.
 *
 * Found by the D20-h negative-rig run against the REAL app
 * (evidence/W297/w297-d20h-invite-negative.json, case T3-tampered-invite):
 * the phone presented a TAMPERED invite, the desktop correctly answered
 * `pairing_expired` and registered NOTHING (device delta = 0) — yet the socket
 * stayed open and the phone still received settings-sync and a full
 * topics_snapshot (6 inbound frames).
 *
 * Root cause: every data push was keyed on the ROOM TOKEN, never on
 * registration. Holding an invite URL (screenshot / forwarded link — the exact
 * asset token rotation is meant to defend against) was therefore enough to pull
 * conversation history.
 *
 * These tests fail on the pre-W297 code and pass on the fix.
 */
describe("W297 — unregistered room must never receive desktop data", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const makeHandler = () => {
    const handler = new YOYLinkHandler();
    handler.relay = {
      topicManager: {},
      getTopicsList: () => [
        { id: "home", name: "HOME", messageCount: 12, isHome: true },
        { id: "secret", name: "LITECO-SEO", messageCount: 4 },
      ],
      _activeTopicId: "home",
      _loadConfig: () => ({ think: { defaultDepth: 2 }, personality: { language: "en" } }),
    };
    return handler;
  };

  // Every test records outbound deliveries instead of hitting the network.
  const spyFetch = () => {
    const calls = [];
    global.fetch = async (url, options) => {
      calls.push({ url, body: options && options.body });
      return { json: async () => ({ sent: 1 }), ok: true };
    };
    return calls;
  };

  it("does NOT push history to a room that never registered", async () => {
    const handler = makeHandler();
    const token = "unregistered-room";
    const calls = spyFetch();
    handler.deviceSessions.set(token, { phonesOnline: 1 });
    handler._addToHistory("user", "TOP SECRET conversation", null, "home");

    handler._pushHistoryToDevice(token);
    await new Promise((r) => setImmediate(r));

    const leaked = calls.some((c) => String(c.body || "").includes("TOP SECRET"));
    expect(leaked).toBe(false);
  });

  it("does NOT push settings to a room that never registered", () => {
    const handler = makeHandler();
    const token = "unregistered-room";
    const sent = [];
    handler.deviceSessions.set(token, {
      phonesOnline: 1,
      ws: { readyState: 1, send: (b) => sent.push(b) },
    });

    handler._pushSettingsToDevice(token);

    expect(sent.length).toBe(0);
  });

  it("does NOT push a topics snapshot to a room that never registered", async () => {
    const handler = makeHandler();
    const token = "unregistered-room";
    const calls = spyFetch();

    handler._pushTopicsSnapshot(token);
    await new Promise((r) => setImmediate(r));

    const leaked = calls.some((c) => String(c.body || "").includes("LITECO-SEO"));
    expect(leaked).toBe(false);
  });

  it("refuses request_history from an unregistered room", async () => {
    const handler = makeHandler();
    const token = "unregistered-room";
    const calls = spyFetch();
    handler.deviceSessions.set(token, { phonesOnline: 1 });
    handler._addToHistory("user", "TOP SECRET conversation", null, "home");
    let historyPushed = 0;
    let topicsPushed = 0;
    handler._pushHistoryToDevice = () => {
      historyPushed += 1;
    };
    handler._pushTopicsSnapshot = () => {
      topicsPushed += 1;
    };

    await handler._handleDeviceMessage({ type: "request_history" }, token, { phonesOnline: 1 });

    expect(historyPushed).toBe(0);
    expect(topicsPushed).toBe(0);
    expect(calls.length).toBe(0);
  });

  it("refuses settings-sync from an unregistered room (integrity gate)", async () => {
    const handler = makeHandler();
    const token = "unregistered-room";
    let forwarded = null;
    const fakeElectron = {
      BrowserWindow: {
        getAllWindows: () => [
          {
            isDestroyed: () => false,
            webContents: {
              send: (_ch, payload) => {
                forwarded = payload;
              },
            },
          },
        ],
      },
    };
    const Module = require("module");
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return fakeElectron;
      return origLoad(request, parent, isMain);
    };
    try {
      await handler._handleDeviceMessage({ type: "settings-sync", from: "phone", settings: { thinkDepth: 5 } }, token, {
        phonesOnline: 1,
      });
    } finally {
      Module._load = origLoad;
    }

    expect(forwarded).toBeNull();
  });

  it("stays permissive for a REGISTERED room (no regression)", async () => {
    const handler = makeHandler();
    const token = "registered-room";
    const calls = spyFetch();
    handler.registeredDevices = [{ id: "dev1", token, inviteCode: "code1" }];
    const sent = [];
    handler.deviceSessions.set(token, {
      phonesOnline: 1,
      ws: { readyState: 1, send: (b) => sent.push(b) },
    });
    handler._addToHistory("user", "legit message", null, "home");

    handler._pushHistoryToDevice(token);
    handler._pushSettingsToDevice(token);
    handler._pushTopicsSnapshot(token);
    await new Promise((r) => setImmediate(r));

    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some((c) => String(c.body || "").includes("legit message"))).toBe(true);
    expect(sent.length).toBeGreaterThan(0); // settings-sync WS frame
  });
});

describe("W297 — unknown/expired invite tears the session down", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("sends pairing_expired AND evicts the unregistered room", async () => {
    const handler = new YOYLinkHandler();
    handler.relay = { topicManager: {}, getTopicsList: () => [] };
    const token = "dead-invite-room";
    const posted = [];
    global.fetch = async (url, options) => {
      posted.push(String(options && options.body));
      return { json: async () => ({ sent: 1 }), ok: true };
    };
    let closed = 0;
    handler.deviceSessions.set(token, {
      phonesOnline: 1,
      ws: {
        close: () => {
          closed += 1;
        },
      },
      connected: true,
    });
    handler._notifyRelayDeviceRemoved = () => {
      closed += 1;
    };
    handler.pendingInvites = [];

    await handler._handleDeviceMessage(
      { type: "device_hello", deviceName: "iPhone", platform: "iOS", invite: "TAMPERED-ZZZ" },
      token,
      handler.deviceSessions.get(token),
    );

    expect(posted.some((b) => b.includes("pairing_expired"))).toBe(true);

    // eviction is deferred 900ms so the pairing_expired POST can flush
    await new Promise((r) => setTimeout(r, 1100));
    expect(closed).toBeGreaterThan(0);
    expect(handler.deviceSessions.has(token)).toBe(false);
    expect(handler.registeredDevices.length).toBe(0);
  });
});
