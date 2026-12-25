/**
 * Telegram send/API family - carved byte-verbatim from telegram.js (AME batch-2 monster clearance).
 * Zone sha256(16): f78fedf8538cdac0 | original lines 651-832 | 4 methods:
 *   _fetchRetry, _sendText, _tgApi, sendWithKeyboard
 * Contract: method bodies were byte-identical to the original class body at the carve, transplanted
 * onto TelegramHandler.prototype by applyTelegramSendParts(); _fetchRetry / _tgApi / sendWithKeyboard
 * still are. [row 4.0 2026-11-19] _sendText is the deliberate exception (CC 32 -> 30): the zone sha
 * above still names the ORIGINAL carve zone, the send-path owners below are new code.
 * _tgFetch is injected by the host (it binds Electron net.fetch / global fetch at module load).
 */

const logger = require("../runtime/logger.js");
const _sendSafety = require("./telegram-send-safety"); // [P2-15] duplicate-send prevention
// [restored 2026-11-05] the carved method bodies reference these verbatim
// (OUTBOUND MARKUP GUARD) but the host's require lives in its own scope — the
// part must bring its own or every _sendText throws ReferenceError (silent
// reply loss). Caught by ESLint no-undef on main CI after #1191 unblocked it.
const { hasToolMarkup, stripToolMarkup } = require("./sanitize-tool-markup");

let _tgFetch;

// ── Telegram 429 rate-limit gate (2026-11-16, T2-AY) ────────────────────────────
// WHY: one send per second behind a "Too Many Requests: retry after 175" ban. The sender logged the
// refusal and returned normally and nothing read `retry_after`, so every caller (agent reply, beat,
// relay) hammered a ban Telegram extends on each attempt.
// The gate is the single choke point: the first 429 parks ALL sends until the advertised window
// expires, later attempts are dropped before touching the network, and the drop count is reported
// once when the window opens — a lost message stays visible instead of silently missing.
const _rateGate = {
  blockedUntil: 0,
  opensAt: 0,
  droppedDuringWindow: 0,
  windows: 0,
};

/** retry_after from `parameters` (seconds) or the description text; 0 when not a rate limit. */
function _retryAfterMs(data) {
  const seconds = data && data.parameters && data.parameters.retry_after;
  if (typeof seconds === "number" && seconds > 0) return Math.round(seconds * 1000);
  if (typeof seconds === "string" && /^\d+$/.test(seconds)) return parseInt(seconds, 10) * 1000;
  const m = /retry after (\d+)/i.exec(String((data && data.description) || ""));
  return m ? parseInt(m[1], 10) * 1000 : 0;
}

/** True while a 429 window is open. Callers must not hit the network in this state. */
function _rateLimited() {
  return Date.now() < _rateGate.blockedUntil;
}

/** Close the gate for `ms`. Never shortens an open window: only LONGER answers are authoritative,
 *  else a stale 1s retry_after could re-open a 175s ban early. */
function _enterRateLimit(ms, label) {
  const now = Date.now();
  const until = now + Math.max(1000, ms || 0);
  if (until > _rateGate.blockedUntil) _rateGate.blockedUntil = until;
  _rateGate.windows += 1;
  _rateGate.opensAt = _rateGate.blockedUntil;
  console.warn(
    `[Telegram] 429 on ${label}: parking ALL sends for ${Math.ceil((_rateGate.blockedUntil - now) / 1000)}s ` +
      "(retry_after honoured; further sends are dropped, not retried — retrying is what extended the ban)",
  );
}

/** One line when a window closes, so dropped messages are visible instead of silently missing. */
function _rateWindowClosedIfDue() {
  if (_rateGate.droppedDuringWindow > 0 && !_rateLimited()) {
    console.warn(
      `[Telegram] rate-limit window closed — ${_rateGate.droppedDuringWindow} send(s) were dropped while parked`,
    );
    _rateGate.droppedDuringWindow = 0;
  }
}

/** Test seam: reset the gate (never called from production paths). */
function _resetRateGateForTests() {
  _rateGate.blockedUntil = 0;
  _rateGate.opensAt = 0;
  _rateGate.droppedDuringWindow = 0;
  _rateGate.windows = 0;
}

// ── Send-path single owners (row 4.0, 2026-11-19: _sendText CC 32 -> 30) ───────────
// Four concerns shared one body — chunking, payload shaping, the 429 park gate (duplicated verbatim
// in _tgApi too) and the Markdown-retry ladder. Each now has one owner; bodies moved, not rewritten.

const _MAX_CHARS = 4000; // 96-char buffer under Telegram's 4096 hard reject

/** Split an over-long message on newline boundaries near the limit. Pure. */
function _chunkForTelegram(text, max = _MAX_CHARS) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= max) {
      chunks.push(remaining);
      break;
    }
    // Prefer splitting on a newline near the limit
    const nlIdx = remaining.lastIndexOf("\n", max - 1);
    const cut = nlIdx > max * 0.6 ? nlIdx + 1 : max;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trimStart();
  }
  return chunks;
}

/** sendMessage body. `plain` drops parse_mode (Markdown retry) but keeps the keyboard. */
function _messageBody(chatId, text, parseMode, replyMarkup, plain) {
  const p = { chat_id: chatId, text: text, disable_web_page_preview: true };
  if (parseMode && !plain) p.parse_mode = parseMode;
  if (replyMarkup) p.reply_markup = replyMarkup;
  return JSON.stringify(p);
}

/** Park all sends when the response is a 429. Returns true when it parked (the caller returns). */
function _parkOnRateLimit(data, label) {
  const waitMs = _retryAfterMs(data);
  if (waitMs <= 0) return false;
  _enterRateLimit(waitMs, label);
  return true;
}

/**
 * Single owner for the 429 park gate: report whether this call must be dropped, counting the drop.
 * _sendText and _tgApi both route through here — a different method must not reopen a ban.
 */
function _parkIfRateLimited() {
  _rateWindowClosedIfDue();
  if (!_rateLimited()) return false;
  _rateGate.droppedDuringWindow += 1;
  return true;
}

class TelegramSendParts {
  // Send plain text — with chunking (Telegram limit: 4096 chars) + Markdown fallback
  // ---- Transient network retry (2026-09-25) ----
  // Tailscale MagicDNS (100.100.100.100) can make DNS lookups intermittently
  // fail (getaddrinfo ENOTFOUND / EAI_AGAIN) which surfaces as `fetch failed`.
  // Outbound sends previously had NO retry  ->  reply messages were silently lost.
  // Retry transient network/DNS errors with short exponential backoff.
  async _fetchRetry(url, opts = {}, label = "fetch", attempts = 4, sendMode = false) {
    let lastErr;
    for (let i = 1; i <= attempts; i++) {
      try {
        return await _tgFetch(url, opts);
      } catch (e) {
        lastErr = e;
        const msg = String((e && (e.cause && e.cause.code ? e.cause.code : e.code || e.message)) || e);
        // [P2-15] Sends have no idempotency key: only retry failures that PROVE
        // non-delivery (DNS lookups / connection refused). A timed-out upload
        // often DELIVERED — blind-retrying duplicates the message (Boss saw
        // dup/trip documents + charts). Ambiguous errors are tagged and thrown
        // immediately so callers skip duplicate-risk fallbacks too.
        let transient;
        if (sendMode) {
          transient = _sendSafety.isSafeSendRetry(msg);
          if (!transient) throw _sendSafety.markAmbiguous(e);
        } else {
          transient =
            /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|socket hang up|network|aborted/i.test(
              msg,
            );
        }
        if (i < attempts && transient) {
          const backoff = 500 * 2 ** (i - 1); // 500ms, 1s, 2s
          logger.debug(
            "[Telegram] " +
              label +
              " transient error (" +
              msg +
              ") — retry " +
              i +
              "/" +
              attempts +
              " in " +
              backoff +
              "ms",
          );
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        throw e;
      }
    }
    throw lastErr;
  }

  /** Send chunks in order, a short delay apart; buttons must ride on the FINAL chunk. */
  async _sendChunked(text, opts) {
    const chunks = _chunkForTelegram(text);
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 300));
      await this._sendText(chunks[i], i === chunks.length - 1 ? opts : {});
    }
  }

  /** Single owner for every Telegram POST: JSON body, 30s budget, 4 attempts in send mode
   *  (sendMode matters — a timed-out upload may have DELIVERED, so only proven non-delivery retries). */
  async _postJSON(url, body, label) {
    const res = await this._fetchRetry(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(30000),
      },
      label,
      4,
      true,
    );
    return res.json();
  }

  /** !data.ok ladder: 429 park first, then the Markdown-parse fallback, then one bounded log. */
  async _handleSendRejection(data, url, buildPayload) {
    const desc = data.description || "";
    // T2-AY: a rate limit is a WAIT, never a retry. Park every send until retry_after expires.
    if (_parkOnRateLimit(data, "sendMessage")) return;
    // Retry as plain text when Markdown parse fails (unbalanced *, _, `)
    if (desc.includes("parse") || desc.includes("entities")) {
      // W37: keep the keyboard on the plain-text retry
      const retryData = await this._postJSON(url, buildPayload(true), "sendMessage-plain");
      // else: retry succeeded — no error log needed
      if (!retryData.ok) console.error("[Telegram] Send error (plain-text retry failed):", retryData.description);
      return;
    }
    console.error("[Telegram] Send error:", desc);
  }

  async _sendText(text, opts = {}) {
    text = _sendSafety.normalizeOutboundText(text); // [P1-DELIVERY 10-26] non-string input used to throw on trim  ->  reply vanished
    if (!text?.trim()) return;

    // ---- OUTBOUND MARKUP GUARD (2026-10-20) ----
    // Single choke point for EVERY Telegram text send (reply, media caption,
    // consent prompt, fallback). Provider tool-call markup was observed leaking
    // to Telegram even when the desktop bubble was clean, because captions and
    // non-reply sends bypass the response sanitiser. Strip here, unconditionally.
    // Stays ABOVE the 429 gate (T2-AY put it below and broke this invariant).
    if (hasToolMarkup(text)) text = stripToolMarkup(text);
    if (!text.trim()) return;

    // [2026-12-23] CommonMark `**bold**` → Telegram legacy `*bold*` (parse_mode "Markdown").
    // The legacy parser has no `**` syntax: bold is silently lost, or the whole message is
    // rejected and re-sent as plain text with visible asterisks. Skip when the caller opted
    // out of Markdown (parseMode null) or named another parser.
    if (opts.parseMode !== null && (!opts.parseMode || opts.parseMode === "Markdown"))
      text = _sendSafety.toTelegramMarkdown(text);

    // T2-AY: while a 429 window is open, do not touch the network at all. The owner counts the
    // drop, so the loss stays visible without producing one log line per attempt.
    if (_parkIfRateLimited()) return;

    // ---- Chunk long messages (Telegram hard-rejects > 4096 chars) ----
    if (text.length > _MAX_CHARS) {
      await this._sendChunked(text, opts);
      return;
    }

    try {
      const url = "https://api.telegram.org/bot" + this.botToken + "/sendMessage";
      // W37: reply_markup carries inline keyboards; parse_mode is dropped on the plain-text retry.
      const parseMode = opts.parseMode === null ? null : opts.parseMode || "Markdown";
      const buildPayload = (plain) => _messageBody(this.chatId, text, parseMode, opts.replyMarkup, plain);
      // 2026-10-12: buildPayload(false) omits parse mode — kills link-preview image doubling
      const data = await this._postJSON(url, buildPayload(false), "sendMessage");
      if (!data.ok) await this._handleSendRejection(data, url, buildPayload);
    } catch (e) {
      console.error("[Telegram] _sendText error:", e.message);
    }
    _rateWindowClosedIfDue();
  }

  // -- W37: ONE-TAP CONSENT (inline keyboard) ---------------------------------

  /** Thin Telegram API call. Never throws - returns {ok, result|error}. */
  async _tgApi(method, payload) {
    // T2-AY: same gate for API calls — a different method must not reopen a parked window.
    if (_parkIfRateLimited()) {
      return { ok: false, error: "rate-limited (parked until retry_after expires)", retryLater: true };
    }
    try {
      const url = "https://api.telegram.org/bot" + this.botToken + "/" + method;
      const data = await this._postJSON(url, JSON.stringify(payload || {}), "tgApi:" + method);
      if (!data.ok) {
        if (_parkOnRateLimit(data, method)) {
          return { ok: false, error: data.description || "rate limited", retryLater: true };
        }
        return { ok: false, error: data.description || "telegram api error" };
      }
      return { ok: true, result: data.result };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /**
   * Send text with an inline keyboard.
   * Shape expected by telegram-consent.sendConsentPrompt().
   */
  async sendWithKeyboard(text, keyboard, opts = {}) {
    const sent = await this._sendText(text, {
      replyMarkup: keyboard,
      parseMode: opts.plain ? null : "Markdown",
    });
    // [Boss directive 2026-12-24] the main chatroom never showed an interactive
    // card: the only history recorder needs a filePath, so button cards were
    // dropped. Mirror what was actually delivered into the main chatroom
    // history through the single channel-neutral owner (never throws).
    try {
      require("./interactive-card-mirror").mirrorCard({
        text,
        replyMarkup: keyboard,
        source: "telegram",
      });
    } catch (e) {
      logger.debug("[Telegram] interactive card mirror skipped: " + ((e && e.message) || e));
    }
    return sent;
  }
}

function applyTelegramSendParts(Target, deps) {
  _tgFetch = deps._tgFetch;
  const src = TelegramSendParts.prototype;
  for (const key of Object.getOwnPropertyNames(src)) {
    if (key === "constructor") continue;
    Object.defineProperty(Target.prototype, key, Object.getOwnPropertyDescriptor(src, key));
  }
}

module.exports = {
  applyTelegramSendParts,
  TELEGRAM_SEND_ZONE_SHA: "f78fedf8538cdac0",
  // T2-AY test seams — the 429 gate is module state, so tests must be able to reset it.
  _resetRateGateForTests,
  _rateLimited,
  _enterRateLimit,
  _retryAfterMs,
  _rateGate,
};
