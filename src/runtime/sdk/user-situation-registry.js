"use strict";
/**
 * User Situation Registry — the ONE place that answers:
 * "what do we know about this user right now?"
 *
 * WHY [Boss directive 2026-12-22]: the user-situation facts were spread across
 * THREE modules with THREE separate lifetimes:
 *   • USAP identity   — chatroom/personality-prompt.js partUserSituation() (60s TTL)
 *   • KNOWN ACCESS    — chatroom/personality-prompt.js partKnownAccess()  (60s TTL)
 *   • USER SETUP      — runtime/sdk/setup-context-block.js  (live read, no cache)
 * Two private caches + one live read meant the blocks could disagree with each
 * other and NOTHING could invalidate them after a connect/disconnect (the user
 * connects Gmail → the cached sections kept saying "not connected" for up to 60s).
 *
 * NOW: this module is the single owner.
 *   • getIdentity()      — identity/USAP text      (60s TTL, fail-open)
 *   • getKnownAccess()   — credential-vault labels (60s TTL, fail-open, NEVER secrets)
 *   • getApps()          — installed apps one-liner (10 min TTL in installed-apps.js)
 *   • getActions()       — recent completed work   (LIVE, self-expiring ledger)
 *   • recordAction()     — WRITE one thing we did for this user
 *   • invalidate()       — clears the cached halves; call on connect/disconnect
 *
 * READ + WRITE: without recordAction() the model never knew what it already
 * did for this user (re-asked passwords, re-visited configured sites). The
 * ledger lives in situation-actions.js — bounded, de-duplicated, self-expiring.
 *
 * Never throws: every source is individually try/catch'd; a broken source drops
 * one block, never the prompt. Each catch uses direct console.debug so the
 * swallowed-catch audit still credits the site as handled.
 */

const USAP_TTL_MS = 60 * 1000;
const KNOWN_ACCESS_TTL_MS = 60 * 1000;
const KNOWN_ACCESS_MAX_ITEMS = 40;
const KNOWN_ACCESS_SUMMARY_SHOWN = 6; // one-line summary cap for the USER SETUP block
const APPS_MAX_SHOWN = 40;
const EMAIL_SITUATION_MAX_ITEMS = 10;
const CALENDAR_SITUATION_MAX_ITEMS = 8;
const DRIVE_SITUATION_MAX_ITEMS = require("../../drive/drive-situation").DRIVE_SITUATION_MAX_ITEMS;
const KNOWLEDGE_SITUATION_MAX_ITEMS = 6;
const KNOWLEDGE_TOP_TYPES = 5;
const SCHEDULE_SITUATION_MAX_ITEMS = 6;

const _cache = { at: 0, identity: null, knownAccess: null };
const _emailCache = { at: 0, text: "" };
const _kbCache = { at: 0, text: "", mtimeMs: 0, size: -1 };
let _calWarmAt = 0;
let _knownAccessRows = null;

/** Drop the cached halves so the next read re-reads identity + vault + apps. */
function invalidate() {
  _cache.at = 0;
  _cache.identity = null;
  _cache.knownAccess = null;
  _knownAccessRows = null;
  _emailCache.at = 0;
  _emailCache.text = "";
  try {
    require("../../drive/drive-situation").invalidate();
  } catch (e) {
    console.debug("[usr] drive-cache drop skipped:", (e && e.message) || e); // fail-open
  }
  _kbCache.at = 0;
  _kbCache.text = "";
  _kbCache.mtimeMs = 0;
  _kbCache.size = -1;
  _calWarmAt = 0;
  try {
    const apps = require("./installed-apps");
    if (apps && typeof apps.invalidate === "function") apps.invalidate();
  } catch (e) {
    console.debug("[usr] apps-cache drop skipped:", (e && e.message) || e); // fail-open
  }
}

/**
 * Never-throwing invalidate for IPC handlers — ONE call shape so skills, MCP,
 * calendar and vault writers do not each hand-copy a try/catch.
 * [usr 2026-12-22] Before this, only 2 of ~8 mutate paths invalidated the cache.
 */
function invalidateSafe() {
  try {
    invalidate();
  } catch (e) {
    console.debug("[usr] invalidate skipped:", (e && e.message) || e); // fail-open
  }
}

function _isFresh() {
  return _cache.at > 0 && Date.now() - _cache.at < Math.min(USAP_TTL_MS, KNOWN_ACCESS_TTL_MS);
}

/** Identity / USAP text (owner, assistant, comms DNA, businesses, key people). */
function getIdentity() {
  if (_cache.identity !== null && _isFresh()) return _cache.identity;
  let text = "";
  try {
    const { IdentityCore } = require("../../memory/identity-core");
    const paths = require("../paths");
    const dataDir = typeof paths.getDataDir === "function" ? paths.getDataDir() : undefined;
    const ic = new IdentityCore(dataDir);
    if (typeof ic.load === "function" && (!ic.isLoaded || !ic.isLoaded())) ic.load();
    text = (typeof ic.formatForUSAP === "function" ? ic.formatForUSAP() : "") || "";
  } catch (e) {
    console.debug("[usr] identity skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  _cache.identity = text;
  _cache.at = Date.now();
  return text;
}

/** KNOWN ACCESS block — vault LABELS only (site — account (type)). Never the secret. */
/**
 * Usable credential-vault rows (a secret + a site) — the ONE vault read behind
 * the "what logins did the user already give us" fact (single owner, 2026-12-24).
 * Cached with the known-access block so both renderings share one lifetime.
 */
function _usableVaultRows() {
  if (_knownAccessRows !== null && _isFresh()) return _knownAccessRows;
  let rows = [];
  try {
    const vault = require("../credential-vault");
    const all = typeof vault.listCredentials === "function" ? vault.listCredentials() : [];
    rows = (all || []).filter((r) => r && r.hasSecret && r.site);
  } catch (e) {
    console.debug("[usr] known-access rows skipped:", (e && e.message) || e); // fail-open
    rows = [];
  }
  _knownAccessRows = rows;
  if (_cache.at === 0) _cache.at = Date.now();
  return rows;
}

/**
 * Compact ONE-LINE KNOWN ACCESS summary for the USER SETUP block.
 * [single owner 2026-12-24] setup-context-block.js used to read the credential
 * vault itself — two readers, two lifetimes, two formats — and the primary prompt
 * path never called getKnownAccess() at all, so the model re-asked for passwords
 * it already had. Same vault read, same 60s cache, LABELS ONLY (site / account /
 * count) — never a secret value.
 */
function renderKnownAccessSummary() {
  try {
    const usable = _usableVaultRows();
    if (!usable.length) return "";
    const shown = usable.slice(0, KNOWN_ACCESS_SUMMARY_SHOWN).map((r) => {
      const site = String(r.site).slice(0, 24);
      const acct = r.account ? String(r.account).slice(0, 20) : "";
      return acct ? site + " / " + acct : site;
    });
    return (
      "Stored logins (credential vault — do NOT ask for these again, look them up): " +
      shown.join(", ") +
      (usable.length > KNOWN_ACCESS_SUMMARY_SHOWN ? " +" + (usable.length - KNOWN_ACCESS_SUMMARY_SHOWN) : "")
    );
  } catch (e) {
    console.debug("[usr] known-access summary skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

function getKnownAccess() {
  if (_cache.knownAccess !== null && _isFresh()) return _cache.knownAccess;
  let text = "";
  try {
    const usable = _usableVaultRows();
    if (usable.length) {
      const lines = usable.slice(0, KNOWN_ACCESS_MAX_ITEMS).map((r) => {
        const acct = r.account ? " — " + r.account : "";
        const kind = r.secretType ? " (" + r.secretType + ")" : "";
        return "• " + r.site + acct + kind;
      });
      text =
        "## KNOWN ACCESS — credentials the user ALREADY gave you\n" +
        "These are stored in the credential vault. Do NOT ask the user for them again; " +
        "call the credential_lookup tool instead (site = the name listed below). If a login still fails, say what failed — do not re-ask the password.\n" +
        lines.join("\n") +
        (usable.length > KNOWN_ACCESS_MAX_ITEMS
          ? "\n(+" + (usable.length - KNOWN_ACCESS_MAX_ITEMS) + " more in the vault)"
          : "");
    }
  } catch (e) {
    console.debug("[usr] known-access skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  _cache.knownAccess = text;
  if (_cache.at === 0) _cache.at = Date.now();
  return text;
}

/**
 * Installed apps — ONE line the LLM can act on ("the user already has Excel /
 * FileZilla — do it there"). The scan itself is cached 10 min by
 * installed-apps.js; this only renders, bounded to APPS_MAX_SHOWN names.
 */
function getApps() {
  try {
    const { listInstalledApps } = require("./installed-apps");
    const names = typeof listInstalledApps === "function" ? listInstalledApps() || [] : [];
    if (!names.length) return "";
    const shown = names.slice(0, APPS_MAX_SHOWN).join(", ");
    const more = names.length > APPS_MAX_SHOWN ? " (+" + (names.length - APPS_MAX_SHOWN) + " more)" : "";
    return "Installed apps (" + names.length + "): " + shown + more;
  } catch (e) {
    console.debug("[usr] apps skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/**
 * RECENT ACTIONS block — what WE ALREADY DID for this user (write side).
 * LIVE read: after recordAction() the very next turn must see it, so no cache.
 * Self-expiring + capped inside situation-actions.js (no file mountain).
 */
function getActions() {
  try {
    const ledger = require("./situation-actions");
    return typeof ledger.render === "function" ? ledger.render() || "" : "";
  } catch (e) {
    console.debug("[usr] actions skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/**
 * EMAIL SITUATION — what is still awaiting the user's reply, straight from the
 * email memory (open asks + promises). 2026-12-22: before this the only way the
 * LLM ever saw "3 emails are waiting on you" was if it happened to call the
 * email_memory tool or a briefing ran. The registry now carries it every turn.
 * Sync + fail-open (in-memory read, no network).
 */
/**
 * Browser activity — where we have ALREADY worked in the browser.
 * Self-expiring + capped inside browser-activity.js (TTL 30d, MAX 80).
 * Never secrets: site/account/what/outcome only.
 */
function getBrowserActivity() {
  try {
    const ledger = require("./browser-activity");
    return ledger.render() || "";
  } catch (e) {
    console.debug("[usr] browser-activity skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

function getEmailSituation() {
  if (_emailCache.at > 0 && Date.now() - _emailCache.at < USAP_TTL_MS) return _emailCache.text;
  let text = "";
  try {
    const mem = global.__emailMemory;
    if (mem && typeof mem.openItems === "function") {
      const open = mem.openItems({ limit: EMAIL_SITUATION_MAX_ITEMS }) || [];
      if (open.length) {
        const lines = open.map((it) => {
          const who = String(it.address || "?").split("@")[0];
          const what = String(it.text || "").slice(0, 70);
          const age = typeof it.ageDays === "number" && it.ageDays > 0 ? " (" + it.ageDays + "d)" : "";
          return "• " + (it.kind === "promise" ? "you promised " : "") + who + ": " + what + age;
        });
        text = "Email awaiting reply (" + open.length + ") — these need the user, not a re-read:\n" + lines.join("\n");
      }
    }
  } catch (e) {
    console.debug("[usr] email-situation skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  _emailCache.at = Date.now();
  _emailCache.text = text;
  return text;
}

/**
 * CALENDAR SITUATION — the NEXT few appointments, from the in-memory calendar
 * cache (sync). 2026-12-22: peekCachedEvents() is filled only by
 * getUpcomingEvents(); if no turn ever called a calendar tool the cache stayed
 * empty forever and the prompt said nothing about today. We now fire a
 * throttled warm-up (one per minute, fire-and-forget) when the cache is cold.
 */
function getCalendarSituation() {
  try {
    const ci = global.calendarIntelligence;
    if (!ci || typeof ci.isConnected !== "function" || !ci.isConnected()) return "";
    const evs =
      typeof ci.peekCachedEvents === "function" ? ci.peekCachedEvents(CALENDAR_SITUATION_MAX_ITEMS) || [] : [];
    if (!evs.length) {
      _warmCalendarCache(ci);
      return "";
    }
    const parts = evs.map((ev) => {
      const when = ev && ev.start ? String(ev.start).slice(5, 16).replace("T", " ") : "";
      const title = String((ev && (ev.title || ev.summary)) || "(no title)").slice(0, 40);
      return (when ? when + " " : "") + title;
    });
    const line = "Next appointments: " + parts.join(" · ");
    // [2026-12-23] Calendar deep memory — WHO the very next appointment is with
    // (meeting count, last met, latest topic) from calendar-memory.js.
    try {
      const cm = require("../../calendar/calendar-memory");
      const ctx = cm && typeof cm.contextForEvent === "function" ? cm.contextForEvent(evs[0]) : "";
      if (ctx) return line + " — " + ctx;
    } catch (e) {
      console.debug("[usr] calendar-memory context skipped:", (e && e.message) || e); // fail-open
    }
    return line;
  } catch (e) {
    console.debug("[usr] calendar-situation skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/**
 * DRIVE SITUATION — the most recently modified Drive files from the incremental
 * sync cache (<dataDir>/calendar-drive-sync-state.json). Pure cache read, NO API.
 * [usr 2026-12-23] The registry knew email + calendar but never Drive, so
 * "what files did the user just touch?" was invisible to the prompt.
 */
function getDriveSituation() {
  try {
    return require("../../drive/drive-situation").getDriveSituation();
  } catch (e) {
    console.debug("[usr] drive-situation skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/**
 * KNOWLEDGE BASE — what the user ALREADY gave us (bounded + 60s cached).
 *
 * 2026-12-23: the KB index holds tens of thousands of records but the prompt
 * carried ZERO awareness of it — the model could not know the user had already
 * handed it the very file it was about to ask for again. Read-only, fail-open.
 */
function getKnowledgeSituation() {
  if (_kbCache.at > 0 && Date.now() - _kbCache.at < USAP_TTL_MS) return _kbCache.text;
  let text = "";
  try {
    const fs = require("fs");
    const nodePath = require("path");
    const paths = require("../paths");
    const dataDir = typeof paths.getDataDir === "function" ? paths.getDataDir() : undefined;
    if (dataDir) {
      const idxFile = nodePath.join(paths.getPath("knowledge", dataDir), "index.json");
      if (fs.existsSync(idxFile)) {
        // [usr 2026-12-24] index.json is 19.6 MB / 16.5k records — parsing it on
        // every 60s TTL tick blocked the event loop ~65ms each time. Re-parse
        // ONLY when the file changed (mtime+size); otherwise reuse the cached
        // summary — statSync is ~0.1ms vs 65ms JSON.parse.
        const st = fs.statSync(idxFile);
        if (_kbCache.mtimeMs === st.mtimeMs && _kbCache.size === st.size) {
          _kbCache.at = Date.now();
          return _kbCache.text;
        }
        const idx = JSON.parse(fs.readFileSync(idxFile, "utf8")) || {};
        const recs = Object.values(idx).filter((r) => r && r.filename);
        if (recs.length) {
          const byType = {};
          for (const r of recs) {
            const t = String(r.type || "other").toLowerCase();
            byType[t] = (byType[t] || 0) + 1;
          }
          const topTypes = Object.entries(byType)
            .sort((a, b) => b[1] - a[1])
            .slice(0, KNOWLEDGE_TOP_TYPES)
            .map(([t, n]) => t + " " + n)
            .join(" · ");
          const recent = recs
            .slice()
            .sort((a, b) => String(b.ingestedAt || "").localeCompare(String(a.ingestedAt || "")))
            .slice(0, KNOWLEDGE_SITUATION_MAX_ITEMS)
            .map((r) => {
              const what = r.what_about ? " — " + String(r.what_about).slice(0, 60) : "";
              return "• " + String(r.filename).slice(0, 60) + what;
            });
          text =
            "## KNOWLEDGE BASE — files the user already gave you (" +
            recs.length +
            " indexed)\n" +
            "Types: " +
            topTypes +
            "\nMost recent:\n" +
            recent.join("\n") +
            "\nSearch it (query_knowledge) BEFORE asking the user to send a file again.";
        }
        _kbCache.mtimeMs = st.mtimeMs;
        _kbCache.size = st.size;
      }
    }
  } catch (e) {
    console.debug("[usr] knowledge skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  _kbCache.at = Date.now();
  _kbCache.text = text;
  return text;
}

/**
 * SCHEDULE — what the user already asked us to do later (LIVE, never cached).
 *
 * 2026-12-23: manage_schedule created tasks the prompt never mentioned, so a
 * fresh session could not know a reminder was already armed (and re-created it).
 */
function getScheduleSituation() {
  let text = "";
  try {
    const fs = require("fs");
    const paths = require("../paths");
    const dataDir = typeof paths.getDataDir === "function" ? paths.getDataDir() : undefined;
    if (dataDir) {
      const tasksDir = paths.getPath("tasks", dataDir);
      const file = paths.getPath("scheduled", tasksDir);
      if (fs.existsSync(file)) {
        const st = JSON.parse(fs.readFileSync(file, "utf8")) || {};
        const all = Array.isArray(st.tasks) ? st.tasks : [];
        const pending = all.filter((t) => {
          if (!t) return false;
          const s = String(t.status || "").toUpperCase();
          return s !== "DONE" && s !== "CANCELLED" && s !== "CANCELED";
        });
        if (pending.length) {
          const rows = pending.slice(0, SCHEDULE_SITUATION_MAX_ITEMS).map((t) => {
            const when = t.fireAt ? new Date(t.fireAt).toISOString().slice(0, 16).replace("T", " ") + "Z" : "";
            const msg = String(t.message || t.task || "").slice(0, 70);
            return "• " + (when ? when + " — " : "") + msg;
          });
          text =
            "## SCHEDULED TASKS — already armed (do NOT recreate; cancel with manage_schedule)\n" +
            rows.join("\n") +
            (pending.length > SCHEDULE_SITUATION_MAX_ITEMS
              ? "\n(+" + (pending.length - SCHEDULE_SITUATION_MAX_ITEMS) + " more)"
              : "");
        }
      }
    }
  } catch (e) {
    console.debug("[usr] schedule skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  return text;
}

/**
 * WRITE side — record one completed action for this user.
 * Called by the situation_record tool (LLM) and by deterministic hooks
 * (credential capture, connector connect) so the ledger fills itself.
 * @returns {object|null} the stored entry (null when the write failed)
 */
function recordAction(entry) {
  try {
    const ledger = require("./situation-actions");
    const saved = typeof ledger.record === "function" ? ledger.record(entry) : null;
    if (saved) invalidateSafe();
    return saved;
  } catch (e) {
    console.debug("[usr] record action skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/** Throttled fire-and-forget cache warm-up (at most once per minute). */
function _warmCalendarCache(ci) {
  if (Date.now() - _calWarmAt < 60 * 1000) return;
  _calWarmAt = Date.now();
  try {
    const p = ci.getUpcomingEvents({ daysAhead: 7, maxResults: CALENDAR_SITUATION_MAX_ITEMS });
    if (p && typeof p.then === "function") {
      p.then(() => {}).catch(() => {});
    }
  } catch (e) {
    console.debug("[usr] calendar-warm skipped:", (e && e.message) || e); // fail-open
  }
}

/**
 * Profile block — USER LOCATION / USER'S BUSINESSES / USER TIMEZONE / USER EMAIL.
 *
 * WHY [Boss directive 2026-12-22 — "真正中央嘅地方"]: these four lines used to be
 * assembled inline in system-prompt-builder.js straight from
 * config.personality + config.userProfile. The registry therefore never knew the
 * user's location or email, and timezone/businesses were printed from a SECOND
 * source that could disagree with identity-core's owner.timezone.
 * Now the registry owns the formatting; the builder just asks for the block.
 * Purely a formatter: inputs are passed in, nothing is cached or read from disk.
 */
function getProfile(personality, userProfile) {
  try {
    const p = personality || {};
    const u = userProfile || {};
    const lines = [];
    const loc = [p.userCity || p.userSuburb, p.userState, p.userCountry].filter(Boolean).join(", ");
    if (loc) lines.push("USER LOCATION: " + loc);
    if (Array.isArray(u.businesses) && u.businesses.length) {
      lines.push("USER'S BUSINESSES: " + u.businesses.join(", "));
    }
    if (u.timezone) lines.push("USER TIMEZONE: " + u.timezone);
    if (u.email) lines.push("USER EMAIL: " + u.email);
    return lines.join("\n");
  } catch (e) {
    console.debug("[usr] profile skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/**
 * LANGUAGE block — the user's preferred language as configured in
 * Settings → Personality (config.personality: langPrimary / langSecondary /
 * langMode / writingStyle).
 *
 * WHY [i18n 2026-12-24]: the USAP snapshot carried identity, location, timezone
 * and businesses but NOT the language. The only place the language reached the
 * prompt was personality-prompt.js partLanguage() — so any path that does not
 * run that builder (scheduled tasks, tool-only turns, other channels) never
 * learned what language the user speaks. The registry is the ONE place that
 * answers "what do we know about this user right now", so the fact lives here.
 * Pure formatter: inputs are passed in; nothing is cached or read from disk.
 */
function getLanguage(personality) {
  try {
    const p = personality || {};
    const { languageName } = require("../language-names");
    const primary = p.langPrimary || p.responseLang || "";
    const secondary = p.langSecondary && p.langSecondary !== "none" ? p.langSecondary : "";
    if (!primary && !secondary) return "";
    const lines = [];
    if (primary) lines.push("USER LANGUAGE: " + languageName(primary) + " (" + primary + ")");
    if (secondary) lines.push("USER SECOND LANGUAGE: " + languageName(secondary) + " (" + secondary + ")");
    const mode = p.langMode || (p.autoLang ? "auto" : primary && primary !== "en" ? "force" : "auto");
    lines.push(
      "LANGUAGE MODE: " +
        (mode === "force" ? "always reply in the user's primary language" : "match the language of the user's message"),
    );
    if (p.writingStyle) {
      const w = { au: "Australian English", uk: "British English", us: "American English" }[p.writingStyle];
      if (w) lines.push("WRITING STYLE: " + w + " spelling and conventions");
    }
    return lines.join("\n");
  } catch (e) {
    console.debug("[usr] language skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

module.exports = {
  getIdentity,
  getProfile,
  getLanguage,
  getKnownAccess,
  renderKnownAccessSummary,
  getApps,
  getActions,
  getBrowserActivity,
  getEmailSituation,
  getCalendarSituation,
  getDriveSituation,
  getKnowledgeSituation,
  getScheduleSituation,
  recordAction,
  invalidate,
  invalidateSafe,
  USAP_TTL_MS,
  KNOWN_ACCESS_TTL_MS,
  KNOWN_ACCESS_MAX_ITEMS,
  APPS_MAX_SHOWN,
  EMAIL_SITUATION_MAX_ITEMS,
  CALENDAR_SITUATION_MAX_ITEMS,
  DRIVE_SITUATION_MAX_ITEMS,
  KNOWLEDGE_SITUATION_MAX_ITEMS,
  KNOWLEDGE_TOP_TYPES,
  SCHEDULE_SITUATION_MAX_ITEMS,
};
