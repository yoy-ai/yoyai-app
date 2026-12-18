 
/**
 * YOY — REFERRAL MILESTONE CELEBRATION  (renderer, DISPLAY ONLY)   [W125]
 * =====================================================================
 * THE DEFECT THIS FIXES
 * ---------------------
 * W122 shipped the ladder, but it renders "已發放" straight off
 * `claimedMilestones`. That array is written by `ReferralManager` the instant a
 * rung is crossed — BEFORE `ReferralPayout` decides whether the month or
 * lifetime value actually landed. So the ladder could celebrate money that was
 * never handed over, and nothing anywhere recorded the difference.
 *
 * This panel is the celebration moment (Bible §7 placement #4 — "right after
 * receiving a referral reward"), and it is deliberately built on receipts, not
 * on hope: it only says 已發放 when the payout layer proved delivery, and when
 * it did NOT, it says so out loud and says what is happening next.
 *
 * HARD RULES honoured here
 *   1. DISPLAY ONLY. Not one rung, day-count, month-count, credit or price is
 *      invented here. Every sentence arrives pre-formed from the ledger in
 *      main; if main is silent this file supplies its own spoken fallback, it
 *      never computes a reward.
 *   2. NEVER SILENT (Bible §5/§9.1). normaliseClaims() ALWAYS returns at least
 *      one spoken line — unavailable, empty, pending, undelivered and delivered
 *      all speak. No branch yields "".
 *   3. NO DEAD CLICKS. This panel renders no buttons at all. There is nothing to
 *      click, so nothing can be a fake affordance.
 *   4. FAIL SOFT. Any renderer error leaves the app fully usable and leaves a
 *      spoken line rather than a blank box.
 *
 * Wiring (pull, no push required):
 *   window.YOY.getEntitlementReferral() -> ipc "entitlement-get-referral"
 *     -> { success, code, baseUrl, stats, milestoneClaims }
 *   `milestoneClaims` is added additively by entitlement-ipc-handlers (W125);
 *   the channel already existed, so no new preload surface was introduced.
 */
(function (global) {
  "use strict";

  const PANEL_ID = "yoy-ref-celebration";
  const HOST_ID = "acc-referral-celebration-host";
  const MAX_ITEMS = 12;

  const STATUS = Object.freeze({
    delivered: "delivered",
    pending: "pending",
    undelivered: "undelivered",
  });

  /** Fallback copy only — used when main did not speak. Contains no policy digits. */
  const COPY = Object.freeze({
    title: "里程碑發放",
    unavailable: "里程碑發放紀錄暫時讀唔到 — 但推薦照樣計數，你嘅獎賞冇受影響。",
    empty: "仲未有里程碑發放紀錄。朋友完成佢第一個 Deep Task 就會計一個推薦。",
    pending: "里程碑獎賞處理中，唔會消失。",
    undelivered: "呢一級未確認發放到手，已經排隊自動補發 — 你嘅獎賞唔會消失。",
    delivered: "已發放。",
    summaryDelivered: "已發放",
    summaryPending: "處理中",
    summaryUndelivered: "待補發",
    rungPrefix: "第",
    rungSuffix: "個推薦",
  });

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function nonEmpty(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function toCount(value) {
    const n = typeof value === "string" ? Number(value) : value;
    if (!Number.isFinite(n)) return null;
    const i = Math.floor(n);
    return i > 0 ? i : null;
  }

  function statusOf(raw) {
    if (raw === STATUS.delivered || raw === STATUS.pending || raw === STATUS.undelivered) {
      return raw;
    }
    return STATUS.pending;
  }

  /** Single owner of status → {tone, fallback, label}; pending is the default voice. */
  const STATUS_STYLE = Object.freeze({
    [STATUS.delivered]: { tone: "success", fallback: COPY.delivered, label: COPY.summaryDelivered },
    [STATUS.pending]: { tone: "neutral", fallback: COPY.pending, label: COPY.summaryPending },
    [STATUS.undelivered]: { tone: "warning", fallback: COPY.undelivered, label: COPY.summaryUndelivered },
  });

  /** statusOf() already normalises, so the style lookup is total — no fallback branch. */
  const styleOf = (status) => STATUS_STYLE[statusOf(status)];

  /**
   * Pure. Turns whatever main sent into a renderable, never-silent model.
   * @returns {{available:boolean, claims:object[], summary:object, spoken:string[]}}
   */
  function normaliseClaims(payload) {
    const source = payload && typeof payload === "object" ? payload : {};
    const panel = source.milestoneClaims;

    if (!panel || typeof panel !== "object" || panel.success === false) {
      return {
        available: false,
        claims: [],
        summary: { total: 0, delivered: 0, pending: 0, undelivered: 0 },
        spoken: [COPY.unavailable],
      };
    }

    const claims = asArray(panel.claims)
      .map((raw) => {
        if (!raw || typeof raw !== "object") return null;
        const count = toCount(raw.count);
        if (count === null) return null;
        const status = statusOf(raw.status);
        return {
          count,
          status,
          tone: nonEmpty(raw.tone) ? raw.tone.trim() : styleOf(status).tone,
          // Main's sentence wins; we only substitute when main was silent.
          text: nonEmpty(raw.text) ? raw.text.trim() : styleOf(status).fallback,
          label: nonEmpty(raw.label) ? raw.label.trim() : "",
          months: Number.isFinite(raw.months) ? Math.floor(raw.months) : null,
          lifetime: raw.lifetime === true,
          creditCents: Number.isFinite(raw.creditCents) ? Math.round(raw.creditCents) : null,
          currency: nonEmpty(raw.currency) ? raw.currency.trim() : "",
          reason: nonEmpty(raw.reason) ? raw.reason.trim() : "",
          orphan: raw.orphan === true,
        };
      })
      .filter(Boolean)
      // Highest rung first — the latest celebration is the one worth showing.
      .sort((a, b) => b.count - a.count)
      .slice(0, MAX_ITEMS);

    const derived = {
      total: claims.length,
      delivered: claims.filter((c) => c.status === STATUS.delivered).length,
      pending: claims.filter((c) => c.status === STATUS.pending).length,
      undelivered: claims.filter((c) => c.status === STATUS.undelivered).length,
    };
    const sentSummary = panel.summary && typeof panel.summary === "object" ? panel.summary : null;
    const summary = {
      total: Number.isFinite(sentSummary && sentSummary.total) ? Math.floor(sentSummary.total) : derived.total,
      delivered: Number.isFinite(sentSummary && sentSummary.delivered)
        ? Math.floor(sentSummary.delivered)
        : derived.delivered,
      pending: Number.isFinite(sentSummary && sentSummary.pending) ? Math.floor(sentSummary.pending) : derived.pending,
      undelivered: Number.isFinite(sentSummary && sentSummary.undelivered)
        ? Math.floor(sentSummary.undelivered)
        : derived.undelivered,
    };

    const spoken = asArray(panel.spoken)
      .filter(nonEmpty)
      .map((s) => s.trim());
    if (!claims.length && !spoken.length) spoken.push(COPY.empty);
    if (claims.length && !spoken.length) {
      // Main spoke nothing but had rows: still never silent.
      spoken.push(summary.undelivered > 0 ? COPY.undelivered : COPY.pending);
    }
    return { available: true, claims, summary, spoken };
  }

  // ------------------------------------------------------------------ rendering

  function ensure(doc, parent, tag, id, className) {
    let el = doc.getElementById(id);
    if (!el) {
      el = doc.createElement(tag);
      if (id) el.id = id;
      parent.appendChild(el);
    }
    if (className) el.className = className;
    return el;
  }

  function setText(el, text) {
    if (!el) return;
    el.textContent = String(text == null ? "" : text);
  }

  function clear(el) {
    if (!el) return;
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  /**
   * Paint the model. Idempotent: re-running replaces the previous paint instead
   * of stacking duplicate rungs, so a refresh can never make the panel lie.
   */
  function renderCelebration(doc, payload, opts = {}) {
    try {
      const target = doc || (typeof document !== "undefined" ? document : null);
      if (!target) return null;
      const host =
        (opts.host && opts.host.nodeType === 1 ? opts.host : null) ||
        target.getElementById((opts && opts.hostId) || HOST_ID);
      if (!host) return null;

      // [P1 governor] a celebration is an ATTENTION surface — it must never
      // compete with the blocking wall or stack on another notice.
      if (global && global.YOYNotificationGovernor) {
        if (global.YOYNotificationGovernor.request("referral-celebration").granted === false) return null;
      }

      const model = normaliseClaims(payload);

      const root = ensure(target, host, "section", PANEL_ID, "ref-celebration");
      clear(root);

      const heading = target.createElement("h4");
      heading.className = "ref-celebration-title";
      setText(heading, COPY.title);
      root.appendChild(heading);

      // Always at least one spoken line (never a blank panel).
      const note = target.createElement("p");
      note.className = `ref-celebration-note tone-${model.available ? "info" : "warning"}`;
      setText(note, model.spoken[0] || (model.available ? COPY.empty : COPY.unavailable));
      root.appendChild(note);

      if (model.summary.total > 0) {
        const summary = target.createElement("p");
        summary.className = "ref-celebration-summary";
        const parts = [];
        if (model.summary.delivered > 0) {
          parts.push(`${COPY.summaryDelivered} ${model.summary.delivered}`);
        }
        if (model.summary.pending > 0) parts.push(`${COPY.summaryPending} ${model.summary.pending}`);
        if (model.summary.undelivered > 0) {
          parts.push(`${COPY.summaryUndelivered} ${model.summary.undelivered}`);
        }
        setText(summary, parts.join(" · "));
        root.appendChild(summary);
      }

      if (!model.claims.length) return root;

      const list = target.createElement("ul");
      list.className = "ref-celebration-list";
      for (const claim of model.claims) {
        const item = target.createElement("li");
        item.className = `ref-celebration-rung tone-${claim.tone}`;
        item.setAttribute("data-count", String(claim.count));
        item.setAttribute("data-status", claim.status);

        const rung = target.createElement("span");
        rung.className = "ref-celebration-rung-label";
        setText(rung, `${COPY.rungPrefix} ${claim.count} ${COPY.rungSuffix}`);
        item.appendChild(rung);

        const badge = target.createElement("span");
        badge.className = `ref-celebration-badge status-${claim.status}`;
        setText(badge, styleOf(claim.status).label);
        item.appendChild(badge);

        const text = target.createElement("span");
        text.className = "ref-celebration-rung-text";
        setText(text, claim.text);
        item.appendChild(text);

        list.appendChild(item);
      }
      root.appendChild(list);

      // Extra spoken lines (e.g. "queueing a re-grant") — never dropped.
      for (const line of model.spoken.slice(1)) {
        const extra = target.createElement("p");
        extra.className = "ref-celebration-note tone-info";
        setText(extra, line);
        root.appendChild(extra);
      }
      return root;
    } catch (e) {
      // Fail soft, but still say something rather than leaving the host blank.
      try {
        const target = doc || (typeof document !== "undefined" ? document : null);
        const host = target && target.getElementById(HOST_ID);
        if (host) {
          clear(host);
          const p = target.createElement("p");
          p.className = "ref-celebration-note tone-warning";
          setText(p, COPY.unavailable);
          host.appendChild(p);
        }
      } catch (e2) {
        // Fail-soft fallback paint failed too: the host stays untouched, but
        // without this line the missing panel had zero diagnostics.
        console.warn("[renderer:referral-milestone-celebration:300] fallback paint failed:", msgOf(e2));
      }
      return null;
    }
  }

  /** Single owner of the "why did it fail" text used by every bounded warn. */
  function msgOf(e) {
    return e && e.message ? e.message : String(e);
  }

  function getBridge() {
    try {
      if (typeof window !== "undefined" && window.YOY && typeof window.YOY.getEntitlementReferral === "function") {
        return window.YOY;
      }
    } catch (e) {
      // Bridge probe threw: callers receive null and paint the unavailable
      // copy — say why, instead of an invisible cause.
      console.warn("[renderer:referral-milestone-celebration:312] bridge probe failed:", msgOf(e));
    }
    return null;
  }

  /** Pull the receipt panel from main and paint it. Never throws. */
  async function refresh(doc, opts = {}) {
    const target = doc || (typeof document !== "undefined" ? document : null);
    const bridge = getBridge();
    if (!bridge) {
      renderCelebration(target, null, opts);
      return null;
    }
    try {
      const payload = await bridge.getEntitlementReferral();
      return renderCelebration(target, payload, opts);
    } catch (e) {
      // Pull failed: paint unavailable copy, say why (last silent swallow).
      console.warn("[renderer:referral-milestone-celebration:340] refresh failed:", msgOf(e));
      renderCelebration(target, null, opts);
      return null;
    }
  }

  function boot() {
    try {
      if (typeof document === "undefined") return;
      const start = () => {
        // Only paint when the host exists (i.e. the signed-in account view).
        if (document.getElementById(HOST_ID)) refresh(document);
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start, { once: true });
      } else {
        start();
      }
    } catch (e) {
      // Boot failed: the whole celebration panel stayed silently dead.
      console.warn("[renderer:referral-milestone-celebration:347] boot failed:", msgOf(e));
    }
  }

  const api = {
    PANEL_ID,
    HOST_ID,
    MAX_ITEMS,
    STATUS,
    COPY,
    normaliseClaims,
    renderCelebration,
    refresh,
    boot,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (global) global.YOYReferralCelebration = api;

  boot();
})(typeof window !== "undefined" ? window : null);
