/**
 * Channel Integration IPC Handlers
 * Handles: connect/send/screenshot for Telegram, Discord, Slack
 *          check-status for Telegram, Discord, Slack, WhatsApp, Twilio
 *          tunnel management (start/stop/status/download)
 *          get-all-channel-statuses, save-channel
 * Dependencies: loadConfig, saveConfig, checkSecurity,
 *               channel handlers (telegramHandler, discordHandler, etc),
 *               chatroomRelay, HQ_CONFIG
 */
const logger = require("../runtime/logger.js");

// ── Single owner for the 12 IPC failure envelopes below (was 12 verbatim copies).
// `e.message` alone answered `error: undefined` for a non-Error throw (a string or
// a bare rejection reason), so the panel showed "failed" with no reason at all.
// Coerced + bounded here; same contract as the sibling #3556 owner.
const _failMsg = (e) => String((e && e.message) || e).slice(0, 200);
const _fail = (e) => ({ success: false, error: _failMsg(e) });
// [2026-11-03 alex] Legacy configs predate the multi-channel shape: they carry a
// single `channel` block and no `channels.telegram`. TelegramHandler.init() already
// falls back to `config.channel`, but this status read only looked at `channels`,
// so the AnyWhere panel announced "No messaging app connected" while the bot was
// live and answering - exactly the "ghost agent" report (Ivan Fox PID 38128
// replying on Telegram, settings pane insisting there was no connection).
// Mirror the legacy block before reading; never mutate the caller's config.
function _channelsForStatus(config) {
  const channels = (config && config.channels) || {};
  const legacy = config && config.channel;
  const isTelegram = legacy && legacy.botToken && (!legacy.type || legacy.type === "telegram");
  if (channels.telegram && channels.telegram.botToken) return channels;
  if (!isTelegram) return channels;
  return {
    ...channels,
    telegram: {
      botToken: legacy.botToken,
      chatId: legacy.chatId,
      connected: true,
      enabled: legacy.enabled !== false,
      type: "telegram",
      connectionName: legacy.connectionName || "Telegram",
      _mirroredFromLegacy: true,
    },
  };
}


// [2026-11-09 eric] Channel status probing runs whenever Settings opens and
// handed raw exception text straight to the UI. Node fetch failures carry the
// request URL in `cause`, and the Telegram / WhatsApp / Twilio URLs embed live
// credentials (botToken in path, accessToken/accountSid) — so `e.message` was a
// credential-leak path as well as an unobservable one (D26-F001). `_safeChannelErr`
// keeps a user-meaningful label without echoing the error body; `_logChannelErr`
// emits ONE bounded warn per channel so a dead network cannot flood the log.
const _MAX_CHANNEL_ERR_CODES = 8;
const _loggedChannelErrCodes = new Set();
function logError(code, err) {
  try {
    if (_loggedChannelErrCodes.has(code)) return;
    if (_loggedChannelErrCodes.size >= _MAX_CHANNEL_ERR_CODES) return;
    _loggedChannelErrCodes.add(code);
    const detail = (err && (err.name || "Error")) +
      (err && (err.code || err.errno) ? ":" + (err.code || err.errno) : "");
    console.warn(`[ChannelStatus] ${code} failed (${detail}) — repeat suppressed`);
  } catch (_) { return; }
}
function _safeChannelErr(err) {
  if (!err) return "Unknown error";
  const name = err.name || "Error";
  if (name === "TimeoutError" || name === "AbortError") return "Timed out";
  const code = err.code || err.errno;
  return code ? `${name} (${code})` : name;
}

// [2026-11-13 david] debt 6: single owner for channel status probes. The five
// check-*-status handlers and get-all-channel-statuses each carried their own
// copy of the same pipeline (six copies) and had drifted — per-surface wording,
// per-surface status classes, and check-* still returned raw e.message: the
// D26-F001 credential leak (fetch failures embed the token-bearing URL) that
// the 2026-11-09 fix only closed on the get-all side. One table, one probe
// function; both IPC surfaces are thin adapters. Unified semantics: invalid
// credentials → "disconnected" + provider message; transport failure → "error"
// + _safeChannelErr label (never the raw body/URL).
const _CHANNEL_PROBES = {
  telegram: {
    url: (c) => `https://api.telegram.org/bot${c.botToken}/getMe`,
    bodyOk: (d) => d.ok, ok: (d) => `@${d.result.username}`, bad: (d) => d.description,
  },
  discord: {
    url: () => "https://discord.com/api/v10/users/@me",
    headers: (c) => ({ Authorization: `Bot ${c.botToken}` }),
    ok: (d) => `${d.username}#${d.discriminator}`, bad: () => "Invalid token",
  },
  slack: {
    url: () => "https://slack.com/api/auth.test",
    headers: (c) => ({ Authorization: `Bearer ${c.token}` }),
    bodyOk: (d) => d.ok, ok: (d) => d.team, bad: (d) => d.error,
  },
  whatsapp: {
    url: (c) => `https://graph.facebook.com/v18.0/${c.phoneNumberId}`,
    headers: (c) => ({ Authorization: `Bearer ${c.accessToken}` }),
    ok: () => "WhatsApp Business API connected",
    bad: (d) => (d && d.error && d.error.message) || "Invalid token",
  },
  twilio: {
    url: (c) => `https://api.twilio.com/2010-04-01/Accounts/${c.accountSid}.json`,
    headers: (c) => ({ Authorization: "Basic " + Buffer.from(`${c.accountSid}:${c.authToken}`).toString("base64") }),
    ok: (d) => d.friendly_name, bad: () => "Invalid credentials",
  },
  matrix: {
    url: (c) => `${c.homeserver}/_matrix/client/v3/account/whoami`,
    headers: (c) => ({ Authorization: `Bearer ${c.accessToken}` }),
    ok: (d) => d.user_id, bad: () => "Invalid token",
  },
};

async function _probeChannel(kind, creds) {
  const p = _CHANNEL_PROBES[kind];
  try {
    const res = await fetch(p.url(creds), {
      signal: AbortSignal.timeout(8000),
      ...(p.headers ? { headers: p.headers(creds) } : {}),
    });
    const data = await res.json();
    return p.bodyOk && p.bodyOk(data) || !p.bodyOk && res.ok
      ? { status: "connected", message: p.ok(data) }
      : { status: "disconnected", message: p.bad(data) };
  } catch (e) {
    logError(`${kind}_status`, e);
    return { status: "error", message: _safeChannelErr(e) };
  }
}

// check-* adapters: renderer-supplied creds; only the not-configured wording
// differs per channel, everything else is the shared probe owner above.
const _CHECK_GATES = {
  telegram: (c) => (c.botToken ? null : "No bot token configured"),
  discord: (c) => (c.botToken ? null : "No bot token configured"),
  slack: (c) => (c.token ? null : "No token configured"),
  whatsapp: (c) => (c.phoneNumberId && c.accessToken ? null : "No credentials configured"),
  twilio: (c) => (c.accountSid && c.authToken ? null : "No credentials configured"),
};
function _checkStatus(kind, creds) {
  const missing = _CHECK_GATES[kind](creds || {});
  return missing
    ? Promise.resolve({ status: "disconnected", message: missing })
    : _probeChannel(kind, creds);
}

// [2026-11-20 fay] debt 6.3: register() was 314 lines (L149-462) — one function
// owning all 23 handlers. Split into 7 single-owner registrars in this same
// file; register() is now a thin orchestrator calling them in the ORIGINAL
// wiring order. Bodies moved verbatim: no second copy of any logic, no lint
// threshold raised, no eslint-disable. Pinned literals kept byte-identical —
// p23-set05 G5 (.restart(freshConfig, getChatroomRelay()) + its comment) and
// both removeHandler race guards.

function _regTelegram(ipcMain, { loadConfig, saveConfig, getChannelHandlers, getChatroomRelay }) {
  // ============================================
  // TELEGRAM INTEGRATION
  // ============================================

  try { ipcMain.removeHandler("send-telegram"); } catch (e) { logError("remove-handler-race", e); }

  ipcMain.handle("connect-telegram", async (event, { botToken, chatId }) => {
    try {
      const config = loadConfig();
      config.channels = config.channels || {};
      config.channels.telegram = { botToken, chatId, connected: true, enabled: true };
      config.channel = { botToken, chatId, enabled: true };
      saveConfig(config);

      const testUrl = "https://api.telegram.org/bot" + botToken + "/getMe";
      const response = await fetch(testUrl, { signal: AbortSignal.timeout(8000) });
      const data = await response.json();

      if (data.ok) {
        const handlers = getChannelHandlers();
        if (handlers.telegramHandler) {
          handlers.telegramHandler.restart(loadConfig(), getChatroomRelay());
          logger.debug("[Main] Telegram handler restarted after connect");
        }
        return { success: true, bot: data.result };
      } else {
        return { success: false, error: data.description };
      }
    } catch (e) { return _fail(e); }
  });

  ipcMain.handle("send-telegram", async (event, { botToken, chatId, message }) => {
    try {
      const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(8000),
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: message }),
      });
      const data = await response.json();
      return data.ok ? { success: true } : { success: false, error: data.description };
    } catch (e) { return _fail(e); }
  });
}

function _regScreenshots(ipcMain, { loadConfig, checkSecurity }) {
  // [2026-11-13 david] debt 6: send-screenshot-telegram and
  // capture-and-send-screenshot were one pipeline copied twice (security gate →
  // config gate → capture → sendPhoto) and had already drifted — different step
  // order and disabled-message wording. One owner now; both channels are thin
  // adapters keeping their exact disabled-message. Unified order checks the
  // Telegram config before spending a desktopCapturer pass; no probe/retry
  // added, result shapes unchanged.
  async function _telegramScreenshot(disabledMsg) {
    if (!checkSecurity("screenCapture")) {
      return { success: false, error: disabledMsg };
    }
    try {
      const config = loadConfig();
      const telegram = config.channel;
      if (!telegram?.botToken || !telegram.chatId || telegram.enabled === false) {
        return { success: false, error: "Telegram not configured or disabled" };
      }

      const { desktopCapturer } = require("electron");
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1920, height: 1080 },
      });
      if (sources.length === 0) {
        return { success: false, error: "No screen sources found" };
      }

      const imageBuffer = sources[0].thumbnail.toPNG();
      const formData = new FormData();
      formData.append("chat_id", telegram.chatId);
      formData.append("photo", new Blob([imageBuffer]), "screenshot.png");
      formData.append("caption", "📸 YOY Screenshot - " + new Date().toLocaleString());

      const url = `https://api.telegram.org/bot${telegram.botToken}/sendPhoto`;
      const response = await fetch(url, { method: "POST", body: formData, signal: AbortSignal.timeout(8000) });
      const data = await response.json();
      return data.ok ? { success: true } : { success: false, error: data.description };
    } catch (e) { return _fail(e); }
  }

  ipcMain.handle("send-screenshot-telegram", () =>
    _telegramScreenshot("🔒 Screen capture disabled — enable in Security settings."));

  ipcMain.handle("capture-and-send-screenshot", () =>
    _telegramScreenshot("Screen capture disabled. Enable in Security settings."));
}

function _regDiscordSlack(ipcMain, { loadConfig, saveConfig }) {
  // ============================================
  // DISCORD INTEGRATION
  // ============================================

  ipcMain.handle("connect-discord", async (event, { botToken }) => {
    try {
      const config = loadConfig();
      config.channels = config.channels || {};
      config.channels.discord = { botToken, connected: true };
      saveConfig(config);
      return { success: true };
    } catch (e) { return _fail(e); }
  });

  ipcMain.handle("send-discord", async (event, { botToken, channelId, message }) => {
    try {
      const url = `https://discord.com/api/v10/channels/${channelId}/messages`;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(8000),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bot ${botToken}`,
        },
        body: JSON.stringify({ content: message }),
      });
      const data = await response.json();
      return response.ok ? { success: true } : { success: false, error: data.message };
    } catch (e) { return _fail(e); }
  });

  // ============================================
  // SLACK INTEGRATION
  // ============================================

  ipcMain.handle("connect-slack", async (event, { token }) => {
    try {
      const config = loadConfig();
      config.channels = config.channels || {};
      config.channels.slack = { token, connected: true };
      saveConfig(config);
      return { success: true };
    } catch (e) { return _fail(e); }
  });

  ipcMain.handle("send-slack", async (event, { token, channel, message }) => {
    try {
      const url = "https://slack.com/api/chat.postMessage";
      const response = await fetch(url, {
        signal: AbortSignal.timeout(8000),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ channel, text: message }),
      });
      const data = await response.json();
      return data.ok ? { success: true } : { success: false, error: data.error };
    } catch (e) { return _fail(e); }
  });
}

function _regStatusChecks(ipcMain) {
  // ============================================
  // CHANNEL STATUS CHECKING
  // ============================================

  ipcMain.handle("check-telegram-status", (event, { botToken }) => _checkStatus("telegram", { botToken }));

  ipcMain.handle("check-discord-status", (event, { botToken }) => _checkStatus("discord", { botToken }));

  ipcMain.handle("check-slack-status", (event, { token }) => _checkStatus("slack", { token }));

  ipcMain.handle("check-whatsapp-status", (event, { phoneNumberId, accessToken }) => _checkStatus("whatsapp", { phoneNumberId, accessToken }));

  ipcMain.handle("check-twilio-status", (event, { accountSid, authToken }) => _checkStatus("twilio", { accountSid, authToken }));
}

function _regTunnel(ipcMain, { loadConfig, HQ_CONFIG }) {
  // ============================================
  // TUNNEL MANAGEMENT
  // ============================================

  // Note: cfTunnel state is registrar-scoped — fresh per register() call,
  // matching the closure lifetime it had inside the old monolithic register().
  let cfTunnel = null;

  ipcMain.handle("tunnel-start", async (event, { mode, tunnelName }) => {
    try {
      const { CloudflareTunnel } = require("../webhooks/cloudflare-tunnel");
      if (cfTunnel?.running) return { success: true, url: cfTunnel.publicUrl };
      cfTunnel = new CloudflareTunnel({ port: HQ_CONFIG?.ports?.webhook ?? loadConfig()?.ports?.webhook ?? 3847 });
      let url;
      if (mode === "named" && tunnelName) {
        url = await cfTunnel.startNamedTunnel(tunnelName);
      } else {
        url = await cfTunnel.startQuickTunnel();
      }
      return { success: true, url };
    } catch (e) { return _fail(e); }
  });

  // [2026-11-25 W67-stopTunnel-guard] tunnel-stop had NO failure path: it returned
  // {success:true} unconditionally and threw away CloudflareTunnel.stop()'s result,
  // so a tunnel whose kill() signal was never delivered was reported as stopped.
  // Keep the instance alive on failure so tunnel-status keeps telling the truth.
  ipcMain.handle("tunnel-stop", async () => {
    try {
      if (cfTunnel) {
        const res = cfTunnel.stop();
        if (res && res.ok === false) {
          return { success: false, error: res.reason || "tunnel still running" };
        }
        cfTunnel = null;
      }
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("tunnel-status", async () => {
    if (!cfTunnel) return { running: false };
    return cfTunnel.getStatus();
  });

  ipcMain.handle("tunnel-download", async () => {
    try {
      const { CloudflareTunnel } = require("../webhooks/cloudflare-tunnel");
      const t = new CloudflareTunnel();
      const binary = await t.findBinary();
      if (binary) return { success: true, path: binary, downloaded: false };
      const dl = await t.download();
      return { success: true, path: dl, downloaded: true };
    } catch (e) { return _fail(e); }
  });
}

function _regGetAllStatuses(ipcMain, { loadConfig }) {
  // ============================================
  // GET ALL CHANNEL STATUSES
  // ============================================

  try { ipcMain.removeHandler("get-all-channel-statuses"); } catch (e) { logError("remove-handler-race", e); }

  ipcMain.handle("get-all-channel-statuses", async () => {
    try {
    const config = loadConfig();
    const channels = _channelsForStatus(config);
    const statuses = {};

    // Live probes run through the _CHANNEL_PROBES single-owner table; gates keep each channel's exact config-presence check from the inline code.
    const gates = {
      telegram: (c) => !!c?.botToken,
      discord: (c) => !!c?.botToken,
      slack: (c) => !!c?.token,
      whatsapp: (c) => !!(c?.enabled && c?.accessToken && c?.phoneNumberId),
      twilio: (c) => !!(c?.accountSid && c?.authToken),
      matrix: (c) => !!(c?.homeserver && c?.accessToken),
    };
    for (const kind of Object.keys(_CHANNEL_PROBES)) {
      const cfg = channels[kind];
      statuses[kind] = gates[kind](cfg)
        ? { ...await _probeChannel(kind, cfg), enabled: kind === "whatsapp" ? true : cfg.enabled }
        : { status: "disconnected", message: "Not configured", enabled: false };
    }

    // Webhook/poll-based channels (Lark/Feishu, WeCom, Zalo, QQ, LINE, Messenger, DingTalk, Weixin) —
    // hidden from UI for launch. Report honestly: config-only, no live verification.
    // [W1121] weixin was MISSING here, so a correctly configured (and connected) WeChat channel
    // rendered as "not connected" in Settings — the status map simply had no entry for it.
    for (const ch of ["dingtalk", "line", "messenger", "lark", "wecom", "zalo", "qq", "weixin"]) {
      statuses[ch] = channels[ch]?.enabled
        ? { status: "unverified", message: "Configured (no live check)", enabled: true }
        : { status: "disconnected", message: "Not configured", enabled: false };
    }

    return statuses;
    } catch (e) {
      logger.error("[ChannelStatuses] probe failed:", e.message);
      return _fail(e);
    }
  });
}

function _regSaveLoadChannel(ipcMain, { loadConfig, saveConfig, getChannelHandlers, getChatroomRelay }) {
  // ============================================
  // SAVE CHANNEL CONFIG
  // ============================================

  ipcMain.handle("save-channel", async (event, { channelName, config: channelConfig }) => {
    try {
      const fullConfig = loadConfig();
      fullConfig.channels = fullConfig.channels || {};
      fullConfig.channels[channelName] = channelConfig;

      if (channelName === "telegram") {
        fullConfig.channel = channelConfig;
      }

      saveConfig(fullConfig);

      // Restart channel handler with new config
      const freshConfig = loadConfig();
      const handlers = getChannelHandlers();
      const handlerMap = {
        telegram: "telegramHandler",
        discord: "discordHandler",
        whatsapp: "whatsappHandler",
        slack: "slackHandler",
        matrix: "matrixHandler",
        dingtalk: "dingtalkHandler",
        line: "lineHandler",
        messenger: "messengerHandler",
        lark: "larkHandler",
        wecom: "wecomHandler",
        zalo: "zaloHandler",
        qq: "qqHandler",
        weixin: "weixinHandler",
      };
      const handlerName = handlerMap[channelName];
      if (handlerName && handlers[handlerName]) {
        handlers[handlerName].restart(freshConfig, getChatroomRelay());
        logger.debug(`[Main] ${channelName} handler restarted after save`);
      }

      return { success: true };
    } catch (e) {
      console.error("[SaveChannel] Error:", e.message);
      return _fail(e);
    }
  });

  // Load channel config
  ipcMain.handle("load-channel-config", async (event, channelName) => {
    try {
      const config = loadConfig();
      return { success: true, config: config.channels?.[channelName] || {} };
    } catch (e) { return _fail(e); }
  });
}

function register(ipcMain, deps) {
  _regTelegram(ipcMain, deps);
  _regScreenshots(ipcMain, deps);
  _regDiscordSlack(ipcMain, deps);
  _regStatusChecks(ipcMain, deps);
  _regTunnel(ipcMain, deps);
  _regGetAllStatuses(ipcMain, deps);
  _regSaveLoadChannel(ipcMain, deps);
}

module.exports = { register };
