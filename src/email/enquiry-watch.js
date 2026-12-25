"use strict";
/**
 * Email Enquiry Watch — background watch for new SALES ENQUIRIES.
 *
 * WHY [Boss directive 2026-12-23]: a sales enquiry must reach the user the
 * moment it lands — with a prepared reply + a 3-choice card — not wait for the
 * next briefing. Muse did this by hand; this module makes it permanent.
 *
 * RULES (non-negotiable):
 *   • SILENT when there is nothing. Never post "no enquiries" to the chatroom.
 *   • ONE card per new enquiry thread. Water-mark in a state file → never repeat.
 *   • The card IS the reply-card (✍️ 回覆 / 🔁 以後自動回覆 / 🚫 唔需要回覆).
 *   • Every surfaced enquiry is written to the USAP ledger so the next session
 *     knows we already told the user.
 *   • Fail-open everywhere: this runs on a timer inside the app; it must never throw.
 *
 * CARD CONTENT [Boss directive 2026-12-23, later the same day]: the card used to
 * show only subject + sender + a topic line, so the user had to open the mailbox
 * to see what was actually asked and who else was copied. A thread record from
 * recentThreads() carries no body — the real message (from / to / cc / subject /
 * body) lives in the archive, reached through threadMessages(). The newest
 * message of the thread is now read from there and put on the card. When the
 * archive has nothing the card degrades to exactly what it showed before.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");

const STATE_FILE = "enquiry-watch-state.json";
const DEFAULT_INTERVAL_MIN = 60;
const MIN_INTERVAL_MIN = 5;
const LOOKBACK_MS = 48 * 3600 * 1000; // only threads touched in the last 48h
const MAX_CARDS_PER_TICK = 3;
const MAX_BODY_CHARS = 600; // excerpt of the enquiry shown on the card

// ── Keyword scoring ────────────────────────────────────────────────────────
// A thread is an ENQUIRY when it reads like someone asking us for work.
const POSITIVE = [
  "enquiry",
  "inquiry",
  "quote",
  "quotation",
  "estimate",
  "pricing",
  "how much",
  "cost",
  "fitout",
  "fit out",
  "fit-out",
  "refurbishment",
  "renovation",
  "proposal",
  "tender",
  "interested in",
  "looking for",
  "need a",
  "need some",
  "can you",
  "could you",
  "do you do",
  "are you able",
  "kitchen",
  "joinery",
  "shop",
  "retail",
  "restaurant",
  "cafe",
  "commercial",
  "tenancy",
  "builder",
  "site visit",
  "supply",
  "install",
];
const NOISE = [
  "github",
  "noreply",
  "no-reply",
  "notification",
  "newsletter",
  "unsubscribe",
  "marketing",
  "promotion",
  "% off",
  "sale ends",
  "aliexpress",
  "order confirmed",
  "shipped",
  "linkedin",
  "facebook",
  "password",
  "verify your",
  "security alert",
  "digest",
  // CI / workflow notifications — never a sales enquiry
  "run failed",
  "workflow run",
  "pull request",
  "checks failed",
];

// ── Module state ───────────────────────────────────────────────────────────
let _config = null;
let _sender = null; // Telegram sender with sendWithKeyboard(text, keyboard, opts)
let _timer = null;
let _running = false;

function _cfg() {
  const p = (_config && _config.proactive) || {};
  const w = p.enquiryWatch || {};
  return {
    enabled: !!w.enabled,
    intervalMinutes: Math.max(MIN_INTERVAL_MIN, parseInt(w.intervalMinutes, 10) || DEFAULT_INTERVAL_MIN),
  };
}

function isEnabled() {
  return _cfg().enabled;
}

/** Register the delivery sink (a TelegramHandler instance). */
function setSender(sender) {
  _sender = sender || null;
  return !!_sender;
}

// ── State (water-mark) ─────────────────────────────────────────────────────
function _stateFile() {
  try {
    const paths = require("../runtime/paths");
    const dir = paths && typeof paths.getDataDir === "function" ? paths.getDataDir() : null;
    if (!dir) return null;
    return path.join(dir, STATE_FILE);
  } catch (e) {
    console.debug("[enquiry-watch] state path skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

function _loadState() {
  try {
    const f = _stateFile();
    if (!f || !fs.existsSync(f)) return { seen: {}, lastCheckAt: 0 };
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!raw || typeof raw !== "object") return { seen: {}, lastCheckAt: 0 };
    return { seen: raw.seen && typeof raw.seen === "object" ? raw.seen : {}, lastCheckAt: raw.lastCheckAt || 0 };
  } catch (e) {
    console.debug("[enquiry-watch] state load skipped:", (e && e.message) || e); // fail-open
    return { seen: {}, lastCheckAt: 0 };
  }
}

function _saveState(state) {
  try {
    const f = _stateFile();
    if (!f) return;
    // Bound the map: keep the 400 most-recent keys so the file never grows forever.
    const keys = Object.keys(state.seen || {});
    if (keys.length > 400) {
      keys.sort((a, b) => (state.seen[b] || 0) - (state.seen[a] || 0));
      const keep = {};
      keys.slice(0, 400).forEach((k) => (keep[k] = state.seen[k]));
      state.seen = keep;
    }
    fs.writeFileSync(f, JSON.stringify(state, null, 2));
  } catch (e) {
    console.debug("[enquiry-watch] state save skipped:", (e && e.message) || e); // fail-open
  }
}

// ── Classification ─────────────────────────────────────────────────────────
/**
 * Score one thread. Pure — no IO — so it is easy to test.
 * @returns {{score:number, enquiry:boolean, noise:boolean}}
 */
function classifyThread(t = {}) {
  const subject = String(t.subject || "").toLowerCase();
  const topics = Array.isArray(t.topics) ? t.topics.join(" ").toLowerCase() : "";
  const parts = Array.isArray(t.participants) ? t.participants.join(" ").toLowerCase() : "";
  const hay = subject + " " + topics;
  if (NOISE.some((n) => hay.includes(n) || parts.includes(n))) return { score: 0, enquiry: false, noise: true };

  let score = 0;
  for (const k of POSITIVE) {
    if (subject.includes(k)) score += 2;
    else if (hay.includes(k)) score += 1;
  }
  // A thread the user is already in the middle of (many messages) is less
  // likely to be a brand-new enquiry — still surfaces at a high score.
  return { score, enquiry: score >= 2, noise: false };
}

// ── USAP ledger ────────────────────────────────────────────────────────────
function _recordLedger(thread, pending) {
  try {
    const actions = require("../runtime/sdk/situation-actions");
    if (!actions || typeof actions.record !== "function") return;
    actions.record({
      type: "email",
      site: "email",
      account: (pending && pending.account) || "",
      summary: `新 enquiry 已通知 — ${(pending && pending.from) || ""} / ${(pending && pending.subject) || ""}`.slice(
        0,
        160,
      ),
      outcome: "ok",
    });
    try {
      const reg = require("../runtime/sdk/user-situation-registry");
      if (reg && typeof reg.invalidate === "function") reg.invalidate();
    } catch (e) {
      console.debug("[enquiry-watch] invalidate skipped:", (e && e.message) || e); // fail-open
    }
  } catch (e) {
    console.debug("[enquiry-watch] ledger write skipped:", (e && e.message) || e); // fail-open
  }
}

// ── The message behind the thread ──────────────────────────────────────────
/**
 * The newest archived message of a thread, i.e. what the enquiry actually says
 * and who it was sent to. Pure-ish: reads the email archive through
 * EmailMemory.threadMessages(), returns null whenever anything is unavailable.
 * @returns {{from:string,to:string,cc:string,subject:string,messageId:string,body:string}|null}
 */
function _latestMessage(t = {}) {
  const key = String((t && (t.key || t.threadKey)) || "").trim(); // null-safe: never throws
  if (!key) return null;
  try {
    const mem = global.__emailMemory;
    if (!mem || typeof mem.threadMessages !== "function") return null;
    const accountId = (Array.isArray(t.accountIds) && t.accountIds[0]) || t.accountId || null;
    const msgs = mem.threadMessages(key, { limit: 1, snippetChars: MAX_BODY_CHARS, accountId }) || [];
    if (!Array.isArray(msgs) || !msgs.length) return null;
    const m = msgs[msgs.length - 1] || {};
    return {
      from: String(m.from || ""),
      to: String(m.to || ""),
      cc: String(m.cc || ""),
      subject: String(m.subject || t.subject || ""),
      messageId: String(m.messageId || m.id || ""),
      body: String(m.snippet || m.body || ""),
    };
  } catch (e) {
    console.debug("[enquiry-watch] thread read skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

// ── The scan ───────────────────────────────────────────────────────────────
/**
 * One scan pass. Returns a summary (used by tests + status).
 * @param {object} opts — { now, threads, sender } for tests
 */
async function scanOnce(opts = {}) {
  const out = { checked: 0, enquiries: 0, cards: 0, skipped: 0 };
  if (_running) return out;
  _running = true;
  try {
    const now = opts.now || Date.now();
    const mem = global.__emailMemory;
    const threads =
      opts.threads || (mem && typeof mem.recentThreads === "function" ? mem.recentThreads({ limit: 40 }) : []) || [];
    const state = _loadState();
    const sender = opts.sender || _sender;
    let sent = 0;

    for (const t of threads) {
      out.checked += 1;
      const key = t.key || t.threadKey || t.subject || "";
      if (!key) continue;
      const last = Date.parse(t.lastSeen || "") || 0;
      if (last && now - last > LOOKBACK_MS) continue; // too old
      if (state.seen[key]) continue; // already surfaced
      const c = classifyThread(t);
      if (!c.enquiry) continue;
      if (sent >= MAX_CARDS_PER_TICK) {
        out.skipped += 1;
        continue; // leave unseen → it will be picked up next tick
      }
      out.enquiries += 1;

      const from = (Array.isArray(t.participants) && t.participants[0]) || "";
      let card = _buildCard({ t, from, account: (t.accountIds && t.accountIds[0]) || "" });
      const delivered = await _deliver(card, sender);
      if (delivered) {
        sent += 1;
        out.cards += 1;
        state.seen[key] = now;
        _recordLedger(t, card.pending);
      }
    }

    state.lastCheckAt = now;
    _saveState(state);
    return out;
  } catch (e) {
    logger.debug("[EnquiryWatch] scan failed: " + ((e && e.message) || e));
    return out;
  } finally {
    _running = false;
  }
}

function _buildCard({ t, from, account }) {
  try {
    const rc = require("./reply-card");
    const m = _latestMessage(t);
    const topics = Array.isArray(t.topics) && t.topics.length ? " · " + t.topics.slice(0, 4).join(", ") : "";
    return rc.buildEmailCard({
      from: (m && m.from) || from || "(unknown sender)",
      to: (m && m.to) || "",
      cc: (m && m.cc) || "",
      subject: (m && m.subject) || t.subject || "(no subject)",
      messageId: (m && m.messageId) || "",
      threadKey: t.key || "",
      account: account || "",
      summary: "New enquiry — " + (t.messages ? t.messages + " msg" : "") + topics,
      // The enquiry's own words, so the user can act on the card without opening the mailbox.
      suggestion: m && m.body ? "\u201C" + m.body.trim().slice(0, MAX_BODY_CHARS) + "\u201D" : "",
    });
  } catch (e) {
    console.debug("[enquiry-watch] card build skipped:", (e && e.message) || e); // fail-open
    return { text: "", reply_markup: { inline_keyboard: [] }, pending: null };
  }
}

async function _deliver(card, sender, opts) {
  if (!card || !card.text) return false;
  const s = sender || _sender;
  if (!s) {
    logger.debug("[EnquiryWatch] no sender — card not delivered");
    return false;
  }
  try {
    // Native card (inline buttons) when the channel can render it; plain-text
    // numbered fallback when it cannot. Prevents the silent drop on channels
    // without sendWithKeyboard (desktop chatroom, future adapters).
    const cf = require("../communication/card-fallback.js");
    const res = await cf.deliverCard(s, card, { chatKey: (opts && opts.chatKey) || "enquiry-watch" });
    if (!res || !res.ok) {
      logger.debug("[EnquiryWatch] card not delivered: " + ((res && res.error) || "unknown"));
      return false;
    }
    if (res.fallback) logger.debug("[EnquiryWatch] card delivered as text fallback");
    return true;
  } catch (e) {
    logger.debug("[EnquiryWatch] send threw: " + ((e && e.message) || e));
    return false;
  }
}

// ── Lifecycle ──────────────────────────────────────────────────────────────
function initEnquiryWatch({ config, sender } = {}) {
  try {
    if (config) _config = config;
    if (sender) setSender(sender);
    const c = _cfg();
    if (_timer) {
      clearInterval(_timer);
      _timer = null;
    }
    if (!c.enabled) {
      logger.debug("[EnquiryWatch] disabled by config — no timer");
      return false;
    }
    const ms = c.intervalMinutes * 60 * 1000;
    _timer = setInterval(() => {
      scanOnce().catch((e) => logger.debug("[EnquiryWatch] tick failed: " + ((e && e.message) || e)));
    }, ms);
    if (typeof _timer.unref === "function") _timer.unref();
    logger.debug(`[EnquiryWatch] Initialized — every ${c.intervalMinutes} min`);
    return true;
  } catch (e) {
    logger.debug("[EnquiryWatch] init failed: " + ((e && e.message) || e)); // fail-open
    return false;
  }
}

function updateEnquiryWatchConfig(config) {
  _config = config;
  initEnquiryWatch({ config: _config });
}

function stopEnquiryWatch() {
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
  }
  logger.debug("[EnquiryWatch] stopped");
}

function getEnquiryWatchStatus() {
  const c = _cfg();
  const state = _loadState();
  return {
    enabled: c.enabled,
    intervalMinutes: c.intervalMinutes,
    timerRunning: !!_timer,
    lastCheckAt: state.lastCheckAt || 0,
    seenCount: Object.keys(state.seen || {}).length,
  };
}

/**
 * [Boss 2026-12-24] The briefing must offer a REAL tappable reply card for every
 * open email item it lists — not only for a brand-new enquiry. These helpers let
 * the briefing reuse the SAME watermark (state.seen) so a thread is carded once
 * per day, not once per briefing slot.
 */
function wasCarded(key) {
  try {
    const st = _loadState();
    return !!(key && st && st.seen && st.seen[key]);
  } catch (e) {
    console.debug("[enquiry-watch] carded check skipped: " + ((e && e.message) || e)); // fail-open
    return false;
  }
}

function markCarded(key) {
  try {
    if (!key) return false;
    const st = _loadState();
    st.seen[key] = Date.now();
    _saveState(st);
    return true;
  } catch (e) {
    console.debug("[enquiry-watch] carded mark skipped: " + ((e && e.message) || e)); // fail-open
    return false;
  }
}

module.exports = {
  POSITIVE,
  NOISE,
  LOOKBACK_MS,
  MAX_CARDS_PER_TICK,
  classifyThread,
  scanOnce,
  setSender,
  deliverCard: _deliver,
  wasCarded,
  markCarded,
  _latestMessage,
  _buildCard,
  initEnquiryWatch,
  updateEnquiryWatchConfig,
  stopEnquiryWatch,
  getEnquiryWatchStatus,
};
