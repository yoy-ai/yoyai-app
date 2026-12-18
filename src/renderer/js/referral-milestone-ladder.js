/**
 * YOY — REFERRAL MILESTONE LADDER  (renderer, DISPLAY ONLY)   [W122]
 * =====================================================================
 * THE DEFECT THIS FIXES
 * ---------------------
 * Bible §6 replaces multi-level referral with a MILESTONE ladder
 * ("3 referrals = +1 month Pro · 10 = +6 months · 20 = lifetime Pro").
 * ReferralManager has always computed it: `MILESTONES`, `claimedMilestones`
 * and `getNextMilestone()` are all live in src/account/referral-manager.js,
 * and `getStats()` has always returned `nextMilestone`.
 *
 * Nothing ever rendered it. Not one consumer read `nextMilestone`. So the
 * single strongest retention hook in the whole referral system — "you are one
 * friend away from a free month" — was invisible in production.
 *
 * That is Bible §5's forbidden defect applied to referral: silence. A user who
 * cannot see the ladder has no reason to refer a SECOND friend, and the
 * milestone design that justifies single-layer referral never gets to work.
 *
 * HARD RULES honoured in this file
 *   1. DISPLAY ONLY. Not one rung, day-count, month-count or price is invented
 *      here. Every rung arrives in the payload from ReferralManager (main owns
 *      the policy). No ladder in the payload => we say so, we never guess.
 *   2. NEVER SILENT. normaliseLadder() ALWAYS returns a spoken message —
 *      unavailable, empty, all-zero, mid-ladder and completed included.
 *      There is no branch that yields "".
 *   3. NO DEAD CLICKS. The copy button only exists when there is a real link,
 *      and every click resolves to a spoken outcome (copied / copy failed).
 *   4. FAIL SOFT. Any renderer error leaves the app fully usable.
 *
 * Wiring (pull, no push required):
 *   window.YOY.getEntitlementReferral() -> ipc "entitlement-get-referral"
 *     -> { success, code, baseUrl,
 *          stats: { milestones, claimedMilestones, totalAwards,
 *                   nextMilestone, ... } }
 * Registered by src/account/entitlement-ipc-handlers.js.
 */
(function (global) {
  "use strict";

  const LADDER_ID = "yoy-ref-ladder";
  const HOST_ID = "acc-referral-status-host";

  /** Canonical copy. Contains NO policy digits — every number is from the payload. */
  const COPY = Object.freeze({
    title: "推薦里程碑",
    unavailable: "推薦里程碑暫時讀唔到，但推薦照樣計數 — 你嘅推薦紀錄冇受影響。",
    empty: "推薦里程碑：朋友完成佢第一個 Deep Task 就計一個推薦，你同朋友即刻都有額外日數。",
    complete: "你已經行完成條里程碑梯級 — 連終身 Pro 都攞埋。多謝你！",
    linkLabel: "你嘅推薦連結",
    copy: "複製",
    copied: "已複製",
    copyFailed: "複製唔到，請自己揀住條連結再複製。",
    reached: "已達成",
    claimed: "已發放",
    locked: "未達成",
    progressPrefix: "仲差",
    progressSuffix: "個推薦就解鎖",
    nextPrefix: "下一個里程碑：",
  });

  /** Non-negative integer or null. Never coerces junk into a fake 0. */
  function toCount(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) return null;
    return Math.floor(v);
  }

  function nonEmpty(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  /**
   * Pure normaliser — the whole contract between main and this panel.
   * Always returns a renderable view; never throws; never returns silence.
   *
   * @param {object|null} payload raw `entitlement-get-referral` reply
   * @returns {object} view
   */
  function normaliseLadder(payload) {
    const src = payload && typeof payload === "object" ? payload : {};
    const rawStats = src.stats && typeof src.stats === "object" ? src.stats : src;

    const totalAwards = toCount(rawStats.totalAwards) || 0;
    const rawRungs = Array.isArray(rawStats.milestones) ? rawStats.milestones : [];

    const claimedSet = new Set(
      (Array.isArray(rawStats.claimedMilestones) ? rawStats.claimedMilestones : [])
        .map((c) => toCount(c))
        .filter((c) => c !== null),
    );

    // unavailable = main could not resolve a referral manager (early boot, or an
    // exception). A normal state, never an error banner.
    const available =
      src.success !== false &&
      (src.success === true ||
        rawRungs.length > 0 ||
        totalAwards > 0 ||
        nonEmpty(src.code) !== null);

    // Rungs are COPIED, never constructed. A malformed rung (no numeric count)
    // is dropped rather than guessed at.
    const rungs = rawRungs
      .filter((m) => m && typeof m === "object" && toCount(m.count) !== null)
      .map((m) => {
        const count = toCount(m.count);
        const reached = totalAwards >= count;
        const claimed = claimedSet.has(count);
        return Object.freeze({
          count,
          label: nonEmpty(m.label) || `${COPY.nextPrefix}${count}`,
          days: toCount(m.days),
          months: toCount(m.months),
          lifetime: m.lifetime === true,
          bonus: m.bonus !== false,
          reached,
          claimed,
          remaining: reached ? 0 : count - totalAwards,
          state: claimed ? "claimed" : reached ? "reached" : "locked",
        });
      });

    const rawNext =
      rawStats.nextMilestone && typeof rawStats.nextMilestone === "object"
        ? rawStats.nextMilestone
        : null;
    const next =
      rawNext && toCount(rawNext.count) !== null
        ? Object.freeze({
            count: toCount(rawNext.count),
            label: nonEmpty(rawNext.label),
            remaining: toCount(rawNext.remaining),
          })
        : null;

    // NEVER SILENT: exactly one message, always non-empty.
    let message;
    let tone;
    if (!available) {
      message = COPY.unavailable;
      tone = "unknown";
    } else if (rungs.length === 0) {
      message = COPY.empty;
      tone = "idle";
    } else if (next && next.remaining !== null && next.remaining > 0) {
      const label = next.label || `${COPY.nextPrefix}${next.count}`;
      message = `${COPY.progressPrefix} ${next.remaining} ${COPY.progressSuffix}：${label}`;
      tone = "progress";
    } else if (next) {
      const label = next.label || `${COPY.nextPrefix}${next.count}`;
      message = `${COPY.nextPrefix}${label}`;
      tone = "progress";
    } else {
      message = COPY.complete;
      tone = "complete";
    }

    const code = nonEmpty(src.code);
    const baseUrl = nonEmpty(src.baseUrl);
    const link =
      code && baseUrl ? `${baseUrl.replace(/\/+$/, "")}/${code}` : null;

    return {
      available,
      totalAwards,
      rungs,
      next,
      message,
      tone,
      code,
      link,
      labels: Object.freeze({
        title: COPY.title,
        copy: COPY.copy,
        linkLabel: COPY.linkLabel,
        reached: COPY.reached,
        claimed: COPY.claimed,
        locked: COPY.locked,
      }),
    };
  }

  /** Tiny DOM helper — returns an existing node by id or creates + attaches it. */
  function ensure(doc, parent, tag, id, className) {
    const existing = doc.getElementById(id);
    if (existing) return existing;
    const el = doc.createElement(tag);
    el.id = id;
    if (className) el.className = className;
    if (typeof el.setAttribute === "function" && className) el.setAttribute("class", className);
    if (parent && typeof parent.appendChild === "function") parent.appendChild(el);
    return el;
  }

  function setText(el, text) {
    if (!el) return el;
    el.textContent = text == null ? "" : String(text);
    return el;
  }

  function clear(el) {
    if (!el) return;
    try {
      if (typeof el.removeChild === "function" && Array.isArray(el.children)) {
        while (el.children.length) {
          const child = el.children[el.children.length - 1];
          el.children.pop();
          el.removeChild(child);
        }
        return;
      }
    } catch (_e) {
      /* best-effort cleanup: DOM child removal can fail on detached nodes; fall through to textContent reset */
    }
    setText(el, "");
  }

  function stateLabel(view, state) {
    if (state === "claimed") return view.labels.claimed;
    if (state === "reached") return view.labels.reached;
    return view.labels.locked;
  }

  /**
   * Copy the invite link. ALWAYS resolves to a spoken outcome — a silent
   * clipboard failure would read as a broken Refer button (Bible §5).
   */
  function copyLink(text, doc, btn) {
    let attempt;
    try {
      const nav = global && global.navigator;
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
        attempt = Promise.resolve(nav.clipboard.writeText(text));
      } else {
        attempt = Promise.reject(new Error("clipboard unavailable"));
      }
    } catch (e) {
      attempt = Promise.reject(e);
    }
    return attempt
      .then(() => {
        setText(btn, COPY.copied);
        return { ok: true };
      })
      .catch(() => {
        setText(btn, COPY.copyFailed);
        return { ok: false, reason: "clipboard-unavailable" };
      });
  }

  /**
   * Render (or update) the ladder. Idempotent: repeated calls reuse the same
   * container nodes so a refresh can never stack duplicate panels.
   *
   * @param {Document} doc
   * @param {object} payload raw reply
   * @param {object} [opts]
   * @returns {object|null} the panel element, or null when it cannot render
   */
  function renderLadder(doc, payload, opts) {
    if (!doc || typeof doc.getElementById !== "function" || typeof doc.createElement !== "function") {
      return null;
    }
    try {
      const view = normaliseLadder(payload);
      const options = opts && typeof opts === "object" ? opts : {};

      const host = doc.getElementById(HOST_ID);
      let root = doc.getElementById(LADDER_ID);
      if (!root) {
        root = doc.createElement("div");
        root.id = LADDER_ID;
        root.className = "yoy-ref-ladder";
        if (typeof root.setAttribute === "function") root.setAttribute("class", "yoy-ref-ladder");
        if (host && typeof host.appendChild === "function") host.appendChild(root);
        else if (doc.body && typeof doc.body.appendChild === "function") doc.body.appendChild(root);
      }
      if (typeof root.setAttribute === "function") {
        root.setAttribute("data-tone", view.tone);
        root.setAttribute("data-available", view.available ? "true" : "false");
      }

      setText(ensure(doc, root, "div", `${LADDER_ID}-title`, "yoy-ref-ladder-title"), view.labels.title);

      const msg = ensure(doc, root, "div", `${LADDER_ID}-msg`, "yoy-ref-ladder-msg");
      setText(msg, view.message);
      if (typeof msg.setAttribute === "function") msg.setAttribute("data-tone", view.tone);

      // Rungs are repainted from scratch each time; they carry no ids, so they
      // can never be confused with a previous payload's rungs.
      const list = ensure(doc, root, "div", `${LADDER_ID}-rungs`, "yoy-ref-ladder-rungs");
      clear(list);
      view.rungs.forEach((rung) => {
        const row = doc.createElement("div");
        row.className = `yoy-ref-ladder-rung is-${rung.state}`;
        if (typeof row.setAttribute === "function") {
          row.setAttribute("class", `yoy-ref-ladder-rung is-${rung.state}`);
          row.setAttribute("data-state", rung.state);
        }
        const count = doc.createElement("span");
        count.className = "yoy-ref-ladder-count";
        setText(count, rung.count);
        const label = doc.createElement("span");
        label.className = "yoy-ref-ladder-label";
        setText(label, rung.label);
        const state = doc.createElement("span");
        state.className = "yoy-ref-ladder-state";
        setText(state, stateLabel(view, rung.state));
        row.appendChild(count);
        row.appendChild(label);
        row.appendChild(state);
        list.appendChild(row);
      });

      const linkBox = ensure(doc, root, "div", `${LADDER_ID}-link`, "yoy-ref-ladder-link");
      clear(linkBox);
      if (view.link) {
        const lab = doc.createElement("div");
        lab.className = "yoy-ref-ladder-link-label";
        setText(lab, view.labels.linkLabel);
        const value = doc.createElement("div");
        value.className = "yoy-ref-ladder-link-value";
        setText(value, view.link);
        const btn = doc.createElement("button");
        btn.className = "yoy-ref-ladder-copy";
        btn.type = "button";
        setText(btn, view.labels.copy);
        btn.onclick = () => {
          copyLink(view.link, doc, btn);
        };
        linkBox.appendChild(lab);
        linkBox.appendChild(value);
        linkBox.appendChild(btn);
        if (linkBox.style && typeof linkBox.style === "object") linkBox.style.display = "";
      } else if (linkBox.style && typeof linkBox.style === "object") {
        // No real code yet => no button at all. A copy button with nothing to
        // copy is the dead-click defect W90 already burned us on.
        linkBox.style.display = "none";
      }

      if (typeof options.onRendered === "function") {
        try {
          options.onRendered(view);
        } catch (_e) {
          /* intentional, non-fatal: a consumer callback must never break the paint */
        }
      }

      return root;
    } catch (_e) {
      return null;
    }
  }

  /** Resolve the browser-exposed bridge without assuming it exists. */
  function getBridge() {
    try {
      const w = global && global.YOY ? global.YOY : null;
      if (w && typeof w.getEntitlementReferral === "function") return w;
      if (typeof window !== "undefined" && window.YOY && typeof window.YOY.getEntitlementReferral === "function") {
        return window.YOY;
      }
    } catch (_e) {
      /* intentional: bridge may be absent in non-browser hosts; null is handled by callers */
    }
    return null;
  }

  /**
   * Pull the ladder from main and paint it. Always paints SOMETHING, including
   * the unavailable line, so a failure is visible rather than silent.
   */
  function refresh(doc) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    if (!d) return Promise.resolve(null);
    const bridge = getBridge();
    if (!bridge) {
      renderLadder(d, { success: false });
      return Promise.resolve(null);
    }
    return Promise.resolve()
      .then(() => bridge.getEntitlementReferral())
      .then((payload) => {
        renderLadder(d, payload);
        return payload;
      })
      .catch(() => {
        renderLadder(d, { success: false });
        return null;
      });
  }

  /** Boot inside the account screen only — never floats over a Deep Task. */
  function boot() {
    try {
      if (typeof document === "undefined") return false;
      const start = () => {
        const host = document.getElementById(HOST_ID);
        if (!host) return false; // account screen not in this build — stay quiet
        refresh(document);
        return true;
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
      } else {
        start();
      }
      return true;
    } catch (_e) {
      return false;
    }
  }

  const api = {
    LADDER_ID,
    HOST_ID,
    COPY,
    normaliseLadder,
    renderLadder,
    copyLink,
    refresh,
    boot,
  };

  global.YOYReferralMilestoneLadder = api;
  if (typeof document !== "undefined") boot();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
