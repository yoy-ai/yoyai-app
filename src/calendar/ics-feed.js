/**
 * ICS Feed Reader — no-OAuth calendar source
 *
 * Lets a user add a read-only calendar by pasting its secret ICS URL
 * (Google Calendar: Settings → calendar → "Secret address in iCal format").
 * No Google OAuth / Cloud project needed. Works with any .ics feed.
 *
 * Scope: READ-ONLY. Events are mapped to the same shape as the Google
 * Calendar path so getTodaySummary() / digest work unchanged.
 */

"use strict";

// 20s: a real Google secret-ICS feed is ~3.4 MB and measured at ~5.3s to
// download on this machine — the old 8s budget aborted mid-body (ETIMEDOUT).
const DEFAULT_TIMEOUT_MS = 20000;
const CACHE_TTL_MS = 5 * 60 * 1000;

let _cache = { url: null, events: [], expiry: 0 };

function _unfold(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]/g, "");
}

function _unescape(v) {
  return String(v || "")
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function _prop(block, name) {
  const re = new RegExp("^" + name + "(?:;[^:\\n]*)?:(.*)$", "m");
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

function _propAll(block, name) {
  const re = new RegExp("^" + name + "(?:;[^:\\n]*)?:(.*)$", "gm");
  const out = [];
  let m;
  while ((m = re.exec(block))) out.push(m[1].trim());
  return out;
}

function _parseDt(val, isDate) {
  if (!val) return null;
  const v = val.trim();
  if (isDate || /^\d{8}$/.test(v)) {
    const y = Number(v.slice(0, 4));
    const mo = Number(v.slice(4, 6));
    const d = Number(v.slice(6, 8));
    return new Date(y, mo - 1, d);
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (z) return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
  return new Date(+y, +mo - 1, +d, +h, +mi, +s);
}

function _expandRecurrence(start, end, rrule, windowEnd) {
  // Minimal support: FREQ=DAILY|WEEKLY with INTERVAL/COUNT/UNTIL.
  // Anything else falls back to the base occurrence only.
  // CONTRACT: always returns [{ start: Date, end: Date }] — never bare Dates.
  // (Returning [start] here used to crash parseIcs: inst.start was undefined
  //  for every YEARLY/MONTHLY RRULE -> "Cannot read properties of undefined
  //  (reading 'toISOString')".)
  const durationMs = end ? end.getTime() - start.getTime() : 0;
  const out = [{ start, end: new Date(start.getTime() + durationMs) }];
  if (!rrule) return out;
  const freq = (rrule.match(/FREQ=(\w+)/) || [])[1];
  if (freq !== "DAILY" && freq !== "WEEKLY") return out;
  const interval = Number((rrule.match(/INTERVAL=(\d+)/) || [])[1] || 1);
  const count = Number((rrule.match(/COUNT=(\d+)/) || [])[1] || 0);
  const untilRaw = (rrule.match(/UNTIL=([^;]+)/) || [])[1];
  const until = untilRaw ? _parseDt(untilRaw, /^\d{8}$/.test(untilRaw)) : null;
  const stepDays = (freq === "WEEKLY" ? 7 : 1) * interval;
  let cur = new Date(start.getTime());
  let n = 1;
  const hardLimit = 60;
  while (n < hardLimit) {
    cur = new Date(cur.getTime() + stepDays * 86400000);
    if (cur > windowEnd) break;
    if (until && cur > until) break;
    if (count && n >= count) break;
    out.push({ start: cur, end: new Date(cur.getTime() + durationMs) });
    n += 1;
  }
  return out;
}

/**
 * Parse an ICS document into event objects matching the Google Calendar shape.
 * @param {string} text
 * @param {Date} [windowEnd] — recurrence expansion horizon (default: +30 days)
 * @returns {Array<object>}
 */
function parseIcs(text, windowEnd) {
  const body = _unfold(text);
  const blocks = body.split("BEGIN:VEVENT").slice(1);
  const horizon = windowEnd || new Date(Date.now() + 30 * 86400000);
  const events = [];

  for (const raw of blocks) {
    const block = raw.split("END:VEVENT")[0];
    const status = (_prop(block, "STATUS") || "").toUpperCase();
    if (status === "CANCELLED") continue;

    const dtStartRaw = _prop(block, "DTSTART");
    if (!dtStartRaw) continue;
    const isAllDay = /^DTSTART;VALUE=DATE[:;]/m.test(block) || /^\d{8}$/.test(dtStartRaw);
    const start = _parseDt(dtStartRaw, isAllDay);
    if (!start) continue;
    const dtEndRaw = _prop(block, "DTEND");
    let end = dtEndRaw ? _parseDt(dtEndRaw, isAllDay) : null;
    if (!end) end = new Date(start.getTime() + (isAllDay ? 86400000 : 3600000));

    const base = {
      title: _unescape(_prop(block, "SUMMARY")) || "(No title)",
      description: _unescape(_prop(block, "DESCRIPTION")) || "",
      location: _unescape(_prop(block, "LOCATION")) || "",
      isAllDay,
      attendees: _propAll(block, "ATTENDEE").map((a) => ({
        email: a.replace(/^mailto:/i, ""),
        name: a.replace(/^mailto:/i, ""),
        status: null,
      })),
      organizer: (_propAll(block, "ORGANIZER")[0] || "").replace(/^mailto:/i, "") || null,
      hangoutLink: null,
      recurrence: _prop(block, "RRULE") || null,
    };

    const uid = _prop(block, "UID") || `${base.title}:${start.toISOString()}`;
    const rrule = _prop(block, "RRULE");
    const instances = rrule ? _expandRecurrence(start, end, rrule, horizon) : [{ start, end }];

    instances.forEach((inst, i) => {
      events.push({
        id: `${uid}#${i}`,
        ...base,
        start: inst.start.toISOString(),
        end: inst.end.toISOString(),
      });
    });
  }

  events.sort((a, b) => new Date(a.start) - new Date(b.start));
  return events;
}

/**
 * Fetch + parse an ICS feed URL (with timeout and 5-min cache).
 * @param {string} url
 * @param {{timeoutMs?: number, force?: boolean}} [opts]
 */
async function fetchIcsFeed(url, opts = {}) {
  if (!url) return { success: false, error: "No ICS URL configured", events: [] };
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;

  if (!opts.force && _cache.url === url && _cache.expiry > 0 && Date.now() < _cache.expiry) {
    return { success: true, events: _cache.events, cached: true };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: "follow" });
    if (!res.ok) return { success: false, error: `ICS feed HTTP ${res.status}`, events: [] };
    const text = await res.text();
    const events = parseIcs(text);
    _cache = { url, events, expiry: Date.now() + CACHE_TTL_MS };
    return { success: true, events, cached: false };
  } catch (e) {
    const msg = e && e.name === "AbortError" ? `ICS feed timeout after ${timeoutMs}ms` : e.message;
    return { success: false, error: msg, events: [] };
  } finally {
    clearTimeout(timer);
  }
}

function _resetCache() {
  _cache = { url: null, events: [], expiry: 0 };
}

module.exports = { parseIcs, fetchIcsFeed, _resetCache, _unfold };
