/**
 * YOY — NOTICE CENTRE (renderer, DISPLAY ONLY)
 *
 * Boss directive 2026-10-21:
 *   "唔應該無啦啦 pop up 出嚟囉，因為你 pop up 嘅地方又遮住咗一個 typing 嘅 feel"
 *
 * Notices MUST NOT float over the chat / typing area. They live in the Account
 * tab; the user walks in and reads them. This module owns exactly two things:
 *
 *   1. The single host element every notice module renders into.
 *   2. The unread count shown next to the Account tab.
 *
 * Hard rules:
 *   - NEVER appends to document.body. A body-level child escapes the panel and
 *     covers the chat input (that was the old `.yoy-dt-nudge { position:fixed }`
 *     behaviour this replaces).
 *   - NEVER throws. A notice surface that crashes the account screen is worse
 *     than no notice surface.
 *   - Contains ZERO pricing, quota, or trial-length logic. Numbers arrive from
 *     main-process payloads only (Bible §9.6 — display layer stays dumb).
 */
(function (global) {
  "use strict";

  var HOST_ID = "acc-notice-centre-host";
  var BADGE_ID = "acc-notice-centre-badge";
  var UNREAD_ATTR = "data-notice-unread";

  function ensureDoc(docArg) {
    if (docArg && typeof docArg.getElementById === "function") return docArg;
    if (typeof global.document !== "undefined" && global.document) return global.document;
    return null;
  }

  /**
   * The one container notices may render into.
   * Returns null when the account screen is not mounted yet — callers must
   * treat null as "nowhere to show this" and NOT fall back to document.body.
   */
  function host(docArg) {
    var d = ensureDoc(docArg);
    if (!d) return null;
    try {
      return d.getElementById(HOST_ID) || null;
    } catch (e) {
      return null;
    }
  }

  function badge(docArg) {
    var d = ensureDoc(docArg);
    if (!d) return null;
    try {
      return d.getElementById(BADGE_ID) || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Paint the unread count. Clamped to >= 0 and <= 99 ("99+" past that) so a
   * runaway counter can never render as a lie like "-3" or "1000000".
   * Returns the number actually displayed.
   */
  function setUnread(count, docArg) {
    var d = ensureDoc(docArg);
    var n = Number(count);
    if (!isFinite(n) || n < 0) n = 0;
    n = Math.floor(n);
    var el = badge(d);
    if (!el) return n;
    try {
      if (el.setAttribute) el.setAttribute("data-count", String(n));
      el.textContent = n > 99 ? "99+" : String(n);
      if (el.style) el.style.display = n > 0 ? "" : "none";
      if (el.setAttribute) el.setAttribute("aria-hidden", n > 0 ? "false" : "true");
    } catch (e) {
      /* display-only paint, non-fatal — a failed paint must never break the caller */
    }
    return n;
  }

  function getUnread(docArg) {
    var el = badge(docArg);
    if (!el) return 0;
    var raw = el.getAttribute ? el.getAttribute("data-count") : null;
    var n = parseInt(raw, 10);
    return isFinite(n) && n > 0 ? n : 0;
  }

  /** Cards may opt in to unread tracking with data-notice-unread="1". */
  function refresh(docArg) {
    var d = ensureDoc(docArg);
    var h = host(d);
    if (!h || typeof h.querySelectorAll !== "function") return 0;
    var n = 0;
    try {
      n = h.querySelectorAll("[" + UNREAD_ATTR + '="1"]').length;
    } catch (e) {
      /* expected: selector failure — count as zero, best-effort */
      n = 0;
    }
    return setUnread(n, d);
  }

  /** Mark every notice read (the "全部已讀" affordance lives on the panel). */
  function markAllRead(docArg) {
    var d = ensureDoc(docArg);
    var h = host(d);
    if (!h || typeof h.querySelectorAll !== "function") return 0;
    var list = [];
    try {
      list = h.querySelectorAll("[" + UNREAD_ATTR + '="1"]');
    } catch (e) {
      return 0;
    }
    for (var i = 0; i < list.length; i++) {
      try {
        if (list[i].setAttribute) list[i].setAttribute(UNREAD_ATTR, "0");
      } catch (e) {
        /* keep going, non-fatal — one bad node must not stop the rest */
      }
    }
    return setUnread(0, d);
  }

  function boot() {
    var d = ensureDoc(null);
    if (!d) return;
    try {
      refresh(d);
    } catch (e) {
      /* never surface a boot failure to the user; non-fatal, safe to ignore */
    }
  }

  var api = {
    HOST_ID: HOST_ID,
    BADGE_ID: BADGE_ID,
    UNREAD_ATTR: UNREAD_ATTR,
    host: host,
    badge: badge,
    setUnread: setUnread,
    getUnread: getUnread,
    refresh: refresh,
    markAllRead: markAllRead,
    boot: boot,
  };

  global.YOYNoticeCentre = api;

  if (typeof module !== "undefined" && module.exports) module.exports = api;

  if (typeof document !== "undefined" && document.addEventListener) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }
})(typeof window !== "undefined" ? window : this);
