const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

describe("YOY Link topic history and presence sync", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("hydrates phone presence from the relay connected snapshot", async () => {
    const handler = new YOYLinkHandler();
    const token = "room-token";
    const session = { phonesOnline: 0 };
    handler.deviceSessions.set(token, session);
    handler._pushHistoryToDevice = () => {
      session.historyPushes = (session.historyPushes || 0) + 1;
    };
    handler._pushSettingsToDevice = () => {
      session.settingsPushes = (session.settingsPushes || 0) + 1;
    };
    handler._emitStatus = (event) => {
      session.lastStatus = event;
    };

    await handler._handleDeviceMessage({ type: "status", event: "connected", phones_online: 1 }, token, session);

    expect(session.phonesOnline).toBe(1);
    expect(session.historyPushes).toBe(1);
    expect(session.settingsPushes).toBe(1);
    expect(session.lastStatus).toBe("phone_connected");

    await handler._handleDeviceMessage({ type: "status", event: "connected", phones_online: 1 }, token, session);
    expect(session.historyPushes).toBe(1);
    expect(session.settingsPushes).toBe(1);
  });

  it("stamps messages with the active topic and pushes only that topic", async () => {
    const handler = new YOYLinkHandler();
    const token = "room-token";
    const deviceId = "device-1";
    handler.registeredDevices = [{ id: deviceId, token }];
    handler.deviceSessions.set(token, { phonesOnline: 1 });
    handler._deviceSessionState.set(deviceId, { phoneActiveTopicId: "liteco-seo" });
    handler._addToHistory("user", "HOME message", null, "home");
    handler._addToHistory("assistant", "SEO answer", null, "liteco-seo");
    handler._addToHistory("user", "Other topic", null, "other");

    let requestBody = null;
    global.fetch = async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return { json: async () => ({ sent: 1 }) };
    };

    handler._pushHistoryToDevice(token);
    await new Promise((resolve) => setImmediate(resolve));

    expect(handler._chatHistory.every((message) => message.topicId)).toBe(true);
    expect(requestBody).not.toBeNull();
    expect(requestBody.messages).toHaveLength(1);
    expect(requestBody.messages[0].text).toBe("SEO answer");
    expect(requestBody.messages[0].topicId).toBe("liteco-seo");
  });
});
