"use strict";
/**
 * [PC-AUTOMATION Wave3 P1-2] Sense-event tail for the Situation Block — G7 full.
 *
 * P0-1 already gives every agent turn live tabs + identities + frontmost app.
 * The remaining blind spot (Boss 2026-11-07): WHEN something on the desktop
 * JUST happened — an app stole focus, a window changed, a tab event landed —
 * the block said nothing, so the agent could act on a stale snapshot.
 *
 * This module appends the last 5 desktop-sense events as ≤25 tokens:
 *   [SITUATION-EV] 12s ago app_focus Safari (Forum — thread)
 *   [SITUATION-EV] 31s ago ext_browser_tab_opened (chrome)
 *
 * DESIGN CONTRACTS (inherited from situation-injection.js — IRON RULES):
 *  - ZERO LLM calls, ZERO subprocess spawns. Reads the in-memory ring only.
 *  - Silent on any error; never breaks the turn.
 *  - Empty string when nothing happened (zero prompt cost).
 *  - Kill switch: env YOY_DISABLE_SITUATION_BLOCK=1 (shared with P0-1).
 *  - Pure function of a `sense` seam → fully DI-testable.
 */

const MAX_EVENTS = 5; // spec: last 5 events
const MAX_AGE_MS = 15 * 60 * 1000; // stale events lie about "just now"
const HEARTBEAT_TYPES = new Set(["sense_hello", "sense_heartbeat"]);
const TYPE_ALIAS = {
  app_focus: "app_focus",
  app_launched: "app_launch",
  app_terminated: "app_quit",
  window_title: "win_title",
  window_display: "win_display",
  display_change: "display",
};
const TYPE_CLIP = 24; // per-type token budget
const TITLE_CLIP = 26; // title token budget

function _clip(s, n) {
  const t = String(s == null ? "" : s)
    .trim()
    .replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function _ageLabel(evt) {
  const at = Date.parse(evt.at || evt.ts || "");
  if (!Number.isFinite(at)) return "";
  const secs = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (secs < 60) return secs + "s ago";
  const mins = Math.round(secs / 60);
  if (mins < 60) return mins + "m ago";
  return Math.round(mins / 60) + "h ago";
}

function _describe(evt) {
  const type = String(evt.type || "?");

  // W32 wrapped external browser events: {type:'ext_browser_tab_opened', payload:{browser,url,title}}
  if (type.startsWith("ext_")) {
    const p = evt.payload || {};
    const browser = _clip(p.browser || type.slice(4, 12), 10);
    const target = _clip(p.title || p.url || p.kind || "", TITLE_CLIP);
    return `${_clip(type, TYPE_CLIP)} ${browser}${target ? ` — ${target}` : ""}`;
  }

  const label = TYPE_ALIAS[type] || _clip(type, TYPE_CLIP);
  const name = _clip(evt.name || "", 12);
  const title = _clip(evt.title || "", TITLE_CLIP);
  // app_focus without its app name is useless — show "name — title" when both exist
  const detail = name && title ? `${name} — ${title}` : name || title;
  return detail ? `${label} ${detail}` : label;
}

/**
 * @param {object} opts.sense  desktop-sense seam (DI for tests). Defaults to
 *   lazy-required `require("../../tools/desktop-sense").sense` — a broken
 *   optional module can never crash boot.
 * @returns {string} '' | '\n\n[SITUATION-EV] …' lines
 */
function getSituationSenseEvents(opts = {}) {
  try {
    if (process.env.YOY_DISABLE_SITUATION_BLOCK) return "";
    const sense = opts.sense || require("../../tools/desktop-sense").sense;
    if (!sense || typeof sense.recentEvents !== "function") return "";

    const now = Date.now();
    const out = [];
    const events = sense.recentEvents(10) || {};
    const list = Array.isArray(events.events) ? events.events : [];
    for (let i = list.length - 1; i >= 0 && out.length < MAX_EVENTS; i--) {
      const e = list[i];
      if (!e || typeof e !== "object") continue;
      if (HEARTBEAT_TYPES.has(e.type)) continue; // heartbeat noise → skip
      const age = _ageLabel(e);
      if (!age) continue; // no parseable timestamp → skip (can't say "ago")
      if (now - Date.parse(e.at || e.ts) > MAX_AGE_MS) continue; // stale → skip
      out.push(`[SITUATION-EV] ${age} ${_describe(e)}`);
    }
    // oldest-first so the tail reads like a timeline
    return out.length ? "\n\n" + out.reverse().join("\n") : "";
  } catch (_) {
    return ""; // IRON RULE: never break the turn
  }
}

module.exports = { getSituationSenseEvents, _clip, _describe, _ageLabel };
