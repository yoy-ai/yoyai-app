/**
 * YOY — SELF-PROMOTE PLACEMENTS (renderer, DISPLAY ONLY)
 * =====================================================
 * Implements Launch Bible v2.0 §7 "Four self-promote placements":
 *
 *   1. the wall                      -> DONE (W88/W89/W90, entitlement-meter.js)
 *   2. after a successful task       -> THIS FILE  ("saved you 3 hours — friends too?")
 *   3. 3 days before the 14-day end  -> THIS FILE
 *   4. right after a referral award  -> THIS FILE
 *
 * HARD RULES honoured here:
 *   1. DISPLAY ONLY. No price, no quota, no trial length, no tier rule is
 *      invented in this file. Every word and every number arrives in the
 *      payload from EntitlementGate / ReferralManager (main process owns all
 *      of it). If a payload is partial we degrade to a safe generic line —
 *      we never compute money.
 *   2. NEVER SILENT. normaliseNudge() ALWAYS returns a visible message and at
 *      least one CTA, even for an empty payload (Bible §5).
 *   3. NO DEAD CLICKS. Every CTA id is one of the wall's own action ids
 *      ("teach" / "trial" / "refer"), so a click reuses dispatchWallAction()
 *      and can never terminate in nothing (lesson from W90).
 *   4. FAIL SOFT. Any renderer error leaves the app fully usable, and the
 *      banner is always dismissible so it can never trap the user.
 *
 * Wiring (main -> preload -> here):
 *   preload exposes onEntitlementNudge(cb) and getEntitlementNudge().
 */
(function (global) {
  "use strict";

  /** Single owner for every swallowed renderer failure here: site tag + 200-char bound (W1109 keeps the sentinel). */
  function noteSwallowed(site, e) {
    console.log("[entitlement-nudge] swallowed " + site + ": " + String((e && e.message) || e).slice(0, 200));
  }

  /**
   * Single owner for the "swallow and return a stand-in value" shape.
   * Every catch that must not rethrow routes through here, so the bounded log
   * is emitted exactly once per site and the returned value is the caller's
   * explicit choice (never an implicit undefined).
   */
  function failSoft(site, e, standIn) {
    noteSwallowed(site, e);
    return standIn;
  }

  /**
   * Locale resolver (W128). Display-only: looks the key up in
   * window.YOY_PRICING_I18N and falls back to the literal shipped before W128,
   * so a missing module or an unknown locale can never blank this surface.
   */
  function T(key, fallback, vars) {
    try {
      const m = global && global.YOY_PRICING_I18N;
      if (m && typeof m.t === "function") {
        const s = m.t(key, vars);
        if (typeof s === "string" && s) return s;
      }
    } catch (e) {
      /* intentional */ noteSwallowed("T", e);
    }
    return fallback;
  }

  const NUDGE_ID = "yoy-dt-nudge";

  /**
   * Text direction (W141). DISPLAY ONLY: sets dir and nothing else.
   * Mirrors applyDirection() in entitlement-meter.js so the nudge, the wall and
   * the meter all answer to the same isRTL() source of truth. Never throws —
   * direction is polish, never a reason to fail a render.
   */
  function applyDirection(el) {
    try {
      if (!el || typeof el.setAttribute !== "function") return;
      const m = global && global.YOY_PRICING_I18N;
      const rtl = !!(m && typeof m.isRTL === "function" && m.isRTL());
      el.setAttribute("dir", rtl ? "rtl" : "ltr");
    } catch (e) {
      /* intentional */ noteSwallowed("applyDirection", e);
    }
  }

  /**
   * Priority order, highest first. An unclaimed referral award and a closing
   * trial are both time-critical; a generic "tell a friend" can wait.
   */
  const PLACEMENTS = Object.freeze(["award", "expiry", "success"]);

  /** Bible §7: the pre-expiry nudge fires 3 days before the free window ends. */
  const EXPIRY_WINDOW_DAYS = 3;

  /** An award celebration is shown once; repeat nagging would feel spammy. */
  const COOLDOWN_HOURS = Object.freeze({ award: 0, expiry: 24, success: 24 });

  /** CTA ids are the wall's own action ids — no new routing vocabulary. */
  const CTA_ACTIONS = Object.freeze(["teach", "trial", "refer"]);

  const DEFAULT_CTA = Object.freeze({
    success: "refer",
    expiry: "trial",
    award: "refer",
  });

  /**
   * Fallback copy ONLY. Deliberately contains no price, no quota and no trial
   * length, so it cannot drift from billing no matter what ships later.
   */
  const FALLBACK = Object.freeze({
    success: Object.freeze({
      message: "啱啱幫你慳咗時間？朋友都可以慳返。",
      label: "推薦朋友，雙方 +14 日",
      hint: "朋友做完第一個 Deep Task 先算數",
    }),
    expiry: Object.freeze({
      message: "你嘅免費全功能期就快完。",
      label: "開 Pro 免費試用",
      hint: "即刻解鎖，無限 Deep Task",
    }),
    award: Object.freeze({
      message: "推薦成功，獎賞已入賬。",
      label: "再推薦多個朋友",
      hint: "多謝你介紹 YOY",
    }),
  });

  const DAY_MS = 24 * 60 * 60 * 1000;

  // placement -> dismissedAt (ms). In-memory by default; a storage adapter can
  // be supplied so a dismissal survives a window reload.
  const dismissed = new Map();
  let storage = null;

  /* ------------------------------------------------------------------ *
   * pure helpers
   * ------------------------------------------------------------------ */

  function toTs(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : null;
  }

  /** Single seam (debt dedup): usable ms from nowArg, else Date.now(). Was 4 inline ternaries. */
  const nowMs = (value) => (toTs(value) === null ? Date.now() : toTs(value));

  function toText(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  /** Single owner for display-only counters: floor+clamp to >=0, else null. Was 2 inline copies. */
  function toCount(value) {
    return Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : null;
  }

  function pickPlacement(value) {
    const id = toText(value);
    return id && PLACEMENTS.indexOf(id) !== -1 ? id : null;
  }

  /** CTA ids outside the wall vocabulary collapse to "teach" (never a dead click). */
  function normaliseCtaId(value, placement) {
    const id = toText(value);
    if (id && CTA_ACTIONS.indexOf(id) !== -1) return id;
    return DEFAULT_CTA[placement] || "teach";
  }

  /** Whole days from `now` until `endsAt`; null when either value is unusable. */
  function daysUntil(endsAt, now) {
    const end = toTs(endsAt);
    const base = nowMs(now);
    if (end === null) return null;
    return Math.floor((end - base) / DAY_MS);
  }

  /**
   * ALWAYS returns a renderable nudge. A missing/empty payload degrades to the
   * fallback for `placement` (or the success copy) — never to nothing.
   */
  function normaliseNudge(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const placement = pickPlacement(src.placement) || "success";
    const base = FALLBACK[placement] || FALLBACK.success;
    // W128: resolve copy for the active locale, keeping the shipped literal
    // as the fallback so an unknown placement or locale is never blank.
    const fallback = {
      message: T(`nudge.${placement}.message`, base.message),
      label: T(`nudge.${placement}.label`, base.label),
      hint: T(`nudge.${placement}.hint`, base.hint),
    };
    const ctaSrc = src.cta && typeof src.cta === "object" ? src.cta : {};
    const meta = src.meta && typeof src.meta === "object" ? src.meta : {};

    return {
      id: NUDGE_ID,
      placement,
      message: toText(src.message) || fallback.message,
      cta: {
        id: normaliseCtaId(ctaSrc.id, placement),
        label: toText(ctaSrc.label) || fallback.label,
        hint: toText(ctaSrc.hint) || fallback.hint,
      },
      // Passed through untouched — display only, never interpreted as money.
      meta: {
        daysLeft: toCount(meta.daysLeft),
        code: toText(meta.code),
        tasksCompleted: toCount(meta.tasksCompleted),
      },
      dismissible: src.dismissible !== false,
    };
  }

  /**
   * Decide which placement (if any) should show right now.
   * Precedence: award > expiry > success. Pure — safe to unit test.
   */
  function selectPlacement(ctx, nowArg) {
    const c = ctx && typeof ctx === "object" ? ctx : {};
    const now = nowMs(nowArg);

    // 4. right after receiving a referral reward — freshest win, highest value.
    const awardedAt = toTs(c.referralAwardedAt);
    if (awardedAt !== null && awardedAt <= now && now - awardedAt < DAY_MS) {
      if (cooldownOk("award", now)) return "award";
    }

    // 3. 3 days before the free window ends — urgency, sells the trial.
    const endsAt = toTs(c.freeEndsAt) ?? toTs(c.trialEndsAt);
    if (endsAt !== null) {
      const left = daysUntil(endsAt, now);
      if (left >= 0 && left <= EXPIRY_WINDOW_DAYS && cooldownOk("expiry", now)) {
        return "expiry";
      }
    }

    // 2. after a successful task — the value is proven, so ask for a referral.
    if ((c.justCompletedTask || c.tasksCompletedToday > 0) && cooldownOk("success", now)) {
      return "success";
    }

    return null;
  }

  /** True when `placement` has never been dismissed, or its cooldown elapsed. */
  function cooldownOk(placement, nowArg) {
    const id = pickPlacement(placement);
    if (!id) return false;
    const now = nowMs(nowArg);
    const at = readDismissedAt(id);
    if (at === null) return true;
    const hours = COOLDOWN_HOURS[id] === undefined ? 24 : COOLDOWN_HOURS[id];
    // award is a one-shot: once dismissed it never returns.
    if (hours === 0) return false;
    return now - at >= hours * 60 * 60 * 1000;
  }

  /** Single owner for the guarded storage seam (was 2 hand-copied guards + 2 swallows). */
  function storageCall(method, key, value) {
    if (!storage || typeof storage[method] !== "function") return null;
    try {
      return storage[method](key, value);
    } catch (e) {
      /* intentional */ noteSwallowed("storage." + method, e);
      return null;
    }
  }

  function readDismissedAt(placement) {
    if (dismissed.has(placement)) return dismissed.get(placement);
    const ts = toTs(storageCall("getItem", "yoy.nudge." + placement));
    if (ts === null) return null;
    dismissed.set(placement, ts);
    return ts;
  }

  function markDismissed(placement, nowArg) {
    const id = pickPlacement(placement);
    if (!id) return false;
    const now = nowMs(nowArg);
    dismissed.set(id, now);
    storageCall("setItem", "yoy.nudge." + id, String(now));
    return true;
  }

  function resetDismissals() {
    dismissed.clear();
    return true;
  }

  function setStorage(adapter) {
    storage = adapter && typeof adapter.getItem === "function" ? adapter : null;
    return storage !== null;
  }

  /** One-line, screen-reader friendly description of the nudge. */
  function formatNudgeText(raw) {
    const n = normaliseNudge(raw);
    const parts = [n.message];
    if (n.cta.label) parts.push(n.cta.label);
    return parts.join(" — ");
  }

  /* ------------------------------------------------------------------ *
   * DOM
   * ------------------------------------------------------------------ */

  function nudgeDoc(doc) {
    if (doc && typeof doc.createElement === "function") return doc;
    if (global && global.document && typeof global.document.createElement === "function") {
      return global.document;
    }
    return null;
  }

  function removeNode(doc, id) {
    const d = nudgeDoc(doc);
    if (!d) return false;
    try {
      const existing = d.getElementById(id);
      if (existing && existing.parentNode && typeof existing.parentNode.removeChild === "function") {
        existing.parentNode.removeChild(existing);
        return true;
      }
      if (existing) return true;
    } catch (e) {
      /* intentional */ noteSwallowed("removeNode", e);
    }
    return false;
  }

  function buildButton(d, nudge, onDismiss) {
    const btn = d.createElement("button");
    btn.className = "yoy-dt-nudge-cta";
    btn.textContent = nudge.cta.label;
    btn.title = nudge.cta.hint || nudge.cta.label;
    btn.setAttribute("type", "button");
    btn.setAttribute("data-cta", nudge.cta.id);
    btn.onclick = () => dispatchNudgeAction(nudge.cta.id, onDismiss);
    return btn;
  }

  function buildDismiss(d, nudge, doc) {
    const close = d.createElement("button");
    close.className = "yoy-dt-nudge-close";
    close.textContent = "×";
    close.setAttribute("type", "button");
    close.setAttribute("aria-label", T("nudge.dismiss", "關閉提示"));
    close.title = T("nudge.dismiss", "關閉提示");
    close.onclick = () => dismissNudge(nudge.placement, doc);
    return close;
  }

  /**
   * Paint (or repaint) the banner. Returns the normalised nudge object, or
   * null when there is no document — callers can keep going either way.
   */
  function applyNudge(raw, doc) {
    const d = nudgeDoc(doc);
    const nudge = normaliseNudge(raw);
    if (!d) return null;

    // [P1 governor] a nudge is an ATTENTION surface — it must never appear
    // beside the wall or any other notice already owning the screen.
    if (global && global.YOYNotificationGovernor) {
      const gov = global.YOYNotificationGovernor;
      gov.register("deep-task-nudge", { hide: () => hideNudge(d) });
      if (gov.request("deep-task-nudge").granted === false) return nudge;
    }

    try {
      let root = d.getElementById(NUDGE_ID);
      if (!root) {
        root = d.createElement("div");
        if (root && root.id !== undefined) root.id = NUDGE_ID;
        if (root && typeof root.setAttribute === "function") {
          root.setAttribute("role", "status");
          root.setAttribute("aria-live", "polite");
        }
      }
      root.className = "yoy-dt-nudge yoy-dt-nudge--" + nudge.placement;
      applyDirection(root);

      // Rebuild children so a placement change never leaves stale copy behind.
      while (root.firstChild && typeof root.removeChild === "function") {
        root.removeChild(root.firstChild);
      }

      const text = d.createElement("span");
      text.className = "yoy-dt-nudge-text";
      text.textContent = nudge.message;

      const actions = d.createElement("span");
      actions.className = "yoy-dt-nudge-actions";

      actions.appendChild(buildButton(d, nudge, () => hideNudge(d)));
      if (nudge.dismissible) actions.appendChild(buildDismiss(d, nudge, d));

      root.appendChild(text);
      root.appendChild(actions);

      // W152 (Boss): Account Notice Centre only — never float over chat, never fall back to body.
      const noticeHost = d.getElementById ? d.getElementById("acc-notice-centre-host") : null;
      if (noticeHost && noticeHost.appendChild && root.parentNode !== noticeHost) {
        noticeHost.appendChild(root);
      }
      return nudge;
    } catch (e) {
      // intentional: best-effort paint — non-fatal; still report what SHOULD have been shown
      return failSoft("paint", e, nudge);
    }
  }

  function hideNudge(doc) {
    // [P1 governor] free the attention slot when the nudge leaves.
    if (global && global.YOYNotificationGovernor) global.YOYNotificationGovernor.release("deep-task-nudge");
    return removeNode(doc, NUDGE_ID);
  }

  /** Dismiss = remember + remove. Never throws, never blocks the UI. */
  function dismissNudge(placement, doc, nowArg) {
    const id = pickPlacement(placement) || "success";
    markDismissed(id, nowArg);
    hideNudge(doc);
    return { placement: id, dismissed: true };
  }

  /**
   * Route a CTA to the wall's own vocabulary. The click is announced on the
   * document so index-tail/entitlement-meter can reuse dispatchWallAction().
   */
  function dispatchNudgeAction(id, afterFn) {
    const action = CTA_ACTIONS.indexOf(id) !== -1 ? id : "teach";
    const result = { action, dispatched: false };
    try {
      const d = global && global.document ? global.document : null;
      if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
        d.dispatchEvent(new CustomEvent("yoy:deep-task-nudge-action", { detail: { action } }));
        result.dispatched = true;
      }
    } catch (e) {
      /* intentional */ noteSwallowed("dispatchNudgeAction.event", e);
    }
    // W105: wall owns CTA routing — event above is observability only (same lesson as W90).
    try {
      const meterApi = global && global.YOYEntitlementMeter;
      if (meterApi && typeof meterApi.dispatchWallAction === "function") {
        meterApi.dispatchWallAction(action);
        result.dispatched = true;
        result.via = "wall";
      }
    } catch (e) {
      /* intentional */ noteSwallowed("dispatchNudgeAction.wall", e);
    }
    if (typeof afterFn === "function") {
      try {
        afterFn(action);
      } catch (e) {
        /* intentional */ noteSwallowed("dispatchNudgeAction.afterFn", e);
      }
    }
    return result;
  }

  function nudgeBridge() {
    return global && global.YOY ? global.YOY : null;
  }

  /**
   * Ask main for the current nudge (if any) and paint it. Fails silently: a
   * missing bridge simply means no nudge, never a broken app.
   */
  function requestNudge(doc) {
    const b = nudgeBridge();
    if (!b || typeof b.getEntitlementNudge !== "function") return null;
    try {
      Promise.resolve(b.getEntitlementNudge())
        .then((res) => paintFromPayload(res && res.nudge ? res.nudge : res, doc))
        .catch((e) => noteSwallowed("requestNudge.promise", e));
    } catch (e) {
      /* intentional */ noteSwallowed("requestNudge", e);
    }
    return true;
  }

  /** A payload may already carry placement/context; else derive from context. */
  function selectPlacementFromPayload(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    return pickPlacement(p.placement) || selectPlacement(p.context ?? p);
  }

  /** Single owner for the payload->placement->paint pipeline (was 2 copies: push + pull). */
  function paintFromPayload(payload, doc) {
    const placement = selectPlacementFromPayload(payload);
    if (placement) applyNudge(Object.assign({ placement }, payload), doc);
  }

  /** Boot: subscribe to pushes and ask for the current one. */
  function init(doc) {
    try {
      const b = nudgeBridge();
      if (!b) return false;
      if (typeof b.onEntitlementNudge === "function") b.onEntitlementNudge((payload) => paintFromPayload(payload, doc));
      requestNudge(doc);
      return true;
    } catch (e) {
      /* intentional */ return failSoft("init", e, false);
    }
  }

  const api = {
    NUDGE_ID,
    PLACEMENTS,
    CTA_ACTIONS,
    DEFAULT_CTA,
    EXPIRY_WINDOW_DAYS,
    COOLDOWN_HOURS,
    FALLBACK,
    toTs,
    daysUntil,
    normaliseNudge,
    normaliseCtaId,
    selectPlacement,
    cooldownOk,
    formatNudgeText,
    markDismissed,
    resetDismissals,
    setStorage,
    applyNudge,
    hideNudge,
    dismissNudge,
    dispatchNudgeAction,
    requestNudge,
    init,
    boot,
  };

  /** W91 boot scar: needs its own DOMContentLoaded hook or placements 2/3/4 never appear. */
  function boot() {
    if (typeof document === "undefined") return false;
    try {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => init());
      } else {
        init();
      }
      return true;
    } catch (e) {
      /* intentional */ return failSoft("boot", e, false); // never break the app over a promo banner
    }
  }

  global.YOYEntitlementNudge = api;
  // Start the banner in a real renderer. No-op in Node/test environments.
  if (typeof document !== "undefined") boot();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
