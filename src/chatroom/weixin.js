// ============================================
// YOY Weixin (微信) Channel Handler — Personal WeChat
// PORTED from Hermes Agent weixin.py (MIT, RongleCat/hermes-wechat + NousResearch)
// Uses Tencent's iLink Bot API — long-polling, NO public webhook/endpoint needed
// Proven pattern: getUpdates long-poll → receive → relay; sendMessage for outbound
// QR login: get_bot_qrcode → scan → get_qrcode_status → account_id + token
// ============================================

const crypto = require("crypto");

// ── iLink protocol constants (mirrors Hermes weixin.py) ──────────────────────
const ILINK_BASE_URL = "https://ilinkai.weixin.qq.com";
const ILINK_APP_ID = "bot";
const CHANNEL_VERSION = "2.1.3"; // mirrors package version
// iLink-App-ClientVersion: 0x00MMNNPP (2.1.3 → 0x00020103 = 131331)
const ILINK_APP_CLIENT_VERSION = (2 << 16) | (1 << 8) | 3;

const EP_GET_UPDATES = "ilink/bot/getupdates";
const EP_SEND_MESSAGE = "ilink/bot/sendmessage";
const EP_SEND_TYPING = "ilink/bot/sendtyping";
const EP_GET_BOT_QR = "ilink/bot/get_bot_qrcode";
const EP_GET_QR_STATUS = "ilink/bot/get_qrcode_status";

// Timeouts
const LONG_POLL_TIMEOUT_MS = 35000;
const API_TIMEOUT_MS = 15000;
const QR_POLL_TIMEOUT_MS = 35000;

// Retry / backoff
const MAX_CONSECUTIVE_FAILURES = 3;
const BACKOFF_DELAY_S = 30;
const SESSION_EXPIRED_ERRCODE = -14;

// Message constants
const MSG_TYPE_BOT = 2;
const MSG_STATE_FINISH = 2;
const ITEM_TEXT = 1;
const ITEM_IMAGE = 2;
const ITEM_VOICE = 3;
const ITEM_FILE = 4;
const ITEM_VIDEO = 5;

const logger = {
  info: (...a) => require("../runtime/logger.js").info("[Weixin]", ...a),
  debug: (...a) => require("../runtime/logger.js").debug("[Weixin:debug]", ...a),
  warn: (...a) => console.warn("[Weixin:warn]", ...a),
  error: (...a) => console.error("[Weixin:error]", ...a),
};

// ── iLink request helpers (ported from weixin.py) ────────────────────────────

function _randomWechatUin() {
  // X-WECHAT-UIN: random uint32 → decimal string → base64 (mirrors api.ts)
  const val = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(val)).toString("base64");
}

function _buildHeaders(token, body) {
  const h = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "Content-Length": String(Buffer.byteLength(body, "utf-8")),
    "X-WECHAT-UIN": _randomWechatUin(),
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

function _buildBaseInfo() {
  return { channel_version: CHANNEL_VERSION };
}

function _ensureTrailingSlash(url) {
  return url.endsWith("/") ? url : url + "/";
}

async function _apiPost(baseUrl, endpoint, payload, token, timeoutMs = API_TIMEOUT_MS) {
  const url = _ensureTrailingSlash(baseUrl) + endpoint;
  const body = JSON.stringify({ ...payload, base_info: _buildBaseInfo() });
  const headers = _buildHeaders(token, body);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    const raw = await resp.text();
    if (!resp.ok) {
      throw new Error(`iLink ${endpoint} HTTP ${resp.status}: ${raw.slice(0, 200)}`);
    }
    return JSON.parse(raw);
  } catch (e) {
    if (e.name === "AbortError") {
      throw new Error(`iLink ${endpoint} timeout after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// GET helper for QR endpoints (query-string auth, no body)
async function _apiGet(baseUrl, endpoint, query, token, timeoutMs = API_TIMEOUT_MS) {
  const url = _ensureTrailingSlash(baseUrl) + endpoint + (query ? "?" + query : "");
  const headers = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": _randomWechatUin(),
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { method: "GET", headers, signal: controller.signal });
    const raw = await resp.text();
    if (!resp.ok) {
      throw new Error(`iLink ${endpoint} HTTP ${resp.status}: ${raw.slice(0, 200)}`);
    }
    return JSON.parse(raw);
  } catch (e) {
    if (e.name === "AbortError") {
      throw new Error(`iLink ${endpoint} timeout after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ── WeixinHandler — YOY interface (matches DingTalk/Lark/QQ pattern) ─────────

class WeixinHandler {
  constructor() {
    this.accountId = null; // ilink_bot_id from QR login
    this.token = null;
    this.baseUrl = ILINK_BASE_URL;
    this.relay = null;
    this.initialized = false;
    this.connected = false;
    this._polling = false;
    this._stopPolling = false;
    this._getUpdatesBuf = null; // cursor buffer for long-poll continuation
    this._contextTokens = {}; // per (peer) context_token persistence (in-memory)
    this._seenMsgs = new Map(); // message_id → timestamp (5-min dedup window)
    this._consecutiveFailures = 0;
    this._sessionPausedUntil = 0;
    // [W1121] Reply continuity + test-injectable pacing. Relay command responses
    // (_sendCommandResponse) call the registered handler with a PLAIN STRING, so
    // send() needs a peer to fall back on — the last inbound peer is the only
    // honest answer (WeChat personal bot has no "default chat").
    this._lastPeer = null;
    this._retryDelayMs = 2000;
    this._backoffDelayMs = BACKOFF_DELAY_S * 1000;
    this._sessionPauseMs = 10 * 60 * 1000;
    // [W1121] Each start gets a generation. A long-poll in flight when we stop+re-init
    // (save-channel/restart) used to wake up with _stopPolling back to false and keep
    // running beside the new loop — two loops, duplicated replies. The old loop now
    // exits because its generation is stale.
    // [W1121] Minimum gap between successful polls. The real iLink long-poll blocks up to
    // 35s server-side, so this loop never needed its own pacing — but any fast-returning
    // intermediary (proxy that ends the poll early, cached 200, instant ret!=0) turned the
    // while-loop into a hot loop: 100% CPU, memory climbing through the response path.
    this._minPollGapMs = 250;
    this._pollGeneration = 0;
  }

  // ------------------------------------------------------------------
  // init(config, relay) — YOY interface, kept identical
  // ------------------------------------------------------------------
  init(config, relay) {
    if (this.initialized) {
      logger.info("Already initialized, skipping duplicate init");
      return;
    }

    const wxConfig = config.channels?.weixin || config.channel?.weixin;

    if (!wxConfig?.enabled || (!wxConfig.token && !wxConfig.accountId)) {
      logger.info("Not configured or disabled");
      return;
    }

    this.accountId = wxConfig.accountId || "";
    this.token = wxConfig.token || "";
    this.baseUrl = wxConfig.baseUrl || ILINK_BASE_URL;
    this.relay = relay;
    this.initialized = true;

    logger.info(
      "Initialized accountId=" +
        (this.accountId ? this.accountId.substring(0, 8) + "..." : "(none, token mode)")
    );

    this._startPolling();
  }

  // ------------------------------------------------------------------
  // QR login — get_bot_qrcode → get_qrcode_status (for the one-click helper)
  // ------------------------------------------------------------------
  async requestQRCode() {
    // GET /ilink/bot/get_bot_qrcode?bot_type=3
    // Returns { qrcode, qrcode_img_content (base64), url }
    return _apiGet(this.baseUrl, EP_GET_BOT_QR, "bot_type=3");
  }

  async checkQRStatus(qrcode) {
    // GET /ilink/bot/get_qrcode_status?qrcode=xxx
    // Returns { status: "confirmed"|"waiting"|..., bot_token?, baseurl?, account_id? }
    return _apiGet(this.baseUrl, EP_GET_QR_STATUS, `qrcode=${encodeURIComponent(qrcode)}`);
  }

  // ------------------------------------------------------------------
  // Inbound — long-poll getUpdates loop (no webhook needed)
  // ------------------------------------------------------------------
  _startPolling() {
    this._polling = true;
    this._stopPolling = false;
    const gen = ++this._pollGeneration;
    this._pollLoop(gen).catch((e) => {
      logger.error("Poll loop crashed: " + (e?.message || e));
      this.connected = false;
    });
  }

  async _pollLoop(gen = this._pollGeneration) {
    const _stale = () => gen !== this._pollGeneration;
    while (!this._stopPolling && !_stale()) {
      // Session-expired backoff pause
      if (this._sessionPausedUntil > Date.now()) {
        await new Promise((r) => setTimeout(r, Math.min(10000, this._sessionPausedUntil - Date.now())));
        continue;
      }

      try {
        const resp = await _apiPost(
          this.baseUrl,
          EP_GET_UPDATES,
          { get_updates_buf: this._getUpdatesBuf || "" },
          this.token,
          LONG_POLL_TIMEOUT_MS
        );

        this.connected = true;
        this._consecutiveFailures = 0;

        // Handle session expired / auth errors
        const ret = resp.ret;
        if (ret === SESSION_EXPIRED_ERRCODE) {
          logger.warn("iLink session expired, pausing 10min then retry");
          this._sessionPausedUntil = Date.now() + this._sessionPauseMs;
          continue;
        }
        if (ret !== 0 && ret !== undefined) {
          logger.warn("iLink getupdates ret=" + ret + " " + (resp.msg || ""));
        }

        // Update cursor buffer for continuation
        if (resp.get_updates_buf) this._getUpdatesBuf = resp.get_updates_buf;

        // Process inbound messages
        const msgs = resp.msgs || [];
        for (const msg of msgs) {
          await this._processMessage(msg);
        }

        // Pace a fast-returning poll (see _minPollGapMs). A real long-poll already waited.
        if (this._minPollGapMs > 0) await new Promise((r) => setTimeout(r, this._minPollGapMs));
      } catch (e) {
        this._consecutiveFailures++;
        this.connected = false;
        const isTimeout = (e?.message || "").includes("timeout");
        if (isTimeout) {
          // Long-poll timeout is normal — just retry immediately
          logger.debug("getUpdates long-poll timeout, retrying");
          continue;
        }
        logger.warn(
          "getUpdates error (" + this._consecutiveFailures + "/" + MAX_CONSECUTIVE_FAILURES + "): " + (e?.message || e)
        );
        if (this._consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          logger.info("Backing off " + this._backoffDelayMs / 1000 + "s after consecutive failures");
          this._consecutiveFailures = 0;
          await new Promise((r) => setTimeout(r, this._backoffDelayMs));
        } else {
          await new Promise((r) => setTimeout(r, this._retryDelayMs));
        }
      }
    }
    this.connected = false;
  }

  // Process one inbound message (ported from weixin.py _process_message)
  async _processMessage(msg) {
    const fromUserId = msg.from_user_id || "";

    // Filter self-messages
    if (this.accountId && fromUserId === this.accountId) return;

    // Dedup by message_id (5-min sliding window)
    const messageId = msg.message_id || "";
    if (messageId) {
      const now = Date.now();
      if (this._seenMsgs.has(messageId)) return;
      this._seenMsgs.set(messageId, now);
      // Clean old entries
      for (const [id, ts] of this._seenMsgs) {
        if (now - ts > 5 * 60 * 1000) this._seenMsgs.delete(id);
      }
    }

    if (!this.relay) {
      logger.debug("No relay attached, dropping message");
      return;
    }

    // Build a channel-shaped message for the relay
    const text = this._extractText(msg);
    if (!text) return; // only text/voice-transcript handled for now

    // Persist context_token per peer for reply continuity
    const peer = fromUserId;
    if (peer) this._lastPeer = peer;
    if (msg.context_token) this._contextTokens[peer] = msg.context_token;

    const channelMsg = {
      channel: "weixin",
      from: fromUserId,
      to: msg.to_user_id || "",
      text,
      messageId,
      timestamp: Date.now(),
      contextToken: msg.context_token,
    };

    try {
      await this.relay.receiveMessage("weixin", channelMsg);
    } catch (e) {
      logger.error("relay.receiveMessage failed: " + (e?.message || e));
    }
  }

  // Extract plain text from item_list (type 1 = text; type 3 = voice transcript)
  _extractText(msg) {
    const items = msg.item_list || [];
    const texts = [];
    for (const item of items) {
      if (item.type === ITEM_TEXT && item.text_item?.text) {
        texts.push(item.text_item.text);
      } else if (item.type === ITEM_VOICE && item.voice_item?.rec_text) {
        texts.push(item.voice_item.rec_text); // voice transcript (if provided)
      }
    }
    return texts.join("\n");
  }

  // ------------------------------------------------------------------
  // Outbound — sendMessage (YOY interface)
  // ------------------------------------------------------------------
  async send(message, metadata) {
    if (!this.token) {
      throw new Error("Weixin not authenticated (no token)");
    }

    const text = typeof message === "string" ? message : message?.text;
    if (!text) return { success: false, error: "No message text" };

    // Resolve recipient. Relay has two call shapes: sendToChannel() passes an object
    // ({to, text}), _sendCommandResponse() passes a bare string — for the string form
    // the only honest peer is the last one that messaged us.
    const peer =
      metadata?.to ||
      metadata?.peer ||
      metadata?.from ||
      (typeof message === "object" ? message?.to : null) ||
      this._lastPeer;
    if (!peer) return { success: false, error: "No recipient (to/peer/from)" };

    // Reuse the last context_token for this peer (reply continuity)
    const contextToken = metadata?.contextToken || this._contextTokens[peer];

    const payload = {
      msg: {
        to_user_id: peer,
        message_type: MSG_TYPE_BOT,
        message_state: MSG_STATE_FINISH,
        item_list: [{ type: ITEM_TEXT, text_item: { text } }],
      },
    };
    if (contextToken) payload.msg.context_token = contextToken;

    const resp = await _apiPost(this.baseUrl, EP_SEND_MESSAGE, payload, this.token);
    if (resp.ret !== 0 && resp.ret !== undefined) {
      throw new Error("iLink sendmessage ret=" + resp.ret + " " + (resp.msg || ""));
    }
    return { success: true, messageId: resp.message_id || "" };
  }

  // ------------------------------------------------------------------
  // getStatus — honest status (same as DingTalk pattern)
  // ------------------------------------------------------------------
  getStatus() {
    return {
      channel: "weixin",
      enabled: this.initialized,
      connected: this.connected,
      mode: "long-poll",
    };
  }

  // Stop/cleanup
  disconnect() {
    this._stopPolling = true;
    this.connected = false;
    // [W1121] RESET the lifecycle flags. init() early-returns while `initialized` is
    // true, so without this: (a) save-channel → restart() called stop()+init() and the
    // channel stayed dead until the app was restarted; (b) a Disconnect in Settings
    // could never be followed by a Connect in the same session.
    this.initialized = false;
    this._polling = false;
    this._consecutiveFailures = 0;
    this._sessionPausedUntil = 0;
    logger.info("Disconnected");
  }

  // Alias for main.js stop call
  stop() {
    this.disconnect();
  }

  // Hot-reload: save-channel 後無需重啟 app
  restart(config, relay) {
    try {
      logger.info("[Weixin] Restarting with new config");
      this.stop();
    } catch (e) {
      logger.warn("[Weixin] cleanup during restart: " + e.message);
    }
    this.init(config, relay);
  }
}

module.exports = { WeixinHandler };
