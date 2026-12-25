const logger = require("../runtime/logger.js");
const { isDuplicate } = require("./dedup-window.js");
const path = require("path");
const os = require("os");
const { applyTelegramMediaMethods } = require("./telegram-media-methods"); // AME C31 media+send split
const { applyTelegramPollLock } = require("./telegram-poll-lock"); // Plan B cross-instance poll lock (lifted 2026-10-28)
const { applyTelegramOffsetCheckpoint } = require("./telegram-offset-checkpoint"); // head back under r37 G5 red line (lifted 2026-11-01)
const { planBacklogSweep, backlogSkipNotice } = require("./telegram-backlog-guard"); // [2026-11-01] pure backlog classifier
const { hasToolMarkup, stripToolMarkup } = require("./sanitize-tool-markup"); // outbound markup guard
const _sendSafety = require("./telegram-send-safety"); // [P2-15] duplicate-send prevention
// [2026-10-14 review] Chromium-powered fetch for Telegram resilience.
// Electron's bundled Node-20 undici cannot reliably reach api.telegram.org by
// hostname on IPv6-flaky networks (fast ETIMEDOUT; proven Oct 13-14 outages)
// while the literal-IPv4 path works and Chromium's network stack handles
// dual-stack correctly. Prefer electron.net.fetch (Chromium network service)
// when available; fall back to global fetch in tests/plain-Node contexts.
let _netFetch = null;
try {
  const _electron = require("electron");
  if (typeof _electron?.net?.fetch === "function") _netFetch = _electron.net.fetch.bind(_electron.net);
} catch (_) {
  /* expected: tests / non-electron contexts — optional electron.net probe, global fetch fallback is intentional */
}

// Fetch with platform resilience: Chromium stack first, global fetch fallback.
// [W49 2026-10-18] DEFAULT TIMEOUT: an outbound fetch with no abort does not
// throw on a dead/stalled peer — it hangs forever (and here it hangs x4 retry
// attempts), so a Telegram send could vanish with no error and no toast. Two
// call sites (sendVideo/sendPhoto by URL) passed no signal at all. Callers that
// need a different budget (poll() = 45s, downloads = 60s, video = 120s) still
// pass their own signal and it wins; everything else gets 30s by default.
async function _tgFetch(url, opts) {
  const _opts = opts && opts.signal ? opts : { ...(opts || {}), signal: AbortSignal.timeout(30000) };
  if (_netFetch) {
    try {
      return await _netFetch(url, _opts);
    } catch (e) {
      const msg = String((e && (e.cause?.code || e.message)) || e);
      logger.debug(`[Telegram] net.fetch failed (${msg}) — falling back to global fetch`);
    }
  }
  return fetch(url, _opts);
}
let _attachRoot = null;
function _getAttachDir() {
  if (_attachRoot) return _attachRoot;
  try {
    const { getPath, getDataDir } = require("../runtime/paths");
    const dataDir = typeof getDataDir === "function" ? getDataDir() : "";
    _attachRoot = getPath("attachments", dataDir);
  } catch (_) {
    // expected: runtime/paths unavailable (early boot / tests) — best-effort fallback to ~/YOY/workspace/attachments
    _attachRoot = path.join(os.homedir(), "YOY", "workspace", "attachments");
  }
  return _attachRoot;
}
// D9-F002 (2026-10-17): classify a configured chatId as real vs placeholder/invalid.
// Real Telegram chat ids are numeric (users ~9-10 digits; groups/channels negative).
// Legacy placeholder values ("555", "0", "@name", "unset", …) must be treated as
// UNCONFIGURED so they can never silently shadow a valid value (see init) and so the
// sender gate reports an actionable owner-unconfigured error instead of a locked-out silence.
function _isConfiguredChatId(v) {
  if (v === null || v === undefined) return false;
  const s = String(v).trim();
  if (!s || s.startsWith("@")) return false;
  if (!/^-?\d+$/.test(s)) return false;
  if (Math.abs(parseInt(s, 10)) < 1000000) return false; // <7 digits — no real user/group id
  const _PLACEHOLDER_IDS = new Set(["555", "0"]);
  return !_PLACEHOLDER_IDS.has(s);
}

function _getConfigPath(relay) {
  // Prefer the caller's relay dataDir (set from app.getPath('userData')
  // = ~/YOY/<instance>/), which is the canonical per-instance location.
  // W1113 debt-zero: was TWO sequential require("../runtime/paths") probes with
  // an escape hatch each; the module is either loadable or it is not — one
  // probe, one escape hatch, identical outcomes.
  try {
    const { getPath, getDataDir } = require("../runtime/paths");
    if (relay?.dataDir) return getPath("config", relay.dataDir); // system/config.json
    // Fallback: YOY_DATA_DIR env, else home legacy path.
    return getPath("config", getDataDir());
  } catch (e) {
    // expected: caller has no relay dataDir or paths module unavailable — env/home fallback below
    logger.debug(
      `[Telegram] relay dataDir config path unavailable (${e && e.message ? e.message : e}) — using env/home location instead`,
    );
    return require("path").join(require("os").homedir(), "YOY", "config.json");
  }
}
// Default inbound text when a message carries attachments but no caption/text.
function _defaultAttachmentText(attachments) {
  const imgCount = attachments.filter((a) => a.type === "image").length;
  return imgCount > 0 ? "[Sent " + imgCount + " image(s)]" : "[Sent a file]";
}

// ============================================
// YOY Telegram Channel Handler
// Triple-Guard: init guard + message dedup + polling guard
// ============================================

class TelegramHandler {
  constructor() {
    this.botToken = null;
    this.chatId = null;
    this.relay = null;
    this.offset = null;
    this.pollInterval = null;
    this._polling = false; // sequential poll loop flag
    this.initialized = false;
    // [enquiry-watch] the hourly email watch delivers its 3-choice card through this instance
    try {
      require("../email/enquiry-watch").setSender(this);
    } catch (e) {
      console.debug("[telegram] enquiry-watch sender skipped:", (e && e.message) || e);
    }
    require("./telegram-secure-input-part").attachSecureInputSender(this);
    this.processedMessages = new Set(); // Dedup guard
    // [FIX 2026-11-01] Backlog guard: true until the first poll completes.
    // A large first batch = downtime backlog, never live conversation.
    this._bootPollPending = true;
    // [2026-12-25] epoch seconds of the last successful getUpdates (0 = never).
    // Passed to the backlog guard as `lastPollOkSec` so a delayed-but-live owner
    // message is never skipped as backlog merely because our poll was failing.
    this._lastPollOkSec = 0;
    this._typingInterval = null; // typing indicator timer
    this._typingChatId = null; // chat receiving typing indicator
    // ---- Circuit Breaker ----
    // Prevents infinite conflict loops from killing the process.
    // After _maxConflicts consecutive 409s, polling stops gracefully.
    this._conflictCount = 0;
    this._maxConflicts = 5;
    // ---- Network Error Retry Cap ----
    // Caps non-conflict errors at 20 attempts (watchdog: prevents infinite
    // retry on persistent network failures). Successful poll resets counter.
    // Exponential backoff: 3s  ->  6s  ->  12s  ->  ... capped at 60s.
    this._networkErrorCount = 0;
    this._maxNetworkErrors = 20;
    this._networkRecoveryTimer = null;
    this._pollWatchdog = null; // recurring supervisor interval (self-healing)
    // ---- Media Group Buffer ----
    // Telegram delivers multi-photo/file batches as separate messages
    // sharing the same media_group_id. We buffer them for 2s then flush
    // as a single combined message to the relay.
    this._mediaGroupBuffers = new Map(); // key: chatId:mediaGroupId  ->  { messages, timer }
    this._mediaGroupTimeout = 2000; // 2s window to collect all parts
  }

  // ---- Typing indicator ----
  // Telegram typing lasts ~5s. We refresh every 4s until _stopTyping().

  async sendTyping(chatId) {
    if (!this.botToken || !chatId) return;
    // 2026-11-13: typing went invisible for Boss. The call itself was fine — the
    // Telegram transport was timing out (measured: 127 poll timeouts on Brian, 62
    // on David in one day) and this catch swallowed EVERY failure silently, so
    // there was no evidence anywhere that the indicator was dying.
    // Two rules now: (a) never stack requests — a 4s interval over a 10s timeout
    // would otherwise queue failing calls forever; (b) say it out loud, once per
    // minute, so a dead indicator is visible in the log instead of a mystery.
    if (this._typingInFlight) return; // single-flight
    this._typingInFlight = true;
    try {
      await this._fetchRetry("https://api.telegram.org/bot" + this.botToken + "/sendChatAction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, action: "typing" }),
        signal: AbortSignal.timeout(10000),
      });
      this._typingFails = 0;
    } catch (e) {
      this._typingFails = (this._typingFails || 0) + 1;
      const _now = Date.now();
      if (!this._typingWarnAt || _now - this._typingWarnAt > 60000) {
        this._typingWarnAt = _now;
        logger.warn(
          `[Telegram] typing indicator failed (${this._typingFails} consecutive): ${e && e.message ? e.message : e}`,
        );
      }
    } finally {
      this._typingInFlight = false;
    }
  }

  _startTyping(chatId) {
    this._stopTyping();
    this._typingChatId = chatId;
    this.sendTyping(chatId); // immediate
    this._typingInterval = setInterval(() => this.sendTyping(chatId), 4000);
  }

  _stopTyping() {
    if (this._typingInterval) {
      clearInterval(this._typingInterval);
      this._typingInterval = null;
    }
    this._typingChatId = null;
  }

  // Initialize with config and chatroom relay
  // Options: { autoStart: false } to prevent auto-polling (e.g. desktop launch)
  init(config, relay, options = {}) {
    // GUARD: Prevent duplicate initialization
    if (this.initialized) {
      logger.debug("[Telegram] Already initialized, skipping duplicate init");
      return;
    }

    const telegramConfig = config.channel || config.channels?.telegram;

    if (!telegramConfig?.enabled || !telegramConfig.botToken) {
      // [2026-12-02 06:30 Charles] BOOT SELF-CHECK. This used to be one debug line, so a bot that
      // never started was indistinguishable from a bot that was intentionally off — and that is
      // exactly how two fleet instances sat with a lost `channels.telegram` block and nobody
      // noticed until messages stopped arriving. A silent "off" is only acceptable when the user
      // really turned it off; when a token EXISTS anywhere in the config and we still refuse to
      // start, the reason must be stated out loud.
      const _anyToken =
        (config.channel && config.channel.botToken) ||
        (config.channels && config.channels.telegram && config.channels.telegram.botToken) ||
        process.env.TELEGRAM_BOT_TOKEN ||
        "";
      this.initIssue = null;
      if (!_anyToken) {
        logger.debug("[Telegram] Not configured or disabled");
        return;
      }
      const _whyDisabled =
        telegramConfig && telegramConfig.botToken && telegramConfig.enabled === false
          ? "channels.telegram.enabled is false"
          : telegramConfig && telegramConfig.botToken
            ? "telegramConfig is present but disabled"
            : "a bot token exists but the config block holding it is missing/unreadable";
      this.initIssue = {
        reason: _whyDisabled,
        hint:
          "Telegram will NOT start. Fix: set channels.telegram.enabled=true and a numeric " +
          "channels.telegram.chatId (Channel Connect UI, or config.json), then restart this instance.",
      };
      logger.warn(`[Telegram] NOT STARTED — ${_whyDisabled}. ${this.initIssue.hint}`);
      return;
    }

    this.botToken = telegramConfig.botToken;
    this.chatId = telegramConfig.chatId;
    // D9-F002 (2026-10-17): dual-shape chatId resolution. `config.channel` (legacy shape)
    // shadows `config.channels.telegram` (canonical shape) in the line above. A placeholder
    // in the legacy shape ("555") used to silently override a VALID chatId in the canonical
    // shape, permanently locking the owner out under the fail-closed gate (D34-F001).
    // Resolution: if the primary shape's chatId is not a real id, adopt a valid one from the
    // other shape and warn loudly so the stale section gets cleaned up.
    if (!_isConfiguredChatId(this.chatId)) {
      const _altChatId =
        config.channels?.telegram && config.channels.telegram !== telegramConfig
          ? config.channels.telegram.chatId
          : config.channel && config.channel !== telegramConfig
            ? config.channel.chatId
            : undefined;
      if (_isConfiguredChatId(_altChatId)) {
        logger.warn(
          `[Telegram] chatId ${JSON.stringify(this.chatId)} is placeholder/invalid in this config shape; ` +
            `using valid chatId from the other shape (${_altChatId}) — remove the stale section to avoid confusion`,
        );
        this.chatId = String(_altChatId);
      }
    }
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Telegram] Initialized with bot: " + this.botToken.substring(0, 10) + "...");

    // v1.6.0: Register bot menu commands for Telegram "/" menu
    this._registerBotCommands();

    // Restore offset checkpoint BEFORE polling — prevents phantom replay of the
    // Telegram 24h backlog after downtime/restart (2026-09-11 incident).
    this._loadOffsetCheckpoint();

    // Only auto-start polling if not suppressed (desktop mode suppresses to avoid conflicts)
    if (options.autoStart !== false) {
      this.startPolling();
    } else {
      logger.debug("[Telegram] Auto-polling suppressed (desktop mode) — use Connect button to start");
    }
  }

  // Poll Telegram for new messages
  startPolling() {
    // Clear any stale one-shot recovery timer (would otherwise double-start).
    if (this._networkRecoveryTimer) {
      clearTimeout(this._networkRecoveryTimer);
      this._networkRecoveryTimer = null;
    }
    // GUARD: Don't start duplicate poll loops
    if (this._polling) {
      logger.debug("[Telegram] Polling already running, skipping");
      return;
    }
    // Plan B: cross-instance poll singleton lock (see telegram-poll-lock.js)
    if (!this._telegramPollLockGate()) return;
    logger.debug("[Telegram] Starting polling...");
    this._polling = true;
    this._startPollWatchdog();
    this._runPollLoop();
  }

  // ---- Poll supervisor (self-healing, 2026-10-13) ----
  // Invariant: while `initialized` is true, polling MUST be running.
  // A recurring watchdog enforces it, so a transient network outage can never
  // leave the bot permanently silent (root cause of the 2026-10-13 stall:
  // recovery hinged on a single fragile one-shot timer).
  _needsPollRestart() {
    return !!(this.initialized && !this._polling && !this._networkRecoveryTimer);
  }

  _startPollWatchdog() {
    if (this._pollWatchdog) return;
    this._pollWatchdog = setInterval(() => {
      if (this._needsPollRestart()) {
        logger.info("[Telegram] Watchdog: polling stalled while initialized — auto-restarting");
        this.startPolling();
      }
    }, 20000);
    if (this._pollWatchdog.unref) this._pollWatchdog.unref();
  }

  _stopPollWatchdog() {
    if (this._pollWatchdog) {
      clearInterval(this._pollWatchdog);
      this._pollWatchdog = null;
    }
  }

  // Sequential long-poll loop — awaits each response before starting the next.
  // This guarantees only ONE active getUpdates request at a time (no self-conflict).
  async _runPollLoop() {
    while (this._polling) {
      await this.poll();
      // Small yield between polls to keep the event loop responsive.
      // No long sleep needed — getUpdates itself blocks server-side for up to 25s.
      if (this._polling) await new Promise((r) => setTimeout(r, 200));
    }
  }

  // Poll once — uses 25s server-side long-poll timeout + 35s client-side abort.
  // Returns immediately on conflict (caller loop will retry after short yield).
  // STABILITY: AbortSignal prevents infinite hang on TCP stall (sleep/wake, VPN change).
  async poll() {
    try {
      const data = await this._fetchUpdates();

      if (!data.ok) {
        await this._handlePollApiFailure(data.description || "");
        return;
      }

      this._telegramLockHeartbeat(); // keep lock alive on EVERY successful poll (idle polls included — prevents peer stealing while healthy)
      const _prevPollOkSec = this._lastPollOkSec || 0;
      this._lastPollOkSec = Math.floor(Date.now() / 1000);
      await this._drainUpdates(data, _prevPollOkSec);
    } catch (e) {
      await this._handlePollError(e);
    }
  }

  // getUpdates URL: 25s server-side window + offset resume.
  _buildPollUrl() {
    let url = "https://api.telegram.org/bot" + this.botToken + "/getUpdates?timeout=25";
    if (this.offset) {
      url += "&offset=" + this.offset;
    }
    return url;
  }

  // One long-poll round-trip. 45s abort = 25s server window + 20s headroom:
  // on slow networks (2026-10-13 latency spikes) 35s aborted healthy polls
  // and burned retry budget for nothing.
  async _fetchUpdates() {
    const response = await _tgFetch(this._buildPollUrl(), { signal: AbortSignal.timeout(45000) });
    return response.json();
  }

  // data.ok === false. A conflict backs off proportionally, then trips the
  // circuit breaker after _maxConflicts; any other API error backs off a flat 3s.
  async _handlePollApiFailure(desc) {
    if (!desc.includes("Conflict")) {
      console.error("[Telegram] API error:", desc);
      await new Promise((r) => setTimeout(r, 3000));
      return;
    }

    this._conflictCount++;
    if (this._conflictCount >= this._maxConflicts) {
      this._tripConflictCircuitBreaker();
      return;
    }

    logger.debug(
      `[Telegram] Conflict detected (${this._conflictCount}/${this._maxConflicts}) — backing off ${this._conflictCount * 5}s`,
    );
    await new Promise((r) => setTimeout(r, this._conflictCount * 5000));
  }

  // Repeated cross-instance conflicts: stop polling, retry once after 10 minutes.
  // (Conflicts are often transient — old instance shutting down / reboot overlap.)
  // The timer MUST stay tracked: an anonymous one resurrected polling ~10min after
  // the user disconnected Telegram (or after a settings save / app teardown).
  _tripConflictCircuitBreaker() {
    console.error(
      `[Telegram] ⚠️ Circuit breaker triggered — ${this._conflictCount} consecutive conflicts. Stopping polling to prevent process crash.`,
    );
    console.error("[Telegram] Another instance is using this bot token. Polling paused 10min; auto-retry after.");
    this._telegramLockRelease(); // Plan B: don't gatekeep while broken
    this._polling = false;
    if (this._conflictRecoveryTimer) clearTimeout(this._conflictRecoveryTimer);
    this._conflictRecoveryTimer = setTimeout(
      () => {
        this._conflictRecoveryTimer = null;
        this._conflictCount = 0;
        this.startPolling(); // re-checks the cross-instance lock (Plan B)
      },
      10 * 60 * 1000,
    );
    if (this._conflictRecoveryTimer.unref) this._conflictRecoveryTimer.unref();
  }

  // Apply one getUpdates batch. BACKLOG GUARD (2026-11-01): skip history, keep the
  // offset — see telegram-backlog-guard.js for the two tests and why an old update
  // is never answered.
  async _drainUpdates(data, prevPollOkSec = 0) {
    if (!data.result || data.result.length === 0) return;

    this._conflictCount = 0;
    this._networkErrorCount = 0; // reset circuit breakers on successful poll
    const _plan = planBacklogSweep(data.result, {
      bootPoll: this._bootPollPending === true,
      lastPollOkSec: prevPollOkSec,
    });
    let _handled = 0;
    for (let i = 0; i < data.result.length; i++) {
      const _u = data.result[i];
      if (_plan.handle.has(_u.update_id)) {
        await this.handleUpdate(_u);
        _handled++;
      }
      this.offset = _u.update_id + 1;
    }
    this._bootPollPending = false;
    const _notice = backlogSkipNotice(_plan, _handled);
    if (_notice) console.log(_notice);
    this._saveOffsetCheckpoint(); // persist progress (throttled)
  }

  // Poll failure: exponential backoff capped at 60s, or pause for recovery once
  // _maxNetworkErrors is reached.
  async _handlePollError(e) {
    if (!this._polling) return;

    console.error("[Telegram] Poll error:", e.message);
    this._networkErrorCount++;
    if (this._networkErrorCount >= this._maxNetworkErrors) {
      this._tripNetworkCircuitBreaker();
      return;
    }

    const backoff = Math.min(3000 * 2 ** (this._networkErrorCount - 1), 60000);
    logger.debug(
      `[Telegram] Network error retry ${this._networkErrorCount}/${this._maxNetworkErrors} — waiting ${backoff / 1000}s`,
    );
    await new Promise((r) => setTimeout(r, backoff));
  }

  // Pause polling and retry once after a 60s recovery window.
  _tripNetworkCircuitBreaker() {
    console.error(`[Telegram] ⚠️ Max network errors (${this._maxNetworkErrors}) reached. Pausing polling for recovery.`);
    this._polling = false;
    this._networkErrorCount = 0;
    if (this._networkRecoveryTimer) return;
    this._networkRecoveryTimer = setTimeout(() => {
      this._networkRecoveryTimer = null;
      if (!this._polling && this.initialized) {
        logger.info("[Telegram] Network recovery window elapsed — restarting polling");
        this.startPolling();
      }
    }, 60000);
  }

  // ---- handleUpdate helpers — single owners, bodies verbatim-relocated from handleUpdate 2026-11-18 ----

  // Bot-echo filter (triple layer): is_bot flag / own bot id from token / *_bot username.
  // Prevents cross-instance card duplication when multiple YOY instances share a chat.
  _isOwnBotMessage(message) {
    const _fromId = String(message.from?.id || "");
    const _fromUser = message.from?.username || "";
    const _fromIsBot = message.from?.is_bot || false;
    // Extract our own bot ID from token for self-filtering
    const _ownBotId = this.botToken ? this.botToken.split(":")[0] : "";
    if (
      _fromIsBot ||
      (_ownBotId && _fromId === _ownBotId) ||
      (_fromUser?.endsWith("_bot") && _fromId !== this.chatId)
    ) {
      logger.debug(
        `[Telegram] Skipping bot message from: ${_fromUser || _fromId} (is_bot=${_fromIsBot}, own=${_ownBotId === _fromId})`,
      );
      return true;
    }
    return false;
  }

  // Sender-gate warn-once (D9-F002): owner UNCONFIGURED is loud + actionable naming the
  // remedy; a stranger vs configured owner drops quietly, once per chat.
  _warnUnauthorizedChat(message) {
    if (!this._gateWarnedChats) this._gateWarnedChats = new Set();
    const _gateChatKey = String(message.chat?.id ?? "unknown");
    const _ownerUnconfigured = !_isConfiguredChatId(this.chatId);
    const _gateLogKey = _ownerUnconfigured ? "__owner_unconfigured__" : _gateChatKey;
    if (this._gateWarnedChats.has(_gateLogKey)) return;
    this._gateWarnedChats.add(_gateLogKey);
    if (_ownerUnconfigured) {
      logger.error(
        `[Telegram] OWNER CHAT NOT CONFIGURED (chatId=${JSON.stringify(this.chatId)}) — ` +
          `fail-closed gate is dropping ALL inbound Telegram messages. ` +
          `Fix: set channels.telegram.chatId to your numeric chat id (or use the Channel Connect UI) in ` +
          `${_getConfigPath(this.relay)}, remove any stale legacy 'channel' section, then restart.`,
      );
    } else {
      logger.info(
        `[Telegram] SENDER-GATE: dropped message from unauthorized chat ${_gateChatKey} (user ${message.from?.username || message.from?.id || "?"})`,
      );
    }
  }

  // /tabs channel bridge (W4 2026-10-17): read-only remote tab list, handled BEFORE the
  // generic slash-command filter. Fail-closed auth; a hung action still replies in-chat.
  // Regex anchored at BOTH ends; \s+/\d+ disjoint classes — measured LINEAR (T2-BC wave-26).
  async _handleTabsBridge(message, text) {
    // eslint-disable-next-line security/detect-unsafe-regex
    if (!/^\/tabs(\s+\d+)?$/i.test(text)) return false;
    try {
      const channelBridge = require("../tools/channel-bridge");
      const liveBrowser = require("../tools/live-browser");
      const allowRaw = process.env.YOY_TELEGRAM_ALLOWLIST || this.chatId || "";
      const res = await channelBridge.handleMessage(
        { chatId: String(message.chat.id), text },
        { allowlist: allowRaw, actions: { tabs: (port) => liveBrowser.readTabs("Chrome", port) } },
      );
      await this.send(res && res.reply ? res.reply : "⚠️ No response from browser bridge.");
    } catch (e) {
      // non-fatal: degradation is user-visible (error text is replied in-chat) — cleanup path, safe to ignore for audit
      await this.send("⚠️ Browser bridge error: " + e.message);
    }
    return true;
  }

  // Media-group batching: buffer one part of a multi-photo/file batch and reset the flush timer.
  _bufferMediaGroupMessage(message, senderChatId) {
    const bufferKey = senderChatId + ":" + message.media_group_id;
    if (!this._mediaGroupBuffers.has(bufferKey)) {
      this._mediaGroupBuffers.set(bufferKey, { messages: [], timer: null });
    }
    const group = this._mediaGroupBuffers.get(bufferKey);
    group.messages.push(message);
    // Reset the flush timer on each new message in the group
    if (group.timer) clearTimeout(group.timer);
    group.timer = setTimeout(() => this._flushMediaGroup(bufferKey), this._mediaGroupTimeout);
    logger.debug(
      "[Telegram] Buffered media group message: " + bufferKey + " (" + group.messages.length + " collected)",
    );
  }

  // Attachment download fan-out: photo (largest size) / document / video / voice / sticker.
  async _collectMessageAttachments(message) {
    const attachments = [];

    // Photos — Telegram sends array of sizes, grab the largest
    if (message.photo && message.photo.length > 0) {
      const largest = message.photo[message.photo.length - 1];
      const photo = await this.downloadFile(largest.file_id);
      if (photo) attachments.push(photo);
    }

    // Documents (PDF, images sent as files, etc.)
    if (message.document) {
      const doc = await this.downloadFile(message.document.file_id);
      if (doc) {
        // Override name with Telegram's file_name (more user-friendly than the path-based name from downloadFile)
        doc.name = message.document.file_name || doc.name || "document";
        doc.filename = doc.name; // keep for backward compat
        attachments.push(doc);
      }
    }

    // Video
    if (message.video) {
      const vid = await this.downloadFile(message.video.file_id);
      if (vid) attachments.push(vid);
    }

    // Voice messages (L5 fix — previously silently dropped)
    if (message.voice) {
      const voice = await this.downloadFile(message.voice.file_id);
      if (voice) {
        voice.type = "audio";
        voice.name = "voice-message.ogg";
        voice.mimeType = voice.mimeType || "audio/ogg";
        attachments.push(voice);
      }
    }

    // Sticker (as image)
    if (message.sticker && !message.sticker.is_animated) {
      const sticker = await this.downloadFile(message.sticker.file_id);
      if (sticker) attachments.push(sticker);
    }

    return attachments;
  }

  // Failed-download notice: count expected attachment kinds and warn the user in-chat.
  async _notifyFailedDownloads(message, attachments) {
    const _expectedAttachments = [
      message.photo,
      message.document,
      message.video,
      message.voice,
      message.audio,
      message.sticker,
    ].filter(Boolean);
    const _failedDownloads = _expectedAttachments.length - attachments.length;
    if (_failedDownloads <= 0) return;
    const errorMsg =
      "⚠️ Could not download " +
      _failedDownloads +
      " file" +
      (_failedDownloads > 1 ? "s" : "") +
      ". They may be too large or temporarily unavailable.";
    logger.debug("[Telegram] " + errorMsg);
    try {
      await this.send(errorMsg);
    } catch (e) {
      // non-fatal: download-failure notice could not be delivered either
      logger.debug(`[Telegram] failed download notice undeliverable: ${e && e.message ? e.message : e}`);
    }
  }

  // Handle incoming update
  async handleUpdate(update) {
    // -- W37: inline-keyboard taps arrive as callback_query, NOT message.
    // Before this guard, `update.message` was undefined for a tap, so the update
    // was dropped on the next line and buttons were literally unclickable.
    if (update && update.callback_query) {
      try {
        // Email reply card buttons (yoye:) are a separate family from the
        // consent prompt (yoyc:). Route them before the consent handler so a
        // tap on "Reply / Always reply / Not needed" is never swallowed.
        const rc = require("../email/reply-card");
        const sc = require("../runtime/secure-input-card");
        const cbData = update.callback_query && update.callback_query.data;
        if (rc && typeof rc.isOurs === "function" && rc.isOurs(cbData)) {
          await this._handleEmailCardCallback(update.callback_query);
        } else if (sc && typeof sc.isOurs === "function" && sc.isOurs(cbData)) {
          await this._handleSecureInputCallback(update.callback_query);
        } else {
          await this._handleConsentCallback(update.callback_query);
        }
      } catch (e) {
        logger.error("[Telegram] callback error: " + e.message);
      }
      return;
    }

    const message = update.message;
    if (!message) return;

    // CRITICAL FIX: skip messages from other bots — triple-layer filter, single owner below.
    if (this._isOwnBotMessage(message)) return;

    // Accept messages with text, photos, documents, or captions
    // ── SENDER-GATE (2026-10-08): only the registered owner's chat may talk to this agent.
    // Strangers who find the bot username are silently dropped (logged once per chat).
    // D34-F001 (2026-10-14): fail-CLOSED. Previously guarded by `this.chatId && …`, so a bot
    // running without a configured owner chat (init() requires only botToken) let ANY chat
    // through — inconsistent with Discord/WhatsApp/relay, which deny on an empty allowlist.
    if (!this.chatId || String(message.chat?.id ?? "") !== String(this.chatId)) {
      this._warnUnauthorizedChat(message); // warn-once: operator error vs stranger — single owner below
      return;
    }

    const hasContent =
      message.text ||
      message.photo ||
      message.document ||
      message.caption ||
      message.video ||
      message.voice ||
      message.audio ||
      message.sticker;
    if (!hasContent) return;

    // DEDUP: Skip already-processed messages (window owner: dedup-window.js)
    const msgId = String(message.message_id);
    if (isDuplicate(this, msgId)) {
      logger.debug("[Telegram] Skipping duplicate message: " + msgId);
      return;
    }

    let text = (message.text || message.caption || "").trim();

    // [2026-12-24] ✏️ Edit prompt reply — bound to the card it came from.
    if (await this._handleEmailCardEditReply(message)) return;

    // [2026-12-24] Numbered choice — a card delivered as plain text (channel
    // without inline buttons) lists "1. … / 2. …": resolve the typed number
    // back to its button instead of falling through to a chat turn.
    if (await this._handleEmailCardNumberReply(message, text)) return;

    // [W4-WIRED 2026-10-17] Channel bridge — /tabs is handled in _handleTabsBridge (read-only,
    // no login wall) BEFORE the generic slash-command filter below (which would drop it).
    if (await this._handleTabsBridge(message, text)) return;

    // v1.6.0: Allow YOY slash commands to pass through to relay for remote control
    // Only skip bot-specific commands that aren't ours
    if (
      text.startsWith("/") &&
      !text.match(
        /^\/(start|stop|compact|reset|clear|status|help|nextkey|safe|restart|sync|voice|language|model|memory|history|keys|selftest|cancel|topics|newtopic|switch|home|deltopic|renametopic|heal|usage|regenerate|retry|tokenstats)( |$)/i,
      )
    )
      return;

    // D9-F002 (2026-10-17): the pre-D34 "auto-capture chatId + auto-trust owner" block that
    // lived here is deleted — it became dead code the moment the sender gate went fail-closed
    // (D34-F001): the gate returns before this point whenever chatId is unset, so runtime
    // first-claim bootstrap can never run, by design. The sanctioned bootstrap paths are:
    //   1) Channel Connect UI (writes config.channel/channels.telegram),
    //   2) build config / system config.json (operator-edited),
    //   3) init() dual-shape resolution above (rescues a valid value shadowed by a placeholder).
    const senderChatId = String(message.chat.id);

    // ---- Media Group Batching ---- buffer + flush-timer reset: single owner below.
    if (message.media_group_id) {
      this._bufferMediaGroupMessage(message, senderChatId);
      return; // Don't process individually — wait for flush
    }

    // Download attachments (photos, documents, etc.) — fan-out + failure notice: single owners below.
    const attachments = await this._collectMessageAttachments(message);
    await this._notifyFailedDownloads(message, attachments);

    // If no text but has attachments, set a default text
    if (!text && attachments.length > 0) {
      text = _defaultAttachmentText(attachments);
    }

    if (!text && attachments.length === 0) return;

    logger.debug(
      "[Telegram] Received from " +
        senderChatId +
        ": " +
        text +
        (attachments.length > 0 ? " + " + attachments.length + " attachment(s)" : ""),
    );

    // Show typing indicator while AI processes
    this._startTyping(senderChatId);

    // Send to chatroom relay
    if (this.relay) {
      await this.relay.receiveMessage("telegram", {
        text: text,
        chatId: senderChatId,
        messageId: msgId,
        userId: String(message.from?.id),
        // P4: stamp channel so AttachmentRegistry can scope assets per channel (design §5.5)
        attachments:
          attachments.length > 0
            ? attachments.map((a) => ({ ...a, channel: a.channel || "telegram", messageId: a.messageId || msgId }))
            : undefined,
      });
    }
  }

  /**
   * Send a one-tap Approve/Deny prompt. Returns IMMEDIATELY - never blocks the
   * poll loop, so the tap can actually be received.
   */
  async requestConsent(opts = {}) {
    const consent = require("./telegram-consent");
    // PER-SITE prompt: Always allow / Allow once / Not now for ONE website.
    // The tap persists into site-consent-store, so a retry never re-asks.
    if (opts.site) {
      return consent.sendSiteConsentPrompt(this, {
        site: opts.site,
        question: opts.question,
        chatId: this.chatId,
        ttlMs: opts.ttlMs,
      });
    }
    return consent.sendConsentPrompt(this, {
      scope: opts.scope,
      question: opts.question,
      details: opts.details,
      chatId: this.chatId,
      ttlMs: opts.ttlMs,
    });
  }

  /**
   * Handle an inbound callback_query (button tap).
   * Always answers the callback so the client stops its loading spinner.
   */
  async _handleConsentCallback(cbq) {
    const consent = require("./telegram-consent");
    const fromChatId = cbq && cbq.message && cbq.message.chat ? String(cbq.message.chat.id) : "";
    const res = consent.handleCallbackQuery(cbq, { expectedChatId: this.chatId });

    if (res.ok && res.action === "noop") {
      await this._tgApi("answerCallbackQuery", { callback_query_id: cbq.id, text: "" });
      return res;
    }

    if (res.ok && res.action === "approve") {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: "\u2705 Approved - YOY will continue.",
        show_alert: false,
      });
    } else if (res.ok && res.action === "always") {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: "\u2705 Always allowed for " + (res.site || res.scope) + ".",
        show_alert: false,
      });
    } else if (res.ok && res.action === "once") {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: "\u2611\ufe0f Allowed once for " + (res.site || res.scope) + ".",
        show_alert: false,
      });
    } else if (res.ok && res.action === "deny") {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: "\u274c Denied - YOY will stop.",
        show_alert: false,
      });
    } else {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: "\u26a0\ufe0f " + (res.error || "Not available"),
        show_alert: true,
      });
    }

    // Replace the buttons with the outcome so the same prompt cannot be re-tapped.
    const msgId = cbq && cbq.message ? cbq.message.message_id : null;
    if (msgId && fromChatId) {
      await this._tgApi("editMessageReplyMarkup", {
        chat_id: fromChatId,
        message_id: msgId,
        reply_markup: consent.buildResolvedKeyboard(
          res.action === "approve" || res.action === "always" || res.action === "once",
        ),
      });
    }

    if (res.ok && res.action === "always") {
      logger.info("[Telegram] site consent ALWAYS scope=" + res.scope + " chat=" + fromChatId);
      await this.send(
        "\u2705 *Always allowed* `" +
          (res.site || res.scope) +
          "` — I will use your browser for this site from now on.",
      );
    } else if (res.ok && res.action === "once") {
      logger.info("[Telegram] site consent ONCE scope=" + res.scope + " chat=" + fromChatId);
      await this.send("\u2611\ufe0f *Allowed once* `" + (res.site || res.scope) + "` — I will ask again next time.");
    } else if (res.ok && res.action === "approve") {
      logger.info("[Telegram] consent APPROVED scope=" + res.scope + " chat=" + fromChatId);
      await this.send("\u2705 *Permission granted* (`" + res.scope + "`). Say the word and I will proceed.");
    } else if (res.ok && res.action === "deny") {
      logger.info("[Telegram] consent DENIED scope=" + res.scope + " chat=" + fromChatId);
      await this.send("\u274c *Permission denied* (`" + res.scope + "`). I will not proceed.");
    } else {
      logger.info("[Telegram] consent callback rejected: " + (res.code || res.error));
    }
    return res;
  }

  // Stop polling and reset state
  stop() {
    this._stopPollWatchdog();
    if (this._networkRecoveryTimer) {
      clearTimeout(this._networkRecoveryTimer);
      this._networkRecoveryTimer = null;
    }
    if (this._conflictRecoveryTimer) {
      clearTimeout(this._conflictRecoveryTimer);
      this._conflictRecoveryTimer = null;
    }
    this._telegramLockRelease(); // Plan B: free the cross-instance poll lock
    this._polling = false; // signals _runPollLoop to exit on next iteration
    this.pollInterval = null; // legacy compat
    this.initialized = false;
    this._saveOffsetCheckpoint(true); // persist offset before teardown (force)
    this.processedMessages.clear();
    this.offset = null; // in-memory only; disk checkpoint persists for next boot
    this._stopTyping();
    logger.debug("[Telegram] Stopped and reset");
  }

  // Restart with new config — called when user saves channel settings
  restart(config, relay) {
    logger.debug("[Telegram] Restarting with new config...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}
// Media + send family lives in ./telegram-media-methods.js (AME Cycle 31 split)
applyTelegramMediaMethods(TelegramHandler, { _getAttachDir });
applyTelegramPollLock(TelegramHandler); // Plan B: cross-instance getUpdates singleton
applyTelegramOffsetCheckpoint(TelegramHandler); // offset + dedup-seed persistence (lifted 2026-11-01)
require("./telegram-email-card").applyTelegramEmailCard(TelegramHandler); // email reply-card round trip (draft → send)

// [AME batch-2] send/API family carved to telegram-send-parts.js (byte-verbatim zone f78fedf8538cdac0)
require("./telegram-send-parts").applyTelegramSendParts(TelegramHandler, { _tgFetch });
require("./telegram-secure-input-part").applyTelegramSecureInputPart(TelegramHandler);

module.exports = { TelegramHandler };
