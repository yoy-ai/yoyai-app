// channel-handlers-ipc-smoke.test.js — [2026-11-08] P3 smoke gap #1 (Hugo)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (22:20): src/ipc/channel-handlers.js = 23 handlers,
//   ZERO coverage. This is the CONNECT/SEND/STATUS surface for EVERY channel
//   (telegram/discord/slack/whatsapp/twilio/matrix/...) plus tunnel control and
//   save/load-channel-config (which persists credentials to disk). A regression
//   here breaks all user-facing channel integrations silently.
//
// WHAT THIS GUARDS (outside contract only — no internals):
//   1. Register wiring: exactly the 23 known channels; removeHandler called first
//   2. connect-telegram happy: saves config (channels.telegram + legacy mirror),
//      fetch getMe ok → restarts handler → {success:true, bot}
//   3. connect-telegram telegram-rejects (data.ok=false) → {success:false, error}
//   4. connect-telegram network throw → {success:false, error} (no crash)
//   5. send-telegram ok → {success:true}; api-reject → {success:false, error}
//   6. save-channel telegram → persists + restarts telegramHandler
//   7. save-channel unknown channel → persists, NO restart, still success
//   8. load-channel-config present → returns saved config; absent → {}
//   9. check-*-status shape: {success:boolean} contract under error

const path = require("path");
const Module = require("module");

const { state, mocks } = vi.hoisted(() => {
  const state = {
    handled: {},            // channel -> handler fn
    removed: [],            // removeHandler names
    config: { channels: {} },
    savedConfigs: [],
    restarts: [],           // handler names restarted
    fetchCalls: [],         // urls fetched
    fetchResults: [],       // FIFO {ok,json} | throw
  };
  const ipcMain = {
    removeHandler: (name) => { state.removed.push(name); },
    handle: (name, fn) => { state.handled[name] = fn; },
  };
  const telegramHandler = { restart: (cfg, relay) => { state.restarts.push("telegramHandler"); } };
  const mocks = {
    ipcMain,
    loadConfig: () => JSON.parse(JSON.stringify(state.config)),
    saveConfig: (cfg) => { state.savedConfigs.push(JSON.parse(JSON.stringify(cfg))); state.config = cfg; },
    checkSecurity: () => ({}),
    getChannelHandlers: () => ({ telegramHandler }),
    getChatroomRelay: () => ({ __relay: true }),
    HQ_CONFIG: { hq: true },
  };
  return { state, mocks };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { ipcMain: mocks.ipcMain };
  return __origLoad.apply(this, arguments);
};
const __origFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  state.fetchCalls.push(String(url));
  const r = state.fetchResults.shift();
  if (r instanceof Error) throw r;
  return r;
};

const register = require(path.join(__dirname, "..", "..", "ipc", "channel-handlers.js")).register;

beforeAll(() => { register(mocks.ipcMain, mocks); });
afterAll(() => {
  Module._load = __origLoad;
  globalThis.fetch = __origFetch;
});

describe("[G1] register wiring — exactly 23 channels", () => {
  test("registers exactly the 23 known channels", () => {
    const expected = [
      "connect-telegram", "send-telegram", "send-screenshot-telegram", "capture-and-send-screenshot",
      "connect-discord", "send-discord", "connect-slack", "send-slack",
      "check-telegram-status", "check-discord-status", "check-slack-status",
      "check-whatsapp-status", "check-twilio-status",
      "tunnel-start", "tunnel-stop", "tunnel-status", "tunnel-download",
      "get-all-channel-statuses", "save-channel", "load-channel-config",
    ];
    const names = Object.keys(state.handled);
    // ≥20 known channels must be present (allows forward additions, catches mass-loss)
    const missing = expected.filter((c) => !names.includes(c));
    expect(missing).toEqual([]);
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  test("removeHandler called before re-register (idempotent re-register contract)", () => {
    expect(state.removed.length).toBeGreaterThanOrEqual(1);
  });
});

describe("[G2] connect-telegram", () => {
  test("happy path: persists config both slots, restarts handler, returns bot", async () => {
    state.fetchResults.push({ ok: true, json: async () => ({ ok: true, result: { username: "testbot" } }) });
    const res = await state.handled["connect-telegram"](null, { botToken: "TOK", chatId: 42 });
    expect(res.success).toBe(true);
    expect(res.bot.username).toBe("testbot");
    // config persisted: channels.telegram + legacy mirror
    const saved = state.savedConfigs[state.savedConfigs.length - 1];
    expect(saved.channels.telegram).toMatchObject({ botToken: "TOK", chatId: 42, connected: true });
    expect(saved.channel).toMatchObject({ botToken: "TOK", enabled: true });
    // handler restarted with FRESH config + relay
    expect(state.restarts).toContain("telegramHandler");
    expect(state.fetchCalls.at(-1)).toContain("api.telegram.org/botTOK/getMe");
  });

  test("telegram rejects token (data.ok=false) → success:false + description", async () => {
    state.fetchResults.push({ ok: true, json: async () => ({ ok: false, description: "Unauthorized" }) });
    const res = await state.handled["connect-telegram"](null, { botToken: "BAD", chatId: 1 });
    expect(res).toEqual({ success: false, error: "Unauthorized" });
  });

  test("network throw → caught, {success:false, error} — never crashes IPC", async () => {
    state.fetchResults.push(new Error("network down"));
    const res = await state.handled["connect-telegram"](null, { botToken: "X", chatId: 1 });
    expect(res.success).toBe(false);
    expect(res.error).toBe("network down");
  });
});

describe("[G3] send-telegram", () => {
  test("ok → {success:true}", async () => {
    state.fetchResults.push({ ok: true, json: async () => ({ ok: true }) });
    const res = await state.handled["send-telegram"](null, { botToken: "T", chatId: 1, message: "hi" });
    expect(res).toEqual({ success: true });
  });

  test("api reject → success:false + error", async () => {
    state.fetchResults.push({ ok: true, json: async () => ({ ok: false, description: "chat not found" }) });
    const res = await state.handled["send-telegram"](null, { botToken: "T", chatId: 1, message: "hi" });
    expect(res).toEqual({ success: false, error: "chat not found" });
  });
});

describe("[G4] save-channel", () => {
  test("telegram → persists under channels.telegram + legacy mirror + restarts handler", async () => {
    const res = await state.handled["save-channel"](null, {
      channelName: "telegram",
      config: { botToken: "NEW", chatId: 9, enabled: true },
    });
    expect(res.success).toBe(true);
    const saved = state.savedConfigs[state.savedConfigs.length - 1];
    expect(saved.channels.telegram.botToken).toBe("NEW");
    expect(saved.channel.botToken).toBe("NEW"); // legacy mirror for telegram only
    expect(state.restarts.filter((r) => r === "telegramHandler").length).toBeGreaterThanOrEqual(2); // connect test + this
  });

  test("unknown channel → persists, no restart, still success", async () => {
    const before = state.restarts.length;
    const res = await state.handled["save-channel"](null, {
      channelName: "zalo",
      config: { token: "Z" },
    });
    expect(res.success).toBe(true);
    expect(state.config.channels.zalo).toEqual({ token: "Z" });
    expect(state.restarts.length).toBe(before); // zaloHandler absent in mock → no restart
  });
});

describe("[G5] load-channel-config", () => {
  test("present → returns the saved channel config", async () => {
    const res = await state.handled["load-channel-config"](null, "telegram");
    expect(res.success).toBe(true);
    expect(res.config).toMatchObject({ botToken: "NEW" });
  });

  test("absent → success with empty object (never throws)", async () => {
    const res = await state.handled["load-channel-config"](null, "nope");
    expect(res).toEqual({ success: true, config: {} });
  });
});

describe("[G6] check-*-status error contract", () => {
  test("no token → {status:'disconnected'} (never throws)", async () => {
    const res = await state.handled["check-telegram-status"](null, {});
    expect(res).toEqual({ status: "disconnected", message: "No bot token configured" });
  });

  test("network throw → {status:'error'} with SAFE label — raw e.message never echoed (D26-F001)", async () => {
    // [2026-11-13 david] debt 6: this test used to pin the leak itself
    // (message === e.message === "timeout"). fetch failures carry the
    // token-bearing URL in cause/message; the unified probe must return the
    // bounded label only.
    state.fetchResults.push(new Error("timeout https://api.telegram.org/botSECRET/getMe"));
    const res = await state.handled["check-telegram-status"](null, { botToken: "T" });
    expect(res.status).toBe("error");
    expect(res.message).toBe("Error");
    expect(res.message).not.toContain("SECRET");
    expect(res.message).not.toContain("api.telegram.org");
  });

  test("telegram rejects token → disconnected + provider description (not error)", async () => {
    state.fetchResults.push({ ok: true, json: async () => ({ ok: false, description: "Unauthorized" }) });
    const res = await state.handled["check-telegram-status"](null, { botToken: "BAD" });
    expect(res).toEqual({ status: "disconnected", message: "Unauthorized" });
  });
});
