/**
 * Channel Connect/Send IPC Handlers
 * Extracted from src/main.js
 * Handles: WhatsApp, Messenger, LINE, Twilio, WeChat, QQ, KakaoTalk, Teams, Google Chat
 * Dependencies: loadConfig, saveConfig
 */

function register(ipcMain, deps) {
  const { loadConfig, saveConfig } = deps;
  const { WeixinHandler } = require("../chatroom/weixin");
  const { makeWarnOnce, emsg } = require("../tools/warn-once-owner");

  // SINGLE OWNER for what used to be 14 byte-identical error arms:
  //   `catch (e) { return { success: false, error: e.message }; }`
  // Two defects that silence hid:
  //  (1) e.message is undefined when the throw is not an Error (a rejected string,
  //      a bare undefined), so the renderer got { success:false, error: undefined }
  //      and the connect button reported nothing at all. emsg() already owns that.
  //  (2) nothing was ever logged, so a channel that could not connect left no trace
  //      anywhere in the logs — "it just doesn't work" was undiagnosable.
  // Bounded: at most one line per channel per process, via the existing owner.
  const _warnConnectFail = makeWarnOnce("channel-connect");
const _warnWeixinRestart = makeWarnOnce("channel-connect-weixin");
  function _handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (e) {
        const msg = emsg(e);
        _warnConnectFail(channel, channel + " failed: " + msg);
        return { success: false, error: msg };
      }
    });
  }

  _handle("connect-whatsapp", async (event, { phoneNumberId, accessToken }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.whatsapp = { phoneNumberId, accessToken, enabled: true };
    saveConfig(config);

    const testUrl = `https://graph.facebook.com/v18.0/${phoneNumberId}`;
    const response = await fetch(testUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000),
    });

    if (response.ok) {
      return { success: true, message: "WhatsApp connected" };
    }
    return { success: false, error: "Invalid credentials" };
  });

  _handle("send-whatsapp", async (event, { phoneNumberId, accessToken, to, message }) => {
    const url = `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: to,
        type: "text",
        text: { body: message },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    return data.id ? { success: true, messageId: data.id } : { success: false, error: data.error?.message };
  });

  _handle("connect-messenger", async (event, { pageId, accessToken }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.messenger = { pageId, accessToken, enabled: true };
    saveConfig(config);
    return { success: true, message: "Messenger connected" };
  });

  _handle("connect-line", async (event, { channelId, channelSecret, accessToken }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.line = { channelId, channelSecret, accessToken, enabled: true };
    saveConfig(config);
    return { success: true, message: "LINE connected" };
  });

  _handle("connect-twilio", async (event, { accountSid, authToken, phoneNumber }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.twilio = { accountSid, authToken, phoneNumber, enabled: true };
    saveConfig(config);
    return { success: true, message: "Twilio connected" };
  });

  _handle("send-twilio-sms", async (event, { accountSid, authToken, to, message }) => {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
    const auth = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
    // FIX IPC-03 F5: empty From is always rejected by Twilio — fall back to the
    // phone number saved by connect-twilio.
    const from = loadConfig().channels?.twilio?.phoneNumber || "";
    const params = new URLSearchParams({ To: to, ...(from ? { From: from } : {}), Body: message });
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    return data.sid ? { success: true, messageId: data.sid } : { success: false, error: data.message };
  });

  _handle("connect-wechat", async (event, { appId, appSecret }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.wechat = { appId, appSecret, enabled: true };
    saveConfig(config);
    return { success: true, message: "WeChat connected" };
  });

  _handle("connect-weixin", async (event, { accountId, token, baseUrl }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.weixin = { accountId, token, baseUrl: baseUrl || "", enabled: true };
    saveConfig(config);
    // [W1121] Saving the config is not connecting: the live handler only picks up new
    // credentials through restart(). Without this the one-shot connect path reported
    // success and the channel stayed dead until the app was restarted.
    try {
      if (typeof deps.getChannelHandlers === "function") {
        const handler = deps.getChannelHandlers()?.weixinHandler;
        if (handler && typeof handler.restart === "function") {
          handler.restart(config, deps.getChatroomRelay?.() || null);
        }
      }
    } catch (e) {
      _warnWeixinRestart("weixin-restart", `connect-weixin saved but restart failed: ${emsg(e)}`);
    }
    return { success: true, message: "Weixin (iLink) connected" };
  });

  // QR login helper — get_bot_qrcode → get_qrcode_status (one-click Weixin setup)
  _handle("weixin-get-qr", async () => {
    const handler = new WeixinHandler();
    const data = await handler.requestQRCode();
    return { success: true, qrcode: data.qrcode, img: data.qrcode_img_content || "", url: data.url || "" };
  });

  _handle("weixin-check-qr", async (event, { qrcode }) => {
    const handler = new WeixinHandler();
    const data = await handler.checkQRStatus(qrcode);
    return {
      success: true,
      status: data.status,
      token: data.bot_token || "",
      baseUrl: data.baseurl || "",
      accountId: data.ilink_bot_id || data.account_id || "",
    };
  });

  _handle("connect-qq", async (event, { appId, appKey }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.qq = { appId, appKey, enabled: true };
    saveConfig(config);
    return { success: true, message: "QQ connected" };
  });

  _handle("connect-kakaotalk", async (event, { appKey, accessToken }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.kakaotalk = { appKey, accessToken, enabled: true };
    saveConfig(config);
    return { success: true, message: "KakaoTalk connected" };
  });

  _handle("connect-teams", async (event, { tenantId, clientId, clientSecret }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.teams = { tenantId, clientId, clientSecret, enabled: true };
    saveConfig(config);
    return { success: true, message: "Microsoft Teams connected" };
  });

  _handle("connect-googlechat", async (event, { serviceAccount }) => {
    const config = loadConfig();
    config.channels = config.channels || {};
    config.channels.googlechat = { serviceAccount, enabled: true };
    saveConfig(config);
    return { success: true, message: "Google Chat configured" };
  });
}

module.exports = { register };
