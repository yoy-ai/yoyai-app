"use strict";
// [PC-AUTOMATION Wave1 P0-1] Situation Block — ≤60-token/turn ground truth of
// the automation world (live browsers/tabs, frontmost app, known identities).
// Contracts (mirrors user-prefs-injection.js): zero LLM/subprocess; fail-open
// IRON RULE with Bible §5 W1109 trails; "" when idle; kill switch
// YOY_DISABLE_SITUATION_BLOCK=1; appended AFTER buildSystemPrompt (cache-safe).

const logger = require("../logger");
const { emsg: _emsg } = require("../../tools/warn-once-owner"); // single owner: local error-message twin deleted (debt beat)

// Warn-once state: persistent outages warn once; per-turn repetition is noise.
const _warned = { seams: false, block: false };

const MAX_TABS = 5; // cap lines — situation is a hint, not a dump
const MAX_TITLE = 38; // truncate tab titles
const MAX_APPS = 3; // frontmost app trail

function _clip(s, n) {
  const t = String(s == null ? "" : s)
    .trim()
    .replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function _origin(url) {
  try {
    return new URL(url).origin;
  } catch (_) {
    return null; // expected control flow — non-URL strings are skipped by design
  }
}

// Seam resolution single owner (DI override or lazy require): throw ⇒ warn ONCE ⇒ block off.
function _resolveSeams(opts) {
  try {
    const ax = opts.ax || {};
    return {
      lanes: [
        ["chrome", ax.watcher || require("../../tools/browser-tab-watcher").watcher],
        ["safari", ax.safariWatcher || require("../../tools/browser-tab-watcher").safariWatcher],
        ["firefox", ax.firefoxWatcher || require("../../tools/browser-tab-watcher").firefoxWatcher],
      ],
      sense: ax.sense || require("../../tools/desktop-sense").sense,
      idCard: ax.identityCard || require("../../tools/identity-card"),
    };
  } catch (err) {
    if (!_warned.seams) {
      _warned.seams = true;
      logger.warn("[situation] automation seams unavailable — Situation Block OFF this session: " + _emsg(err));
    }
    return null;
  }
}

// One line per tracked browser; per-lane fail-open. Rendering is NOT guarded
// so a poisoned tab object escalates to the whole-block catch (W1109 contract 2).
function _browserTabLines(lanes) {
  const lines = [];
  for (const [name, w] of lanes) {
    let tabs = [];
    try {
      tabs = typeof w.lastTabs === "function" ? w.lastTabs() : [];
    } catch (err) {
      logger.debug("[situation] tab lane '" + name + "' skipped: " + _emsg(err));
      tabs = [];
    }
    if (!Array.isArray(tabs) || tabs.length === 0) continue;
    const shown = tabs.slice(0, MAX_TABS).map((t) => _clip(t.title || t.url || "?", MAX_TITLE));
    lines.push(`browsers ${name}(${tabs.length}tab${tabs.length > 1 ? "s" : ""}): ${shown.join(" | ")}`);
  }
  return lines;
}

// Known login identities for live origins ("who is logged in"), cap 3, best card each.
function _identityLines(lanes, idCard) {
  const lines = [];
  try {
    const origins = new Set();
    for (const [, w] of lanes) {
      const tabs = (typeof w.lastTabs === "function" ? w.lastTabs() : []) || [];
      for (const t of tabs) {
        const o = _origin(t.url || "");
        if (o) origins.add(o);
      }
    }
    const ids = [];
    for (const o of origins) {
      if (ids.length >= 3) break;
      const cards = (typeof idCard.cardsFor === "function" ? idCard.cardsFor(o) : []) || [];
      const best = cards.find((c) => c && (c.account || c.loginOk));
      if (best && best.account) ids.push(`${_clip(o.replace(/^https?:\/\//, ""), 24)}=${_clip(best.account, 20)}`);
    }
    if (ids.length) lines.push("accounts: " + ids.join(", "));
  } catch (err) {
    logger.debug("[situation] identity section skipped: " + _emsg(err));
  }
  return lines;
}

// Latest meaningful desktop-sense event (P1-2), bounded and event-driven.
function _desktopEventLines(sense) {
  const lines = [];
  try {
    const recent = typeof sense.recentEvents === "function" ? sense.recentEvents(3) : null;
    const events = recent && Array.isArray(recent.events) ? recent.events : [];
    const meaningful = events.filter((e) => e && e.type && e.type !== "sense_hello" && e.type !== "sense_heartbeat");
    if (meaningful.length) {
      const latest = meaningful[meaningful.length - 1];
      const detail = latest.payload && latest.payload.kind ? ":" + _clip(latest.payload.kind, 18) : "";
      lines.push("desktop-event: " + _clip(latest.type, 32) + detail);
    }
  } catch (err) {
    logger.debug("[situation] desktop-event section skipped: " + _emsg(err));
  }
  return lines;
}

// Frontmost app + running automation daemons (truth anchor).
function _frontmostLines(sense) {
  const lines = [];
  try {
    const st = typeof sense.status === "function" ? sense.status() : null;
    if (st && st.state) {
      const f = st.state.focusApp ? `front=${_clip(st.state.focusApp, 24)}` : "";
      const apps = Array.isArray(st.state.apps)
        ? st.state.apps
            .slice(0, MAX_APPS)
            .map((a) => _clip(a.name, 18))
            .filter(Boolean)
        : [];
      const ap = apps.length ? `apps:${apps.join(",")}` : "";
      if (f) lines.push(f + (ap ? ` ${ap}` : ""));
    }
  } catch (err) {
    logger.debug("[situation] frontmost section skipped: " + _emsg(err));
  }
  return lines;
}

// Thin orchestrator (was CC 54): kill switch → seams → 4 single-owner renderers → join.
function getSituationInjection(opts = {}) {
  try {
    if (process.env.YOY_DISABLE_SITUATION_BLOCK) return "";
    const seams = _resolveSeams(opts);
    if (!seams) return "";
    const lines = [..._browserTabLines(seams.lanes), ..._identityLines(seams.lanes, seams.idCard),
      ..._desktopEventLines(seams.sense), ..._frontmostLines(seams.sense)];
    if (!lines.length) return ""; // idle world → zero injection
    return "\n\n[SITUATION] " + lines.join("\n[SITUATION] ");
  } catch (err) {
    if (!_warned.block) {
      _warned.block = true;
      logger.warn("[situation] block builder failed — returning '' (IRON RULE held): " + _emsg(err));
    }
    return ""; // IRON RULE: never break the turn
  }
}

function _resetWarnFlagsForTests() {
  _warned.seams = false;
  _warned.block = false;
}

module.exports = { getSituationInjection, _clip, _origin, _resetWarnFlagsForTests };
