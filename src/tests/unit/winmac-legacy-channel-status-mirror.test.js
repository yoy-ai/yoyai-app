// winmac-legacy-channel-status-mirror.test.js
// Regression: a legacy config (single `channel` block, empty/missing `channels`)
// must still report its Telegram connection as connected.
//
// Observed 2026-11-03 19:29 (Boss): Ivan was answering on Telegram while the
// desktop AnyWhere panel said "No messaging app connected - choose one below",
// which read as a ghost agent. Cause: TelegramHandler.init() reads
// `config.channel || config.channels.telegram`, but get-all-channel-statuses read
// only `config.channels`, which the legacy config never had.
const path = require("path");
const { register } = require(path.resolve(__dirname, "..", "..", "ipc", "channel-handlers.js"));

function harness(config) {
  const handlers = {};
  const ipcMain = { handle: (name, fn) => (handlers[name] = fn), removeHandler: () => {} };
  register(ipcMain, {
    loadConfig: () => config,
    saveConfig: () => {},
    checkSecurity: () => true,
    getChannelHandlers: () => ({}),
    getChatroomRelay: () => ({}),
    HQ_CONFIG: {},
  });
  return handlers;
}

describe("get-all-channel-statuses / legacy config mirror", () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it("reports connected when only the legacy `channel` block exists", async () => {
    global.fetch = async () => ({ ok: true, json: async () => ({ ok: true, result: { username: "IvanFoxBot", is_bot: true } }) });
    const h = harness({
      channel: { botToken: "8686930000:AAH-legacy-token", chatId: "6805174532", enabled: true, type: "telegram", connectionName: "Ivan Fox" },
      channels: {},
    });
    const s = await h["get-all-channel-statuses"]();
    expect(s.telegram.status).toBe("connected");
    expect(s.telegram.message).toBe("@IvanFoxBot");
    expect(s.telegram.enabled).toBe(true);
  });

  it("reports disconnected when neither shape is present", async () => {
    global.fetch = async () => {
      throw new Error("must not be called");
    };
    const h = harness({ channels: {} });
    const s = await h["get-all-channel-statuses"]();
    expect(s.telegram.status).toBe("disconnected");
    expect(s.telegram.enabled).toBe(false);
  });

  it("prefers the canonical channels.telegram block when both exist", async () => {
    const seen = [];
    global.fetch = async (url) => {
      seen.push(String(url));
      return { ok: true, json: async () => ({ ok: true, result: { username: "canonical_bot" } }) };
    };
    const h = harness({
      channel: { botToken: "111:legacy", chatId: "1", enabled: true, type: "telegram" },
      channels: { telegram: { botToken: "222:canonical", chatId: "2", enabled: true } },
    });
    const s = await h["get-all-channel-statuses"]();
    expect(s.telegram.message).toBe("@canonical_bot");
    expect(seen[0]).toContain("222:canonical");
  });

  it("does not mutate the config object it was given", async () => {
    global.fetch = async () => ({ ok: true, json: async () => ({ ok: true, result: { username: "x" } }) });
    const cfg = { channel: { botToken: "333:legacy", chatId: "3", type: "telegram" }, channels: {} };
    const h = harness(cfg);
    await h["get-all-channel-statuses"]();
    expect(cfg.channels.telegram).toBeUndefined();
  });
});
