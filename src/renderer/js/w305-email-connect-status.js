/* global window, document, MutationObserver */
// w305-email-connect-status.js — W305: human-readable Email/Calendar connect status.
// Connect cards showed raw machine strings ("imap — a@b.c") with no sync state;
// connect-tab/connect-cards are byte-pinned (r101/r120), so this file rewrites
// the rendered TEXT at the DOM layer — W123 strategy (loaded last, touches no
// pinned file). Data: window.YOY.emailSync.count() → { count, lastSync } only —
// no invented numbers, unavailable stats omit the segment.
//
// CONTRACT (pinned by w305-email-connect-status.test.js; single owner here — inline copies were deleted 2026-11-13)
// ------------------------------------------------------------------------------------------
//  1. NEVER TOUCH FOREIGN TEXT — raw strings are only replaced with the
//     enriched form; our own output is idempotent (starts with 📧 / 📅).
//  2. "Not connected" STAYS "Not connected" — we never fake a connected state.
//  3. LOCAL ONLY — no fetch/XHR/network anywhere in this file.
//  4. NEVER BREAK THE CARD — a failure hides the segment AND logs one bounded
//     line; the raw card text always survives.
//  5. NO MONKEY-PATCHING of pinned internals (no pinned-summary wrap) —
//     the MutationObserver reacts to whatever the pinned render code emits.
(function () {
  "use strict";

  var LABELS = {
    imap: "IMAP",
    email: "Email",
    "gmail-oauth": "Gmail",
    "outlook-oauth": "Outlook",
    "google-calendar": "Google Calendar",
    "outlook-calendar": "Outlook Calendar",
    caldav: "CalDAV",
    "google-cal": "Google Calendar",
  };

  var TARGETS = [
    { id: "ccard-email-status", stats: true },
    { id: "ccard-calendar-status", stats: false },
  ];

  function label(provider) {
    if (!provider) return "";
    return LABELS[String(provider).toLowerCase()] || provider;
  }

  function timeAgo(iso) {
    if (!iso) return "";
    var then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return "";
    var s = Math.max(0, Math.floor((Date.now() - then) / 1000));
    if (s < 60) return "just now";
    var m = Math.floor(s / 60);
    if (m < 60) return m + " min ago";
    var h = Math.floor(m / 60);
    if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    var d = Math.floor(h / 24);
    if (d < 30) return d + (d === 1 ? " day ago" : " days ago");
    return new Date(iso).toLocaleDateString();
  }

  /** Parse the raw card text: "<provider> — <email>" | "Connected — <provider>" | "Not connected". */
  function parseRaw(text) {
    // Space-separated dash, so hyphenated provider ids ("gmail-oauth") never split.
    var tokens = String(text).split(/\s+[—–]\s+|\s+-\s+/);
    var provRaw = null;
    var email = null;
    if (tokens.length >= 2) {
      if (tokens[1].indexOf("@") !== -1) {
        provRaw = tokens[0];
        email = tokens[1];
      } else {
        provRaw = tokens[1];
      }
    } else {
      provRaw = tokens[0];
    }
    return { provider: provRaw, email: email };
  }

  async function fetchStats() {
    try {
      var api = (window.YOY && window.YOY.emailSync) || (window.YOY && window.YOY.emailMemory);
      if (api && typeof api.count === "function") {
        var r = await api.count();
        if (r && typeof r.count === "number") return { count: r.count, lastSync: r.lastSync || null };
      }
    } catch (e) {
      console.warn("[w305] stats unavailable:", (e && e.message) || e); // contract 4: segment hidden, card never breaks
    }
    return null;
  }

  async function enhance(el, wantStats) {
    var text = (el.textContent || "").trim();
    if (!text) return;
    if (/^not connected/i.test(text)) {
      if (el.dataset) delete el.dataset.w305;
      return;
    }
    if (text.indexOf("\uD83D\uDCE7") === 0 || text.indexOf("\uD83D\uDCC5") === 0) return;

    var parsed = parseRaw(text);
    var parts = [];
    if (wantStats) {
      if (parsed.email) parts.push(parsed.email);
      parts.push(label(parsed.provider) || "Email");
    } else {
      parts.push(label(parsed.provider) || "Calendar");
    }
    var line = (wantStats ? "\uD83D\uDCE7 " : "\uD83D\uDCC5 ") + parts.join(" \u00b7 ");

    if (wantStats) {
      var stats = await fetchStats();
      if (stats && stats.count > 0) {
        line += " \u00b7 " + stats.count.toLocaleString() + " emails archived";
      }
      if (stats && stats.lastSync) {
        var ago = timeAgo(stats.lastSync);
        if (ago) line += " \u00b7 synced " + ago;
      }
    }

    if (el.textContent !== line) {
      el.textContent = line;
      el.style.color = "var(--success)";
      el.title = wantStats
        ? "Connected inbox \u2014 YOY reads it locally so you can ask about your email. Use Manage for details."
        : "Connected calendar \u2014 YOY can read and schedule around it.";
      if (el.dataset) el.dataset.w305 = "1";
    }
  }

  var pending = new Map();
  function schedule(el, wantStats) {
    var t = pending.get(el);
    if (t) clearTimeout(t);
    pending.set(
      el,
      setTimeout(function () {
        pending.delete(el);
        Promise.resolve(enhance(el, wantStats)).catch(function (e) {
          console.warn("[w305] enrich failed:", (e && e.message) || e); // contract 4: card stays on raw text
        });
      }, 120),
    );
  }

  function scanConnectCards() {
    TARGETS.forEach(function (t) {
      var el = document.getElementById(t.id);
      if (el) schedule(el, t.stats);
    });
  }

  function start() {
    try {
      var obs = new MutationObserver(scanConnectCards);
      obs.observe(document.body, { childList: true, characterData: true, subtree: true });
    } catch (_) {
      // Observer unavailable — fall back to periodic scan.
      const _fallbackScanTimer = setInterval(scanConnectCards, 3000);
      if (_fallbackScanTimer && _fallbackScanTimer.unref) _fallbackScanTimer.unref(); // AME W1109: bind handle — observer-fallback poll must not pin renderer teardown
    }
    scanConnectCards();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start);
    } else {
      start();
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { LABELS: LABELS, parseRaw: parseRaw, timeAgo: timeAgo, TARGETS: TARGETS };
  }
})();
