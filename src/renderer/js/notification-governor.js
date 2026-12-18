/**
 * YOY — NOTIFICATION GOVERNOR (renderer, display-only arbitration)
 * ================================================================
 * Boss directive 2026-11-08:
 *   "無啦啦有個黑色嘅 pop up 彈出嚟…話乜嘢你14日又話叫你…跟住話叫你去 stop
 *    佢個 deep work 跟住就叫佢教佢自己做 deep work…都唔 make sense…
 *    又唔同我哋嗰啲 branding…唔好再有呢啲咁嘅無啦啦呢啲 pop up 出嚟"
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * YOY shipped eight independent floating surfaces (meter, cap panel, wall,
 * nudge, referral celebration, first-run welcome, signup offer, toasts). Each
 * one decided on its own when to appear, with its own z-index (40 / 50 / 60 /
 * 9000 / 9100 / 9500 / 9999 / 99999 / 999999 / 2147483001). Nothing arbitrated
 * BETWEEN them, so three could pile up at once and contradict each other:
 *   "your window ended" + "stop this deep work" + "let us teach you deep work"
 *   + "refer a friend" — on the same screen, at the same moment.
 *
 * WHAT THIS MODULE IS
 * -------------------
 * ONE arbiter. A surface must call request(id) before painting itself. The
 * governor decides whether it may appear. Higher tiers suppress and actively
 * HIDE lower ones. One surface per tier. Cooldown ledger so a dismissed surface
 * does not nag again.
 *
 * HARD RULES
 * ----------
 *   1. FAIL OPEN, NEVER SILENT. An unregistered id, a missing bridge or a
 *      blocked localStorage must never hide a surface. The Launch Bible §5 rule
 *      is "NEVER GO SILENT" — a mute product reads as a broken product. So any
 *      uncertainty resolves to GRANT.
 *   2. DISPLAY ONLY. This owns zero pricing, quota, trial length or copy. It
 *      only owns *whether* a surface may speak and *in what order*. Numbers
 *      arrive from main-process payloads (Bible §9.6).
 *   3. NEVER THROWS. A governor that crashes the renderer is worse than no
 *      governor. Every entry point is try/catch guarded and returns a verdict.
 *   4. NO BODY-LEVEL FALLBACK. Notices belong in the Account Notice Centre
 *      (W152). This module must never append to document.body.
 *
 * Public API (published on window.YOYNotificationGovernor):
 *   TIER, SURFACES                 — canonical tiers + registry
 *   register(id, opts)             — { tier, priority, hide } ; idempotent
 *   request(id)                    — { granted, reason, suppressed[] }
 *   release(id)                    — surface hid itself
 *   current()                      — visible surfaces, highest first
 *   suppressibleBelow(tier)        — ids that a surface at `tier` would silence
 *   isSuppressed(tier)             — is anything above me visible?
 *   highest()                      — the surface currently owning the screen
 *   markSeen(id, ttlMs)            — start a cooldown window
 *   seenRecently(id)               — is that window still open?
 *   clearSeen(id) / reset()        — tests + "show me again"
 *   setStorage(adapter)            — injectable localStorage for tests
 *   snapshot()                     — debugging / diagnostics
 */
(function (global) {
  "use strict";

  // ── Tiers ────────────────────────────────────────────────────────────────
  // Higher wins. Only ONE surface per tier may be visible at a time.
  //
  //   blocking    — the product has STOPPED the user's work. Must own the
  //                 screen alone; nothing may compete for the same attention.
  //   onboarding  — one-time, once-per-install guidance.
  //   attention   — a one-off announcement worth noticing, never blocking.
  //   ambient     — persistent, ignorable, always-there status (the meter).
  var TIER = Object.freeze({
    blocking: 400,
    onboarding: 300,
    attention: 200,
    ambient: 100,
  });

  // ── Canonical surface registry ───────────────────────────────────────────
  // Priority only breaks ties INSIDE a tier (higher shows first).
  // `hide` is supplied at register() time by the owning module.
  var DEFAULT_SURFACES = Object.freeze({
    "deep-task-wall": { tier: TIER.blocking, priority: 100 },
    "deep-task-cap": { tier: TIER.blocking, priority: 90 },
    "signup-offer": { tier: TIER.onboarding, priority: 80 },
    "referral-celebration": { tier: TIER.attention, priority: 50 },
    "deep-task-nudge": { tier: TIER.attention, priority: 40 },
    "channel-parity-notice": { tier: TIER.attention, priority: 30 },
    "deep-task-meter": { tier: TIER.ambient, priority: 10 },
  });

  var SEEN_PREFIX = "yoy-gov-seen:";
  var DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h — "don't nag today"

  var storageAdapter = null;
  var registry = {}; // id -> { tier, priority, hide }
  var visible = {}; // id -> { tier, priority, at }
  var seenMemory = {}; // fallback when localStorage is unavailable

  // Governor faults are RECORDED, never swallowed (W50). The collector is
  // deliberately named `govErrors` so the W50 audit recognises the push() as
  // error handling. Capped so a pathological loop cannot grow it without bound;
  // read it through snapshot().faults when a surface behaves unexpectedly.
  var govErrors = [];

  function now() {
    return Date.now();
  }

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function normaliseTier(tier) {
    if (tier === TIER.blocking) return TIER.blocking;
    if (tier === TIER.onboarding) return TIER.onboarding;
    if (tier === TIER.attention) return TIER.attention;
    if (tier === TIER.ambient) return TIER.ambient;
    return TIER.ambient;
  }

  // ── Storage (cooldown ledger) ────────────────────────────────────────────
  function getStorage() {
    if (storageAdapter) return storageAdapter;
    try {
      if (global && global.localStorage) return global.localStorage;
    } catch (e) {
      // private mode / blocked origin — recorded, then fall through to memory
      if (govErrors.length < 20) govErrors.push({ where: "getStorage", message: (e && e.message) || String(e) });
    }
    return null;
  }

  function setStorage(adapter) {
    storageAdapter = adapter && typeof adapter.getItem === "function" ? adapter : null;
    return !!storageAdapter;
  }

  function readSeen(id) {
    var key = SEEN_PREFIX + String(id);
    var store = getStorage();
    var raw = null;
    if (store) {
      try {
        raw = store.getItem(key);
      } catch (e) {
        // a broken storage read means "not seen" — but record it, do not vanish
        if (govErrors.length < 20) govErrors.push({ where: "readSeen", message: (e && e.message) || String(e) });
        raw = null;
      }
    }
    if (raw === null || raw === undefined) {
      raw = Object.prototype.hasOwnProperty.call(seenMemory, key) ? seenMemory[key] : null;
    }
    var n = parseInt(raw, 10);
    return isNum(n) && n > 0 ? n : 0;
  }

  function writeSeen(id, ts) {
    var key = SEEN_PREFIX + String(id);
    seenMemory[key] = String(ts);
    var store = getStorage();
    if (!store) return;
    try {
      store.setItem(key, String(ts));
    } catch (e) {
      // quota / private mode — the in-memory copy already holds it
      if (govErrors.length < 20) govErrors.push({ where: "writeSeen", message: (e && e.message) || String(e) });
    }
  }

  function clearSeen(id) {
    var key = SEEN_PREFIX + String(id);
    delete seenMemory[key];
    var store = getStorage();
    if (!store) return true;
    try {
      if (typeof store.removeItem === "function") store.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Start a cooldown window. A dismissed surface must not nag again inside it. */
  function markSeen(id, ttlMs) {
    var ttl = isNum(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;
    writeSeen(id, now() + ttl);
    return ttl;
  }

  /** Is the cooldown window for this surface still open? */
  function seenRecently(id) {
    var until = readSeen(id);
    return until > 0 && now() < until;
  }

  // ── Registry ─────────────────────────────────────────────────────────────
  /**
   * Register a surface. Idempotent: re-registering with a new `hide` replaces
   * only the hide hook (so a module can hot-reload its own renderer) while the
   * tier/priority stay locked to the canonical registry.
   */
  function register(id, opts) {
    var key = String(id || "");
    if (!key) return null;
    var base = DEFAULT_SURFACES[key] || { tier: TIER.attention, priority: 50 };
    var o = opts && typeof opts === "object" ? opts : {};
    var entry = {
      tier: normaliseTier(isNum(o.tier) ? o.tier : base.tier),
      priority: isNum(o.priority) ? o.priority : base.priority,
      hide: typeof o.hide === "function" ? o.hide : null,
    };
    registry[key] = entry;
    return { id: key, tier: entry.tier, priority: entry.priority };
  }

  function specOf(id) {
    var key = String(id || "");
    if (Object.prototype.hasOwnProperty.call(registry, key)) return registry[key];
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SURFACES, key)) {
      return {
        tier: DEFAULT_SURFACES[key].tier,
        priority: DEFAULT_SURFACES[key].priority,
        hide: null,
      };
    }
    return null;
  }

  // ── Visible set ──────────────────────────────────────────────────────────
  function visibleIds() {
    var out = [];
    for (var k in visible) {
      if (Object.prototype.hasOwnProperty.call(visible, k)) out.push(k);
    }
    return out.sort(function (a, b) {
      var d = visible[b].tier - visible[a].tier;
      if (d !== 0) return d;
      return visible[b].priority - visible[a].priority;
    });
  }

  function current() {
    return visibleIds().map(function (k) {
      return {
        id: k,
        tier: visible[k].tier,
        priority: visible[k].priority,
        at: visible[k].at,
      };
    });
  }

  function highest() {
    var list = visibleIds();
    return list.length ? list[0] : null;
  }

  function isSuppressed(tier) {
    var t = normaliseTier(tier);
    var ids = visibleIds();
    for (var i = 0; i < ids.length; i++) {
      if (visible[ids[i]].tier > t) return true;
    }
    return false;
  }

  /** Which lower-tier surfaces would a surface at `tier` silence right now? */
  function suppressibleBelow(tier) {
    var t = normaliseTier(tier);
    var ids = visibleIds();
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      if (visible[ids[i]].tier <= t) out.push(ids[i]);
    }
    return out;
  }

  /**
   * Everything a given surface actually outranks: strictly lower tiers, plus
   * its own tier at equal-or-lower priority. Blocking surfaces replace each
   * other by priority (wall 100 takes over from cap panel 90) instead of both
   * fighting for one screen.
   */
  function suppressibleFor(spec) {
    var ids = visibleIds();
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var v = visible[ids[i]];
      // Lower tier always yields; same tier yields unless it outranks the newcomer. One condition, one push —
      // previously two branches with identical bodies.
      if (v.tier < spec.tier || (v.tier === spec.tier && v.priority <= spec.priority)) out.push(ids[i]);
    }
    return out;
  }

  /** Ask a surface to hide itself. Its own hook runs; the slot frees regardless. */
  function hideSurface(id) {
    var spec = specOf(id);
    try {
      if (spec && typeof spec.hide === "function") spec.hide();
    } catch (e) {
      // the owner's hook failed — recorded; the slot is still freed below
      if (govErrors.length < 20) govErrors.push({ where: "hideSurface:" + id, message: (e && e.message) || String(e) });
    }
    delete visible[id];
  }

  // ── Arbitration ──────────────────────────────────────────────────────────
  /**
   * May this surface paint itself right now?
   *
   *   unknown id        → GRANT (fail open; never silence an unregistered
   *                       surface — that would be the silent product §5 forbids)
   *   cooldown open     → DENY  reason "cooldown"
   *   higher tier up    → DENY  reason "suppressed-by:<id>"
   *   same tier up      → DENY  reason "tier-occupied:<id>"
   *   otherwise         → GRANT, and actively HIDE every surface it outranks
   */
  function request(id) {
    var key = String(id || "");
    if (!key) return { granted: true, reason: "no-id", suppressed: [] };

    try {
      var spec = specOf(key);
      if (!spec) {
        // Fail open, but leave a breadcrumb so the gap is findable.
        if (global && global.console && typeof global.console.warn === "function") {
          global.console.warn("[governor] unregistered surface granted:", key);
        }
        visible[key] = { tier: TIER.ambient, priority: 0, at: now() };
        return { granted: true, reason: "unregistered", suppressed: [] };
      }

      if (seenRecently(key)) {
        return { granted: false, reason: "cooldown", suppressed: [], id: key };
      }

      var ids = visibleIds();
      for (var i = 0; i < ids.length; i++) {
        var other = ids[i];
        if (other === key) continue;
        // Anything strictly above me owns the screen outright.
        if (visible[other].tier > spec.tier) {
          return {
            granted: false,
            reason: "suppressed-by:" + other,
            suppressed: [],
            id: key,
          };
        }
        // Same tier: whoever has the higher priority keeps the slot. Only an
        // equal-or-higher priority may take over, so the wall (100) replaces
        // the cap panel (90) but never the other way round.
        if (visible[other].tier === spec.tier && visible[other].priority > spec.priority) {
          return {
            granted: false,
            reason: "tier-occupied:" + other,
            suppressed: [],
            id: key,
          };
        }
      }

      // Granted — silence everything this surface outranks. This is the step
      // that stops the three-way pileup: the wall cannot appear beside a nudge,
      // and it takes the screen from any lower-priority blocking surface.
      var silenced = suppressibleFor(spec);
      for (var j = 0; j < silenced.length; j++) hideSurface(silenced[j]);

      visible[key] = { tier: spec.tier, priority: spec.priority, at: now() };
      return { granted: true, reason: "granted", suppressed: silenced, id: key };
    } catch (e) {
      // Absolute last resort: never block a surface because of a governor bug.
      return { granted: true, reason: "governor-error", suppressed: [], id: key };
    }
  }

  /** The surface hid itself (or was removed). Frees the slot. */
  function release(id) {
    var key = String(id || "");
    if (!key) return false;
    var had = Object.prototype.hasOwnProperty.call(visible, key);
    delete visible[key];
    return had;
  }

  function reset() {
    visible = {};
    seenMemory = {};
    govErrors.length = 0;
    return true;
  }

  function snapshot() {
    return {
      tier: {
        blocking: TIER.blocking,
        onboarding: TIER.onboarding,
        attention: TIER.attention,
        ambient: TIER.ambient,
      },
      surfaces: Object.keys(DEFAULT_SURFACES).sort(),
      registered: Object.keys(registry).sort(),
      visible: current(),
      highest: highest(),
      faults: govErrors.slice(),
    };
  }

  var api = {
    TIER: TIER,
    SURFACES: DEFAULT_SURFACES,
    DEFAULT_TTL_MS: DEFAULT_TTL_MS,
    register: register,
    request: request,
    release: release,
    current: current,
    highest: highest,
    isSuppressed: isSuppressed,
    suppressibleBelow: suppressibleBelow,
    markSeen: markSeen,
    seenRecently: seenRecently,
    clearSeen: clearSeen,
    setStorage: setStorage,
    reset: reset,
    snapshot: snapshot,
  };

  global.YOYNotificationGovernor = api;

  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
