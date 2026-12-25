/**
 * Morning Briefing — YOY Proactive AI
 *
 * Replaces the old 521-line broken data-gatherer approach.
 * Now simply builds an LLM-crafted prompt and fires it through the
 * executionFn (which calls YAR.run()) when the timer triggers.
 * The LLM does all the searching, browsing, and summarising.
 *
 * Design:
 *   1. User enables Morning Briefing in Proactive AI tab
 *   2. A timer watches for the configured time
 *   3. When time fires → builds prompt → executionFn() → intelligent briefing
 *   4. Result is delivered to chatroom via broadcastToDesktop
 */

const fs = require("fs");
const path = require("path");
const logger = require("../logger.js");

// ── Module refs ───────────────────────────────────────────────────────────
let _config = null;
let _executionFn = null; // The YAR.run() wrapper passed from relay.js
let _lastBriefingTime = 0;
let _lastSlotTime = {}; // G11: per-slot last-fire timestamps (morning/afternoon/evening)
let _briefingTimer = null;
// G12 (2026-12-23) — catch-up + hot-reload state
let _lastFiredDay = {}; // slot -> YYYY-MM-DD (local tz): at most one fire per day
// G1 (2026-12-24) — _lastFiredDay lived in memory only, so an app restart within
// the 3h catch-up window re-fired the same slot (duplicate morning briefing).
// Persist it as a small ledger so "one fire per day per slot" survives a restart.
const FIRED_LEDGER_FILE = "briefing-fired-ledger.json";

function _firedLedgerFile() {
  try {
    const paths = require("../paths");
    const dir = paths && typeof paths.getDataDir === "function" ? paths.getDataDir() : null;
    if (!dir) return null;
    return path.join(dir, FIRED_LEDGER_FILE);
  } catch (e) {
    logger.debug("[MorningBriefing] ledger path skipped:", e.message);
    return null;
  }
}

function _loadFiredLedger() {
  try {
    const file = _firedLedgerFile();
    if (!file || !fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") return {};
    const out = {};
    for (const k of Object.keys(parsed)) {
      if (typeof parsed[k] === "string" && parsed[k]) out[k] = parsed[k];
    }
    return out;
  } catch (e) {
    logger.debug("[MorningBriefing] ledger load skipped:", e.message);
    return {};
  }
}

function _saveFiredLedger() {
  try {
    const file = _firedLedgerFile();
    if (!file) return false;
    fs.writeFileSync(file, JSON.stringify(_lastFiredDay, null, 2), "utf8");
    return true;
  } catch (e) {
    logger.debug("[MorningBriefing] ledger save skipped:", e.message);
    return false;
  }
}
let _configMtimeMs = 0; // last seen mtime of system/config.json (hot reload)
const BRIEFING_CATCHUP_MS = 3 * 60 * 60 * 1000; // 3h catch-up window
// [Boss 2026-12-24] The briefing lists open emails as plain text only. Each item
// now also gets a REAL tappable reply card (top N by importance).
const MAX_OPEN_ITEM_CARDS = 5;
// Footers / legal disclaimers are NOT email content — never show them as an ask.
const _EMAIL_NOISE_RE =
  /(consider the environment|before printing this email|unsubscribe|if you are not the intended recipient|intended recipient|confidential(ity)? notice|no longer wish to receive|view (this email )?in your browser)/i;

function _looksLikeNoise(text) {
  return _EMAIL_NOISE_RE.test(String(text || ""));
}

/** Find the thread subject for a threadKey so the briefing shows the BACKGROUND, not the ask alone. */
function _subjectForThread(threads, key) {
  try {
    const k = String(key || "");
    if (!k || !Array.isArray(threads)) return "";
    const hit = threads.find((t) => t && String(t.key || t.threadKey || "") === k);
    return hit && hit.subject ? String(hit.subject) : "";
  } catch (e) {
    logger.debug("[MorningBriefing] subject lookup skipped: " + ((e && e.message) || e));
    return "";
  }
}

/**
 * Wire refs. Called from RoutineAgent.init() or relay.js.
 * @param {object} opts
 * @param {object} opts.config - YOY config (user preferences, timezone, etc.)
 * @param {function} opts.executionFn - async (task) => {} — calls YAR.run()
 */
function initMorningBriefing({ config, executionFn }) {
  _config = config || null;
  _executionFn = executionFn || null;
  _lastFiredDay = _loadFiredLedger();
  _scheduleNextBriefing();
  logger.debug("[MorningBriefing] Initialized (YAR-powered)");
}

/**
 * Update config live (no restart needed).
 */
function updateBriefingConfig(config) {
  _config = config;
  if (_briefingTimer) {
    clearInterval(_briefingTimer);
    _briefingTimer = null;
  }
  _scheduleNextBriefing();
}

/**
 * Build the rich prompt that the LLM will process at briefing time.
 * The LLM uses its full tool suite (web search, browse) to gather real data.
 */
/**
 * G11 (2026-12-22) — briefing slots (morning / afternoon / evening).
 *
 * Morning keeps the legacy proactive.morningBriefing config key so existing
 * users work unchanged; afternoon/evening are opt-in under their own keys:
 *   proactive.afternoonBriefing = { enabled, hour, minute }
 *   proactive.eveningBriefing   = { enabled, hour, minute }
 */
const BRIEFING_SLOTS = [
  { key: "morning", cfgKey: "morningBriefing", label: "Morning Briefing", defaultHour: 7, defaultMinute: 0 },
  { key: "afternoon", cfgKey: "afternoonBriefing", label: "Afternoon Briefing", defaultHour: 13, defaultMinute: 0 },
  { key: "evening", cfgKey: "eveningBriefing", label: "Evening Briefing", defaultHour: 18, defaultMinute: 30 },
];

/**
 * The 3 briefing slots the user can enable independently.
 */
function getBriefingSlots() {
  const p = _config?.proactive || {};
  return BRIEFING_SLOTS.map((s) => {
    const raw = p[s.cfgKey] || {};
    const h = parseInt(raw.hour, 10);
    const m = parseInt(raw.minute, 10);
    return {
      key: s.key,
      label: s.label,
      enabled: !!raw.enabled,
      hour: Number.isFinite(h) ? h : s.defaultHour,
      minute: Number.isFinite(m) ? m : s.defaultMinute,
    };
  });
}

/**
 * Shared settings for a slot: user name, city, interests, clock.
 */
function _slotSettings(slotKey) {
  const p = _config?.proactive || {};
  const cfgKey =
    slotKey === "afternoon" ? "afternoonBriefing" : slotKey === "evening" ? "eveningBriefing" : "morningBriefing";
  const own = p[cfgKey] || {};
  const base = p.morningBriefing || {};
  const tz = _config?.identity?.timezone || "Australia/Sydney";
  return {
    slot: slotKey,
    cfgKey: cfgKey,
    userName: _config?.personality?.userName || "the user",
    city: own.city || base.city || "Sydney",
    interests: own.topics || base.topics || "technology, AI, business",
    now: new Date().toLocaleString("en-AU", { timeZone: tz }),
    timeZone: tz,
  };
}

/**
 * [Boss directive 2026-12-23] A briefing must not merely REPORT an unanswered email.
 * For each one it has to offer a way forward: a suggested reply stance AND an
 * explicit choice. Appended to every slot prompt (morning / afternoon / evening).
 * Exported for tests as REPLY_OFFER_INSTRUCTION(userName).
 */
function _replyOfferInstruction(userName) {
  const u = userName || "the user";
  return [
    "",
    "Reply-offer rule (mandatory): for EVERY email you list as waiting on " + u + ", do not just report it.",
    "On the lines directly under it add exactly:",
    "  → Suggested reply: <one sentence — the stance you recommend>",
    "  → Reply?  [A] I draft it for you   [B] Give me advice first   [C] I'll reply myself",
    "Keep each suggestion concrete (what to say yes/no to, what to ask for). Never invent facts the thread does not contain.",
    "If nothing is waiting on " + u + ", say so in one line and add no [A]/[B]/[C] choices.",
  ].join("\n");
}
const REPLY_OFFER_INSTRUCTION = _replyOfferInstruction;

/**
 * [Boss directive 2026-12-24] A briefing must be context-aware, not a cold report.
 * Every slot prompt now carries the USER SITUATION snapshot from the single owner
 * (src/runtime/sdk/user-situation-registry.js) — identity, language, known access,
 * plus the email / calendar / drive / knowledge / schedule situation — so the
 * briefing continues the story instead of starting from zero.
 * Fail-open: returns null when the registry is unavailable (prompt unchanged).
 */
function _buildSituationBlock() {
  try {
    const reg = require("../sdk/user-situation-registry.js");
    const parts = [];
    const add = (label, val) => {
      if (!val) return;
      const text = typeof val === "string" ? val.trim() : JSON.stringify(val);
      if (text) parts.push("### " + label + "\n" + text);
    };
    const call = (fn, label, arg) => {
      try {
        if (typeof reg[fn] !== "function") return;
        add(label, arg === undefined ? reg[fn]() : reg[fn](arg));
      } catch (e) {
        logger.debug("[MorningBriefing] situation " + fn + " skipped:", e.message);
      }
    };
    call("getIdentity", "Identity");
    call("getLanguage", "Language", _config && _config.personality);
    call("getKnownAccess", "Known access");
    call("getEmailSituation", "Email");
    call("getCalendarSituation", "Calendar");
    call("getDriveSituation", "Drive");
    call("getKnowledgeSituation", "Knowledge");
    call("getScheduleSituation", "Schedule");
    if (!parts.length) return null;
    return [
      "USER SITUATION (live snapshot at briefing time — use it to continue the story; never contradict it):",
      parts.join("\n"),
    ].join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] situation block skipped:", e.message);
    return null;
  }
}

/**
 * Evening slot only — hard-read TOMORROW's events from the calendar cache
 * (sync, no network). Before this the evening prompt asked for a “tomorrow preview”
 * while the hard-read block only carried TODAY's events, so tomorrow was a guess.
 */
function _buildTomorrowHardRead() {
  try {
    const ci = global.calendarIntelligence;
    if (!ci || typeof ci.peekCachedEvents !== "function") return null;
    const evs = ci.peekCachedEvents(20) || [];
    if (!evs.length) return null;
    const tz = (_config && _config.identity && _config.identity.timezone) || "Australia/Sydney";
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const tomorrowKey = _localDateKey(midnight.getTime() + 24 * 60 * 60 * 1000, tz);
    const tomorrow = evs.filter(function (ev) {
      if (!ev || !ev.start) return false;
      const ms = Date.parse(ev.start);
      return Number.isFinite(ms) && _localDateKey(ms, tz) === tomorrowKey;
    });
    if (!tomorrow.length) return null;
    const lines = ["0c. **📅 Tomorrow** — (hard data from the calendar cache; do not guess)"];
    for (const ev of tomorrow) {
      const st = new Date(ev.start);
      const time = isNaN(st)
        ? ""
        : st.toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit", timeZone: tz });
      let line = "- " + (time ? time + " " : "") + (ev.title || "(untitled)");
      if (ev.location) line += " @ " + ev.location;
      lines.push(line);
    }
    return lines.join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] tomorrow hard-read failed:", e.message);
    return null;
  }
}

function _buildMorningPrompt(calendarBlock, emailBlock) {
  const userName = _config?.personality?.userName || "the user";
  const city = _config?.proactive?.morningBriefing?.city || "Sydney";
  const interests = _config?.proactive?.morningBriefing?.topics || "technology, AI, business";
  const vipSenders = _config?.emailDigest?.vipSenders || _config?.proactive?.morningBriefing?.vipSenders || [];
  const watchList = _config?.proactive?.morningBriefing?.watchList || [];
  const quietHours = _config?.proactive?.morningBriefing?.quietHours || null;
  const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });

  return [
    "[MORNING BRIEFING — " + now + "]",
    "",
    "Generate a concise, useful morning briefing for " + userName + " in " + city + ".",
    "Delivery contract: write the final briefing directly into the user's main chatroom. Do not create, request, or display a link, URL, delivery destination selector, or remote-channel choice.",
    "The briefing is a filtered list, not a spoken one-minute script and not a generic 'fact important message' bucket.",
    "",
    "Include these sections:",
    emailBlock ||
      "0. **📧 Email Inbox** — Use email_summary and email_classify tools if available. Flag urgent unread emails. Summarise any that need action today.",
    calendarBlock ||
      "0b. **📅 Calendar** — Use calendar_today tool if available. List today's meetings with times. Note any prep needed for upcoming meetings.",
    "1. **Weather** — Current conditions and forecast for " +
      city +
      " today. Use the get_weather tool (no browser needed).",
    "2. **News** — Top 3 headlines relevant to: " + interests + ". Use the get_news tool (no browser needed).",
    "3. **Schedule** — If you have access to any task list, summarise pending items.",
    "4. **Suggested Focus** — Based on the above, suggest what " + userName + " should focus on today.",
    "",
    "Keep it concise and actionable. Use real data from web searches — don't guess.",
    "Format with clear headers and bullet points.",
    REPLY_OFFER_INSTRUCTION(((_slotSettings && _slotSettings("morning")) || {}).userName),
  ].join("\n");
}

/**
 * Afternoon / Evening prompt builders (G11).
 */
function _buildSlotBriefingPrompt(calendarBlock, emailBlock, slot) {
  if (slot === "afternoon") {
    const s = _slotSettings("afternoon");
    return [
      "[AFTERNOON BRIEFING — " + s.now + "]",
      "",
      "Generate a concise afternoon check-in briefing for " + s.userName + " in " + s.city + ".",
      "Delivery contract: write the final briefing directly into the user's main chatroom. Do not create, request, or display a link, URL, delivery destination selector, or remote-channel choice.",
      "",
      "Include these sections:",
      emailBlock ||
        "0. **📧 Email** — Use email_summary and email_classify tools if available. Flag anything urgent that arrived since this morning.",
      calendarBlock ||
        "0b. **📅 Calendar** — Use calendar_today tool if available. List today's remaining meetings with times.",
      "0c. **Weather** — Current conditions and what to expect for the rest of the day in " +
        s.city +
        ". Use the get_weather tool for real data.",
      "1. **Still open from this morning** — What was flagged earlier and still needs action.",
      "2. **New since morning** — Important email or messages that arrived today (ignore ads and newsletters).",
      "3. **Next meetings** — What is coming up this afternoon and what prep is needed.",
      "4. **Suggested next action** — The one thing " + s.userName + " should do next.",
      "",
      "Keep it concise and actionable. Use real data — don't guess.",
      "Format with clear headers and bullet points.",
      REPLY_OFFER_INSTRUCTION(s.userName),
    ].join("\n");
  }
  if (slot === "evening") {
    const s = _slotSettings("evening");
    return [
      "[EVENING BRIEFING — " + s.now + "]",
      "",
      "Generate a concise evening wrap-up briefing for " + s.userName + " in " + s.city + ".",
      "Delivery contract: write the final briefing directly into the user's main chatroom. Do not create, request, or display a link, URL, delivery destination selector, or remote-channel choice.",
      "",
      "Include these sections:",
      emailBlock ||
        "0. **📧 Email** — Use email_summary and email_classify tools if available. List email still awaiting a reply today.",
      calendarBlock || "0b. **📅 Calendar** — Use calendar_today tool if available. Preview tomorrow's meetings.",
      "0c. **Weather** — Current conditions and tomorrow's outlook for " +
        s.city +
        ". Use the get_weather tool for real data.",
      "1. **Today's unanswered** — Emails still awaiting a reply from " + s.userName + ".",
      "2. **Promises & follow-ups** — Anything committed to today that still needs follow-through.",
      "3. **Tomorrow preview** — Tomorrow's meetings and the prep needed tonight.",
      "4. **Suggested focus for tomorrow** — One clear priority.",
      "",
      "Keep it concise and actionable. Use real data — don't guess.",
      "Format with clear headers and bullet points.",
      REPLY_OFFER_INSTRUCTION(s.userName),
    ].join("\n");
  }
  return _buildMorningPrompt(calendarBlock, emailBlock);
}

function _buildBriefingPrompt(calendarBlock, emailBlock, slot) {
  return _buildSlotBriefingPrompt(calendarBlock, emailBlock, slot || "morning");
}
/**
 * G5 (2026-12-21) — hard-read today's calendar so the briefing's calendar
 * section is deterministic. Before this, the prompt only *hinted* the LLM to
 * call calendar_today; if that turn didn't call the tool, the briefing had no
 * calendar section at all even though a calendar was connected.
 *
 * Returns a ready-to-embed prompt block, or null when no calendar is wired /
 * connected / readable (caller falls back to the tool-hint line).
 */
async function _readTodaySummary() {
  try {
    const ci = global.calendarIntelligence;
    if (!ci || typeof ci.getTodaySummary !== "function") return null;
    if (typeof ci.isConnected === "function" && !ci.isConnected()) return null;
    const r = await ci.getTodaySummary();
    if (!r || !r.success) return null;
    return r;
  } catch (e) {
    logger.debug("[MorningBriefing] calendar summary read failed:", e.message);
    return null;
  }
}

async function _buildCalendarHardRead(prefetchedSummary) {
  try {
    const r = prefetchedSummary || (await _readTodaySummary());
    if (!r) return null;

    const allDay = Array.isArray(r.allDayEvents) ? r.allDayEvents : [];
    const upcoming = Array.isArray(r.upcomingEvents) ? r.upcomingEvents : [];
    const total = typeof r.totalEvents === "number" ? r.totalEvents : allDay.length + upcoming.length;

    const lines = [];
    if (total === 0) {
      lines.push("0b. **📅 Calendar** — (hard data read at briefing time) No events on today's calendar.");
      return lines.join("\n");
    }

    lines.push(
      "0b. **📅 Calendar** — (hard data read at briefing time — summarise THESE events; they are already fetched, do not call a calendar tool to re-fetch)",
    );
    if (allDay.length) lines.push("All day: " + allDay.join(", "));
    for (const ev of upcoming) {
      const start = ev && ev.start ? new Date(ev.start) : null;
      const time =
        start && !isNaN(start)
          ? start.toLocaleTimeString("en-AU", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "Australia/Sydney",
            })
          : "";
      let line = "- " + (time ? time + " " : "") + ((ev && ev.title) || "(untitled)");
      if (ev && ev.location) line += " @ " + ev.location;
      if (ev && ev.attendees) line += " (" + ev.attendees + " attendees)";
      lines.push(line);
    }
    return lines.join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] calendar hard-read failed:", e.message);
    return null;
  }
}

/**
 * G6 (2026-12-22) — hard-read the email memory so the briefing's email section
 * is deterministic (same pattern as _buildCalendarHardRead).
 *
 * Before this, the prompt only *hinted* the LLM to call email_summary /
 * email_classify. If that turn didn't call them, the briefing had no email
 * section — even though EmailMemory already indexes every synced thread
 * (open items, participants, topics, decisions).
 *
 * Returns a ready-to-embed prompt block, or null when no email memory is
 * wired / empty (caller falls back to the tool-hint line).
 */
/**
 * G9 (2026-12-22) — priority scoring for the briefing's "still waiting on you" list.
 *
 * Before this, open items were listed purely newest-first: a VIP who asked 3 days
 * ago ranked below a stranger who emailed an hour ago, and a person you are
 * meeting TODAY ranked no higher than anyone else — even though the config
 * already carries vipSenders / watchList.
 *
 * Pure function: scores one open item against the briefing context.
 */
function _scoreOpenItem(it, ctx) {
  if (!it) return 0;
  const c = ctx || {};
  const addr = String(it.address || "")
    .toLowerCase()
    .trim();
  let s = 0;
  if (addr && c.attendeeSet && c.attendeeSet.has(addr)) s += 40; // meeting TODAY → prep it first
  if (addr && c.vipSet && c.vipSet.has(addr)) s += 30; // VIP sender
  if (addr && c.watchSet && c.watchSet.has(addr)) s += 15; // watch list
  if (it.kind === "promise") s += 8; // the user promised them
  const age = typeof it.ageDays === "number" ? it.ageDays : 0;
  s += Math.min(14, Math.max(0, age) * 2); // waiting longer = more urgent
  return s;
}

function _priorityMarker(score) {
  if (score >= 40) return "🔥 ";
  if (score >= 20) return "⚠️ ";
  return "";
}

/**
 * Build the scoring context from config (vipSenders / watchList) and today's
 * meeting attendees (from the calendar summary already fetched for section 0b).
 */
function _buildPriorityContext(summary) {
  const norm = (a) =>
    String(a || "")
      .toLowerCase()
      .trim();
  const vip = _config?.emailDigest?.vipSenders || _config?.proactive?.morningBriefing?.vipSenders || [];
  const watch = _config?.proactive?.morningBriefing?.watchList || [];
  const attendeeSet = new Set();
  if (summary && Array.isArray(summary.upcomingEvents)) {
    for (const ev of summary.upcomingEvents) {
      if (!ev || !Array.isArray(ev.attendees)) continue;
      for (const a of ev.attendees) {
        const e = norm(a && a.email);
        if (e) attendeeSet.add(e);
      }
    }
  }
  return {
    vipSet: new Set((Array.isArray(vip) ? vip : []).map(norm).filter(Boolean)),
    watchSet: new Set((Array.isArray(watch) ? watch : []).map(norm).filter(Boolean)),
    attendeeSet,
  };
}

async function _buildEmailHardRead(summary) {
  try {
    const mem = global.__emailMemory;
    if (!mem || typeof mem.stats !== "function") return null;
    const st = mem.stats();
    if (!st || !st.threads) return null;

    const openRaw = typeof mem.openItems === "function" ? mem.openItems({ limit: 8 }) : [];
    // G9: rank by importance (today's meeting attendee > VIP > watch list > age), not just recency.
    const pctx = _buildPriorityContext(summary);
    const open = openRaw
      .map((it) => ({ it, score: _scoreOpenItem(it, pctx) }))
      .sort((a, b) => b.score - a.score)
      .map((x) => Object.assign({}, x.it, { _score: x.score }));
    const threads = typeof mem.recentThreads === "function" ? mem.recentThreads({ limit: 8 }) : [];
    if (!open.length && !threads.length) return null;

    const userName = _config?.personality?.userName || "the user";
    const lines = [];
    lines.push(
      "0. **📧 Email Inbox** — (hard data read at briefing time — summarise THESE threads; they are already fetched, do NOT call an email tool to re-fetch)",
    );

    if (open.length) {
      lines.push("Still waiting on " + userName + " (" + open.length + "):");
      for (const it of open) {
        let age = "";
        if (it && it.at) {
          const ms = Date.now() - new Date(it.at).getTime();
          if (!isNaN(ms) && ms > 0) age = " (" + Math.round(ms / 86400000) + "d)";
        }
        const body = String((it && it.text) || "");
        if (_looksLikeNoise(body)) continue;
        const subj = _subjectForThread(threads, it && it.threadKey);
        lines.push(
          "- " +
            _priorityMarker(it._score || 0) +
            "[" +
            ((it && it.kind) || "ask") +
            "] " +
            ((it && it.address) || "(unknown)") +
            " — " +
            (subj ? "\u300C" + subj + "\u300D " : "") +
            body.slice(0, 200) +
            age,
        );
      }
    }

    if (threads.length) {
      lines.push("Recent threads (" + threads.length + "):");
      for (const t of threads) {
        const bits = [];
        if (t.messages) bits.push(t.messages + " msg");
        if (t.lastSeen) bits.push("last " + String(t.lastSeen).slice(0, 10));
        if (Array.isArray(t.topics) && t.topics.length) bits.push("topics: " + t.topics.slice(0, 5).join(", "));
        lines.push("- " + (t.subject || "(no subject)") + " — " + bits.join(" · "));
        const dec = Array.isArray(t.decisions) && t.decisions.length ? t.decisions[t.decisions.length - 1] : null;
        if (dec) lines.push("    latest decision: " + String(dec.text || dec).slice(0, 160));
        const oi = Array.isArray(t.openItems) && t.openItems.length ? t.openItems[t.openItems.length - 1] : null;
        if (oi) lines.push("    open: " + String(oi.text || oi).slice(0, 160));
      }
    }

    return lines.join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] email hard-read failed:", e.message);
    return null;
  }
}

/**
 * G7 (2026-12-22) — schedule conflict detection.
 *
 * Before this the briefing only LISTED today's events; it never said whether
 * two of them collide. A double booking (or a 0-minute back-to-back with no
 * buffer) is the single most useful thing a morning briefing can tell you,
 * and the calendar data to compute it is already fetched for section 0b.
 *
 * Pure function: takes the getTodaySummary() result, returns a prompt block,
 * or null when there is nothing to flag.
 */
function _buildConflictBlock(summary) {
  if (!summary || !Array.isArray(summary.upcomingEvents)) return null;

  const evs = summary.upcomingEvents
    .filter((e) => e && e.start && e.end)
    .map((e) => ({
      title: e.title || "(no title)",
      start: new Date(e.start),
      end: new Date(e.end),
    }))
    .filter((e) => !isNaN(e.start.getTime()) && !isNaN(e.end.getTime()))
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  if (evs.length < 2) return null;

  const hhmm = (d) =>
    d.toLocaleTimeString("en-AU", {
      timeZone: "Australia/Sydney",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

  const lines = [];
  for (let i = 1; i < evs.length; i++) {
    const prev = evs[i - 1];
    const cur = evs[i];
    const gapMin = Math.round((cur.start.getTime() - prev.end.getTime()) / 60000);
    if (gapMin < 0) {
      lines.push(
        '- 🔴 DOUBLE BOOKING: "' +
          prev.title +
          '" (' +
          hhmm(prev.start) +
          "–" +
          hhmm(prev.end) +
          ') overlaps "' +
          cur.title +
          '" (' +
          hhmm(cur.start) +
          "–" +
          hhmm(cur.end) +
          ") by " +
          Math.abs(gapMin) +
          " min",
      );
    } else if (gapMin < 15) {
      lines.push(
        '- ⚠️ BACK-TO-BACK: "' +
          prev.title +
          '" ends ' +
          hhmm(prev.end) +
          ' → "' +
          cur.title +
          '" starts ' +
          hhmm(cur.start) +
          " — only " +
          gapMin +
          " min buffer",
      );
    }
  }

  if (!lines.length) return null;

  return [
    "0c. **⚡ Conflicts** — (computed at briefing time — call these out prominently in the calendar section)",
    ...lines,
  ].join("\n");
}

/**
 * G8 (2026-12-22) — Email x Calendar cross-reference.
 *
 * Before this the briefing listed today's meetings (0b/0c) and the inbox (0)
 * as two unrelated blocks. If the person you meet at 13:30 asked you
 * something yesterday that is still unanswered, nothing connected them.
 *
 * Pure function: takes the getTodaySummary() result, reads the already-built
 * email memory (open items) and returns a prompt block, or null when no
 * attendee has an open thread.
 */
function _buildCrossDomainBlock(summary) {
  try {
    if (!summary || !Array.isArray(summary.upcomingEvents)) return null;
    const mem = global.__emailMemory;
    if (!mem || typeof mem.openItems !== "function") return null;
    const open = mem.openItems({ limit: 25 }) || [];
    if (!open.length) return null;

    const byEmail = new Map();
    for (const ev of summary.upcomingEvents) {
      if (!ev || !Array.isArray(ev.attendees)) continue;
      for (const a of ev.attendees) {
        const email = String((a && a.email) || "")
          .toLowerCase()
          .trim();
        if (!email) continue;
        if (!byEmail.has(email)) byEmail.set(email, { name: (a && a.name) || email, ev });
      }
    }
    if (!byEmail.size) return null;

    const hhmm = (d) =>
      d.toLocaleTimeString("en-AU", {
        timeZone: "Australia/Sydney",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    const dayLabel = (iso) => {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleDateString("en-AU", {
        timeZone: "Australia/Sydney",
        day: "2-digit",
        month: "short",
      });
    };

    const lines = [];
    const seen = new Set();
    for (const it of open) {
      const addr = String((it && it.address) || "")
        .toLowerCase()
        .trim();
      const m = byEmail.get(addr);
      if (!m) continue;
      const text = String((it && it.text) || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140);
      const key = addr + "|" + text.slice(0, 60);
      if (seen.has(key)) continue;
      seen.add(key);

      const ev = m.ev || {};
      const start = ev.start ? new Date(ev.start) : null;
      const when = start && !isNaN(start.getTime()) ? hhmm(start) + " " : "";
      const age = typeof it.ageDays === "number" ? it.ageDays + "d" : "";
      const kind = it.kind === "promise" ? "you promised" : "they asked";
      const hint =
        it.kind === "promise"
          ? "suggested: give them a progress update before the meeting (I can draft it — tell me the direction)"
          : "suggested: answer them directly before the meeting (I can draft it — tell me the direction)";

      lines.push(
        '- 🔗 BEFORE "' +
          (ev.title || "meeting") +
          '" (' +
          when +
          ") with " +
          m.name +
          " <" +
          addr +
          "> — " +
          kind +
          " on " +
          (dayLabel(it.at) || "?") +
          ': "' +
          text +
          '"' +
          (age ? " (" + age + " unanswered)" : "") +
          " → " +
          hint,
      );
    }

    if (!lines.length) return null;

    return [
      "0d. **🔗 Email × Calendar** — (cross-referenced at briefing time — weave these into the calendar section as meeting prep)",
      ...lines,
    ].join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] cross-domain block failed:", e.message);
    return null;
  }
}

/**
 * G10 (2026-12-22) — "sent but no reply" follow-up reminders (P2 step 4).
 * Reads global.__emailFollowupEngine (Wave 3 follow-up engine): mail we sent
 * that is still unanswered. Returns null when the engine is absent or empty.
 */
function _buildFollowupBlock() {
  try {
    const fe = global.__emailFollowupEngine;
    if (!fe || typeof fe.scanFollowups !== "function") return null;
    const res = fe.scanFollowups();
    if (!res || !res.success || !Array.isArray(res.followups) || res.followups.length === 0) return null;

    const lines = res.followups.map((f) => {
      const who = Array.isArray(f.to) ? f.to.join(", ") : String((f && f.to) || "");
      const subj = String((f && f.subject) || "(no subject)")
        .replace(/\s+/g, " ")
        .trim();
      return `- **${who}** — ${subj} · sent ${f.ageDays}d ago — no reply yet`;
    });
    return [
      '0e. **⏳ Follow-up needed** — you sent these, still no reply (follow up, or say "follow-up done")',
      ...lines,
    ].join("\n");
  } catch (e) {
    logger.debug("[MorningBriefing] followup block failed:", e.message);
    return null;
  }
}

/**
 * Schedule the next briefing check.
 * Checks every 60 seconds if it's time to fire.
 */
/**
 * G12 (2026-12-23) — why the 07:00 morning briefing was silently missed.
 *
 * Three defects combined:
 *   1. The timer was ONLY created when the config was enabled at app boot.
 *      system/config.json had no watcher, so flipping enabled:true on disk
 *      never reached the running process — no timer existed at all.
 *   2. The tick compared EXACT minute equality. One missed tick (sleep /
 *      event-loop stall) lost the entire slot for the day.
 *   3. _lastSlotTime[slot] was set BEFORE the try block, so a FAILED attempt
 *      still marked the slot as fired (blocked retry for 6 hours).
 *
 * Fix: the 60s tick always runs; slot enablement + config.json are re-read on
 * every tick (mtime hot reload); a slot is DUE from its time up to
 * BRIEFING_CATCHUP_MS later and fires at most once per local calendar day;
 * the fired marker is only set on SUCCESS; schedule/skip are logged at INFO.
 */
/**
 * [Boss directive 2026-12-23] The briefing and the enquiry watch used to be two
 * disconnected systems: the briefing was plain text and could never show a card.
 * This triggers one enquiry scan — re-using enquiry-watch's own classifier and
 * watermark, so the same thread is never carded twice — and the watch pushes one
 * real 3-choice reply card per new enquiry through the Telegram sender.
 *
 * Fail-open: any error here must never block the briefing itself.
 *
 * @returns {Promise<{scanned:number, enquiries:number, delivered:number}>}
 */
async function _deliverEnquiryCardsForBriefing() {
  const out = { scanned: 0, enquiries: 0, delivered: 0 };
  try {
    const ew = require("../../email/enquiry-watch");
    if (typeof ew.scanOnce !== "function") return out;
    const r = await ew.scanOnce();
    out.scanned = (r && r.checked) || 0;
    out.enquiries = (r && r.cards) || 0;
    out.delivered = (r && r.delivered) || 0;
  } catch (e) {
    logger.debug("[MorningBriefing] enquiry card scan skipped: " + ((e && e.message) || e));
  }
  return out;
}

/** Test/export seam for _deliverEnquiryCardsForBriefing(). */
async function deliverEnquiryCards() {
  return _deliverEnquiryCardsForBriefing();
}

/**
 * [Boss 2026-12-24] The briefing listed open emails as PLAIN TEXT ("Reply? [A] / [B] / [C]")
 * — nothing tappable, so the user had to type. This delivers a REAL reply-offer card per
 * open item (top MAX_OPEN_ITEM_CARDS by importance, same ranking as the briefing text),
 * built with reply-card.buildEmailCard() and sent through the Telegram sender.
 *
 * Watermark: enquiry-watch.wasCarded/markCarded (state.seen) so one thread is carded
 * once — not once per briefing slot. Fail-open: never blocks the briefing.
 *
 * @returns {Promise<{considered:number, delivered:number, skipped:number}>}
 */
async function _deliverOpenItemCardsForBriefing() {
  const out = { considered: 0, delivered: 0, skipped: 0 };
  try {
    const mem = global.__emailMemory;
    if (!mem || typeof mem.openItems !== "function") return out;
    const rc = require("../../email/reply-card");
    const ew = require("../../email/enquiry-watch");
    if (!rc || typeof rc.buildEmailCard !== "function") return out;
    if (!ew || typeof ew.deliverCard !== "function") return out;

    const pctx = _buildPriorityContext(null);
    const raw = mem.openItems({ limit: 8 }) || [];
    const ranked = raw
      .map((it) => ({ it, score: _scoreOpenItem(it, pctx) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_OPEN_ITEM_CARDS)
      .map((x) => x.it);
    const threads = typeof mem.recentThreads === "function" ? mem.recentThreads({ limit: 20 }) || [] : [];

    for (const it of ranked) {
      if (!it) continue;
      const body = String(it.text || "").trim();
      if (!body || _looksLikeNoise(body)) continue;
      const key = "openitem:" + String(it.threadKey || it.address || "") + ":" + String(it.at || "");
      if (typeof ew.wasCarded === "function" && ew.wasCarded(key)) continue;
      out.considered += 1;
      const card = rc.buildEmailCard({
        from: it.address || "(unknown sender)",
        subject: _subjectForThread(threads, it.threadKey) || "(no subject)",
        threadKey: it.threadKey || "",
        summary:
          (it.kind === "promise" ? "You promised — still open" : "Still waiting on your reply") +
          (it.ageDays != null ? " · " + it.ageDays + "d" : ""),
        suggestion: "\u201C" + body.slice(0, 400) + "\u201D",
      });
      const ok = await ew.deliverCard(card);
      if (ok) {
        out.delivered += 1;
        if (typeof ew.markCarded === "function") ew.markCarded(key);
      } else {
        out.skipped += 1;
      }
    }
    return out;
  } catch (e) {
    logger.debug("[MorningBriefing] open-item cards skipped: " + ((e && e.message) || e));
    return out;
  }
}

/** Test/export seam for _deliverOpenItemCardsForBriefing(). */
async function deliverOpenItemCards() {
  return _deliverOpenItemCardsForBriefing();
}

function _localDateKey(ms, tz) {
  try {
    return new Date(ms).toLocaleDateString("en-CA", { timeZone: tz || "Australia/Sydney" });
  } catch (_) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/**
 * Pure: is this slot due to fire right now?
 * @param {{key:string, enabled:boolean, hour:number, minute:number}} slot
 * @param {number} nowMs
 * @param {string} tz
 * @param {string|null} lastFiredDay  YYYY-MM-DD of the last SUCCESSFUL fire
 */
function isSlotDue(slot, nowMs, tz, lastFiredDay) {
  if (!slot || !slot.enabled) return false;
  const zone = tz || "Australia/Sydney";
  if (lastFiredDay && lastFiredDay === _localDateKey(nowMs, zone)) return false;

  const local = new Date(new Date(nowMs).toLocaleString("en-US", { timeZone: zone }));
  const due = new Date(local.getFullYear(), local.getMonth(), local.getDate(), slot.hour, slot.minute, 0, 0);
  const diff = local.getTime() - due.getTime();
  return diff >= 0 && diff <= BRIEFING_CATCHUP_MS;
}

/** Re-read system/config.json when its mtime changed (config edited on disk). */
function _hotReloadConfig() {
  try {
    const { getPath } = require("../paths");
    const cfgPath = getPath("config");
    const st = fs.statSync(cfgPath);
    if (!st || st.mtimeMs === _configMtimeMs) return false;
    const next = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    _configMtimeMs = st.mtimeMs;
    if (next && typeof next === "object") {
      _config = next;
      return true;
    }
  } catch (e) {
    logger.debug("[MorningBriefing] config hot-reload skipped:", e.message);
  }
  return false;
}

/** The 60-second tick. Exported for tests as _tickBriefingSlots(). */
function _tickBriefingSlots() {
  _hotReloadConfig();
  const tz = _config?.identity?.timezone || "Australia/Sydney";
  const nowMs = Date.now();
  const slots = getBriefingSlots().filter((s) => s.enabled);
  if (!slots.length) return;
  for (const s of slots) {
    if (isSlotDue(s, nowMs, tz, _lastFiredDay[s.key] || null)) {
      Promise.resolve(triggerBriefingSlot(s.key)).catch(() => {});
    }
  }
}

function _scheduleNextBriefing() {
  if (_briefingTimer) clearInterval(_briefingTimer);
  _briefingTimer = setInterval(_tickBriefingSlots, 60000);
  const tz = _config?.identity?.timezone || "Australia/Sydney";
  const slots = getBriefingSlots().filter((s) => s.enabled);
  logger.info(
    slots.length
      ? "[MorningBriefing] Scheduled slots: " +
          slots.map((s) => s.key + " " + s.hour + ":" + String(s.minute).padStart(2, "0")).join(", ") +
          " (" +
          tz +
          ")"
      : "[MorningBriefing] No slots enabled — 60s tick active (config hot-reload will pick up changes)",
  );
}
/**
 * Fire the morning briefing through YAR.run().
 */
async function triggerMorningBriefing() {
  return triggerBriefingSlot("morning");
}

/**
 * G11 — fire one briefing slot (morning / afternoon / evening).
 */
async function triggerBriefingSlot(slotKey) {
  const slot = slotKey === "afternoon" || slotKey === "evening" ? slotKey : "morning";
  if (!_executionFn) {
    logger.debug("[MorningBriefing] No executionFn — briefing cannot run");
    return { success: false, error: "No execution function wired" };
  }

  logger.info("[MorningBriefing] Firing " + slot + " briefing...");
  const startedAt = Date.now();

  try {
    const summary = await _readTodaySummary();
    const calendarRaw = await _buildCalendarHardRead(summary);
    const conflictBlock = _buildConflictBlock(summary);
    let calendarBlock = conflictBlock
      ? calendarRaw
        ? calendarRaw + "\n" + conflictBlock
        : conflictBlock
      : calendarRaw;
    if (slot === "evening") {
      const tomorrowBlock = _buildTomorrowHardRead();
      if (tomorrowBlock) calendarBlock = calendarBlock ? calendarBlock + "\n" + tomorrowBlock : tomorrowBlock;
    }
    const emailBlock = await _buildEmailHardRead(summary);
    const crossDomainBlock = _buildCrossDomainBlock(summary);
    let emailFinal = crossDomainBlock
      ? emailBlock
        ? emailBlock + "\n" + crossDomainBlock
        : crossDomainBlock
      : emailBlock;
    const followupBlock = _buildFollowupBlock();
    if (followupBlock) emailFinal = emailFinal ? emailFinal + "\n" + followupBlock : followupBlock;
    const situationBlock = _buildSituationBlock();
    const prompt = _buildBriefingPrompt(calendarBlock, emailFinal, slot);
    const finalPrompt = situationBlock ? prompt + "\n\n" + situationBlock : prompt;
    const label =
      slot === "afternoon" ? "Afternoon Briefing" : slot === "evening" ? "Evening Briefing" : "Morning Briefing";
    const result = await _executionFn({
      id: slot + "-briefing-" + Date.now(),
      label: label,
      prompt: finalPrompt,
      task: finalPrompt,
      message: label,
    });
    // New sales enquiries arrive as a real 3-choice reply card right after the briefing text.
    await _deliverEnquiryCardsForBriefing();
    // [Boss 2026-12-24] Every open email item the briefing listed also gets a REAL card.
    await _deliverOpenItemCardsForBriefing();
    // G12: only mark fired on SUCCESS — a failed attempt must not block the retry
    _lastBriefingTime = startedAt;
    _lastSlotTime[slot] = startedAt;
    _lastFiredDay[slot] = _localDateKey(startedAt, _config?.identity?.timezone || "Australia/Sydney");
    _saveFiredLedger();
    return { success: true, result };
  } catch (e) {
    logger.info("[MorningBriefing] Failed:", e.message);
    return { success: false, error: e.message };
  }
}
/**
 * Get current status for the Proactive AI dashboard.
 */
function getMorningBriefingStatus() {
  const slots = getBriefingSlots();
  const morning = slots.find((s) => s.key === "morning") || { enabled: false, hour: 7, minute: 0 };
  return {
    enabled: !!morning.enabled,
    scheduledTime: morning.hour + ":" + String(morning.minute).padStart(2, "0"),
    lastBriefingAt: _lastBriefingTime ? new Date(_lastBriefingTime).toISOString() : null,
    slots: slots.map((s) => ({
      key: s.key,
      label: s.label,
      enabled: s.enabled,
      time: s.hour + ":" + String(s.minute).padStart(2, "0"),
      lastBriefingAt: _lastSlotTime[s.key] ? new Date(_lastSlotTime[s.key]).toISOString() : null,
    })),
  };
}

/**
 * Cleanup on shutdown.
 */
function shutdown() {
  if (_briefingTimer) clearInterval(_briefingTimer);
  _briefingTimer = null;
  logger.debug("[MorningBriefing] Shutdown");
}

module.exports = {
  initMorningBriefing,
  _getLastFiredDay: () => Object.assign({}, _lastFiredDay),
  _resetBriefingState: () => {
    _lastFiredDay = {};
    _lastSlotTime = {};
    _lastBriefingTime = 0;
    try {
      const f = _firedLedgerFile();
      if (f && fs.existsSync(f)) fs.rmSync(f, { force: true });
    } catch (e) {
      logger.debug("[MorningBriefing] ledger reset skipped:", e.message);
    }
  },
  isSlotDue,
  REPLY_OFFER_INSTRUCTION,
  deliverEnquiryCards,
  deliverOpenItemCards,
  _buildBriefingPrompt,
  _buildSituationBlock,
  _buildTomorrowHardRead,
  _tickBriefingSlots,
  _hotReloadConfig,
  BRIEFING_CATCHUP_MS,
  updateBriefingConfig,
  triggerMorningBriefing,
  triggerBriefingSlot,
  getBriefingSlots,
  getMorningBriefingStatus,
  shutdown,
};
