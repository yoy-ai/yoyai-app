"use strict";
/**
 * Calendar Memory — per-contact meeting history (the calendar counterpart of
 * email-memory.js).
 *
 * WHY [Boss directive 2026-12-23]: email has a deep memory (contact history,
 * threads, promises, open asks). The calendar had NONE — the LLM saw
 * "Next appointments: 12-23 10:00 Meeting" and knew nothing about WHO that is:
 * no meeting count, no last-met date, no topics from past meetings.
 *
 * SINGLE OWNER of calendar contact history:
 *   • rebuildFromEvents(events) — build the per-contact index from a window of
 *     past + upcoming events (replaces the previous index, so no double count)
 *   • contextForEvent(ev)       — one line about the people in ONE event (USR)
 *   • summaryFor(address)       — full block for a contact (tools / briefings)
 *   • stats(), reset()
 *
 * Persisted to <dataDir>/calendar-memory.json; capped (MAX_CONTACTS, MAX_TOPICS)
 * and pruned (CONTACT_TTL_DAYS). Never throws: every entry point is fail-open.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_CONTACTS = 400;
const MAX_TOPICS = 5;
const CONTACT_TTL_DAYS = 180;
const MAX_CONTEXT_CONTACTS = 2; // how many attendees the one-line context shows
const TOPIC_MAX_CHARS = 60;

let _mem = null; // { version, builtAt, contacts: { email: rec } }

function _dataDir() {
  try {
    const p = require("../runtime/paths");
    if (p && typeof p.getDataDir === "function") return p.getDataDir();
  } catch (e) {
    console.debug("[calendar-memory] dataDir fallback:", (e && e.message) || e); // fail-open
  }
  return os.homedir();
}

function _file() {
  return path.join(_dataDir(), "calendar-memory.json");
}

function _empty() {
  return { version: 1, builtAt: null, contacts: {} };
}

/** In-process view of the store (lazy load from disk, never throws). */
function _store() {
  if (_mem) return _mem;
  try {
    const raw = fs.readFileSync(_file(), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.contacts && typeof parsed.contacts === "object") {
      _mem = { version: parsed.version || 1, builtAt: parsed.builtAt || null, contacts: parsed.contacts };
      return _mem;
    }
  } catch (e) {
    console.debug("[calendar-memory] load skipped:", (e && e.message) || e); // fail-open
  }
  _mem = _empty();
  return _mem;
}

function _save() {
  try {
    const dir = _dataDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(_file(), JSON.stringify(_mem), "utf8");
    return true;
  } catch (e) {
    console.debug("[calendar-memory] save skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

/** Own addresses — never indexed as a "contact". */
function _selfEmails() {
  const out = new Set();
  try {
    const am = require("../email/account-manager");
    const rows = typeof am.listAccounts === "function" ? am.listAccounts(true) || [] : [];
    for (const a of rows) {
      const e = _normEmail(a && a.email);
      if (e) out.add(e);
    }
  } catch (e) {
    console.debug("[calendar-memory] self emails skipped:", (e && e.message) || e); // fail-open
  }
  return out;
}

function _normEmail(v) {
  return String(v || "")
    .trim()
    .toLowerCase();
}

function _startOf(ev) {
  const raw = ev && (ev.start || ev.startTime);
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function _attendeesOf(ev) {
  const list = (ev && (ev.attendees || ev.attendeeList)) || [];
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const email = _normEmail(typeof a === "string" ? a : a && a.email);
    if (!email) continue;
    const name = typeof a === "string" ? "" : String((a && (a.name || a.displayName)) || "").trim();
    out.push({ email, name });
  }
  return out;
}

function _mmdd(iso) {
  return iso ? String(iso).slice(5, 10) : "";
}

/**
 * REBUILD the contact index from a window of events (past + upcoming).
 * Replaces the previous index — counts never accumulate across rebuilds.
 * @param {Array} events calendar events (title/start/attendees)
 * @param {object} [opts] { now, selfEmails }
 * @returns {{contacts:number, events:number, builtAt:string}}
 */
function rebuildFromEvents(events, opts = {}) {
  const now = opts.now ? new Date(opts.now) : new Date();
  const self = opts.selfEmails ? new Set(opts.selfEmails.map(_normEmail)) : _selfEmails();
  const contacts = {};
  const seen = new Set();
  let used = 0;

  for (const ev of Array.isArray(events) ? events : []) {
    const start = _startOf(ev);
    if (!start) continue;
    const key = String((ev && ev.id) || "") + "|" + start.toISOString() + "|" + String((ev && ev.title) || "");
    if (seen.has(key)) continue; // same event twice in the window → count once
    seen.add(key);
    const ats = _attendeesOf(ev).filter((a) => !self.has(a.email));
    if (!ats.length) continue;
    used += 1;
    const iso = start.toISOString();
    const title = String((ev && (ev.title || ev.summary)) || "")
      .trim()
      .slice(0, TOPIC_MAX_CHARS);
    for (const a of ats) {
      const rec =
        contacts[a.email] ||
        (contacts[a.email] = { name: "", meetings: 0, lastMet: null, nextMeeting: null, topics: [] });
      if (a.name && !rec.name) rec.name = a.name;
      rec.meetings += 1;
      if (start.getTime() <= now.getTime()) {
        if (!rec.lastMet || iso > rec.lastMet) rec.lastMet = iso;
      } else if (!rec.nextMeeting || iso < rec.nextMeeting) {
        rec.nextMeeting = iso;
      }
      if (title) rec.topics.push({ t: title, d: iso });
    }
  }

  // Finalise: newest topics first, capped; widen names; prune by TTL; cap by recency.
  const cutoff = new Date(now.getTime() - CONTACT_TTL_DAYS * 86400000).toISOString();
  const rows = [];
  for (const [email, rec] of Object.entries(contacts)) {
    rec.topics = rec.topics
      .slice()
      .sort((x, y) => (x.d < y.d ? 1 : -1))
      .filter((x, i, arr) => arr.findIndex((y) => y.t === x.t) === i)
      .slice(0, MAX_TOPICS)
      .map((x) => x.t);
    const latest = rec.lastMet || rec.nextMeeting;
    if (!latest || latest < cutoff) continue;
    rows.push([email, rec]);
  }
  rows.sort((a, b) => {
    const x = a[1].nextMeeting || a[1].lastMet || "";
    const y = b[1].nextMeeting || b[1].lastMet || "";
    return x < y ? 1 : -1;
  });

  const finalContacts = {};
  for (const [email, rec] of rows.slice(0, MAX_CONTACTS)) finalContacts[email] = rec;

  _mem = { version: 1, builtAt: now.toISOString(), contacts: finalContacts };
  _save();
  return { contacts: Object.keys(finalContacts).length, events: used, builtAt: _mem.builtAt };
}

/**
 * One-line context for the people in ONE event — what the USR line shows.
 * e.g. "with John Smith — met 5×, last 12-12 (Quote follow-up)"
 * @returns {string} "" when nothing is known about the attendees
 */
function contextForEvent(ev) {
  try {
    const st = _store();
    const ats = _attendeesOf(ev);
    if (!ats.length) return "";
    const bits = [];
    for (const a of ats) {
      if (bits.length >= MAX_CONTEXT_CONTACTS) break;
      const rec = st.contacts[a.email];
      const name = (rec && rec.name) || a.name || a.email.split("@")[0];
      if (!rec || !rec.meetings) {
        bits.push(name + " (no prior meetings)");
        continue;
      }
      const count = rec.meetings === 1 ? "met once" : "met " + rec.meetings + "×";
      const last = rec.lastMet ? ", last " + _mmdd(rec.lastMet) : "";
      const topic = rec.topics && rec.topics.length ? " (" + rec.topics[0] + ")" : "";
      bits.push(name + " — " + count + last + topic);
    }
    return bits.length ? "with " + bits.join("; ") : "";
  } catch (e) {
    console.debug("[calendar-memory] context skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/** Full block for one contact (tools / briefings). */
function summaryFor(address) {
  try {
    const st = _store();
    const rec = st.contacts[_normEmail(address)];
    if (!rec) return "";
    const lines = [];
    lines.push((rec.name || address) + " — " + rec.meetings + " meeting" + (rec.meetings === 1 ? "" : "s"));
    if (rec.lastMet) lines.push("Last met: " + _mmdd(rec.lastMet));
    if (rec.nextMeeting) lines.push("Next: " + String(rec.nextMeeting).slice(5, 16).replace("T", " "));
    if (rec.topics && rec.topics.length) lines.push("Recent topics: " + rec.topics.join(" · "));
    return lines.join("\n");
  } catch (e) {
    console.debug("[calendar-memory] summary skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

function stats() {
  const st = _store();
  return { contacts: Object.keys(st.contacts).length, builtAt: st.builtAt };
}

/** Test / reset helper — clears the in-process view and the file. */
function reset() {
  _mem = _empty();
  try {
    fs.unlinkSync(_file());
  } catch (e) {
    console.debug("[calendar-memory] reset unlink skipped:", (e && e.message) || e); // fail-open
  }
}

module.exports = {
  rebuildFromEvents,
  contextForEvent,
  summaryFor,
  stats,
  reset,
  MAX_CONTACTS,
  MAX_TOPICS,
  CONTACT_TTL_DAYS,
};
