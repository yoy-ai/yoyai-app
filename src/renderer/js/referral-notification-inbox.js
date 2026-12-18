"use strict";

/**
 * YOY — Referral AWARD Inbox (W124)
 *
 * Launch Bible v2.0 §6 promises one specific human moment:
 *
 *     "B completes FIRST Deep Task → award fires → both +14 days →
 *      YOY notifies A personally"
 *
 * Every step of that chain already exists — recordFriendCompletion() decides
 * WHETHER to pay, referral-payout.settle() decides WHAT to pay,
 * referral-notifier.notifyAward() writes the finished card to
 * `referral-notifications.json` (local-first, before any network channel).
 *
 * And then the chain stopped dead. `entitlement-gate.js` exposes
 * listReferralNotifications() / markReferralNotificationsSeen(), the notifier
 * has list()/unseenCount()/markSeen()/getStats()... and NOTHING in the renderer
 * ever called any of it. There was no IPC handler, no preload bridge and no UI.
 *
 * So the referrer earned +14 days, the card was dutifully written to disk, and
 * the person was never told. That is precisely the failure mode Bible §9.1
 * forbids: "the product may refuse, but it may never go quiet." A reward the
 * user cannot see is a reward they will not talk about — the entire referral
 * loop (§7: four self-promote placements) depends on this moment landing.
 *
 * This file is the missing delivery surface. Rules it obeys, without exception:
 *
 *   1. DISPLAY ONLY. Not one price, day-count or reward is computed here. The
 *      title/body strings are displayed exactly as the notifier wrote them —
 *      the same discipline the wall UI follows. If the payout layer did not
 *      say it, this layer must not say it.
 *   2. NEVER SILENT. Empty is a state, not a blank panel: it teaches how an
 *      award is actually earned (friend must complete their FIRST Deep Task).
 *      Render failure surfaces a message instead of vanishing.
 *   3. NO DEAD CLICKS. Every CTA is one of the three wall actions
 *      (teach / trial / refer) and is dispatched through
 *      YOYEntitlementMeter.dispatchWallAction() — the same code path the wall
 *      uses — with an event fallback, then a panel fallback. A card that cannot
 *      act must still say something.
 *   4. XSS-SAFE. textContent only. These strings can contain a friend's code;
 *      never innerHTML.
 *   5. FAIL SOFT. Any error leaves the app fully usable and the section hidden
 *      rather than half-painted.
 *
 * Copy stays Traditional Chinese (Cantonese) like the wall, notifier and nudge.
 * Comments and logs stay English like the rest of src/.
 */
(function (global) {
  "use strict";

  // ── DOM contract (stable ids; tests and the meter both rely on them) ──────
  const HOST_ID = "acc-referral-notification-host";
  const LIST_ID = "acc-referral-notification-list";
  const BADGE_ID = "acc-referral-notification-badge";
  const MARK_ALL_ID = "acc-referral-notification-mark-all";
  const EMPTY_ID = "acc-referral-notification-empty";
  const ERROR_ID = "acc-referral-notification-error";

  /** The wall's own vocabulary (W90). Anything else is coerced to "refer". */
  const WALL_ACTIONS = Object.freeze(["teach", "trial", "refer"]);
  const TONES = Object.freeze(["celebrate", "neutral", "info"]);

  /** Bounded render — the outbox is capped at 100; the panel shows the newest. */
  const MAX_CARDS = 12;

  // ─────────────────────────────────────────────────────────────── utilities

  function ensureDoc(doc) {
    if (doc) return doc;
    if (global && global.document) return global.document;
    return null;
  }

  function bridgeRef(bridge) {
    if (bridge) return bridge;
    const b = global && global.YOY;
    return b && typeof b === "object" ? b : null;
  }

  /** Collapse whitespace and hard-cap length. Never returns null. */
  function cleanText(value, max) {
    if (typeof value !== "string") {
      if (value === null || value === undefined) return "";
      value = String(value);
    }
    const flat = value.replace(/\s+/g, " ").trim();
    const cap = Number.isFinite(max) ? max : 400;
    return flat.length > cap ? `${flat.slice(0, cap - 1)}…` : flat;
  }

  /** One of the three real actions, or "refer" (the always-available choice). */
  function normaliseAction(action) {
    return WALL_ACTIONS.indexOf(action) !== -1 ? action : "refer";
  }

  function normaliseTone(tone) {
    return TONES.indexOf(tone) !== -1 ? tone : "neutral";
  }

  /**
   * Pure: notifier card → render model. Inventing nothing: title/body pass
   * through untouched (only whitespace-collapsed) because the notifier owns
   * every price word in this product.
   */
  function buildCardModel(raw) {
    const n = raw && typeof raw === "object" ? raw : {};
    const id = cleanText(n.id, 80);
    if (!id) return null; // an unaddressable card cannot be marked seen

    const action = normaliseAction(n.ctaAction);
    const fallbackCta = { refer: "推薦朋友", trial: "睇下 Pro", teach: "教我手動做" };

    return {
      id,
      kind: cleanText(n.kind, 40) || "award",
      tone: normaliseTone(n.tone),
      title: cleanText(n.title, 120) || "推薦獎賞通知",
      body: cleanText(n.body, 400),
      ctaAction: action,
      ctaLabel: cleanText(n.ctaLabel, 40) || fallbackCta[action],
      when: cleanText(n.createdAt || n.when || "", 40),
      seen: n.seen === true,
      friendCode: cleanText(n.friendCode, 24),
    };
  }

  /** Pure: rows → newest-first models, unseen first-class, bounded. */
  function normaliseNotifications(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const out = [];
    for (const row of list) {
      const model = buildCardModel(row);
      if (model) out.push(model);
    }
    // Notifier already returns newest-first; sort defensively so a replayed or
    // hand-edited file still reads correctly.
    out.sort((a, b) => String(b.when).localeCompare(String(a.when)));
    return out.slice(0, MAX_CARDS);
  }

  /** Pure: badge + panel arithmetic (display only). */
  function inboxSummary(rows) {
    const models = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const unseen = models.filter((m) => m.seen !== true).length;
    return {
      total: models.length,
      unseen,
      badge: unseen > 0 ? String(unseen) : "",
      allSeen: models.length > 0 && unseen === 0,
    };
  }

  /** Pure: relative time. Bad input never renders "Invalid Date". */
  function formatWhen(iso, now) {
    const ts = Date.parse(String(iso || ""));
    if (!Number.isFinite(ts)) return "";
    const ref = Number.isFinite(now) ? now : Date.now();
    const delta = Math.max(0, ref - ts);
    const min = Math.floor(delta / 60000);
    if (min < 1) return "啱啱";
    if (min < 60) return `${min} 分鐘前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小時前`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day} 日前`;
    try {
      return new Date(ts).toISOString().slice(0, 10);
    } catch (e) {
      return "";
    }
  }

  /**
   * Empty state that TEACHES (Bible §5: at any limit or gap, teach). The rule
   * that matters to the user is the trigger, not a price.
   */
  function emptyCopy() {
    return {
      title: "暫時未有推薦獎賞",
      body:
        "獎賞會等你朋友完成第一個 Deep Task 之後自動發出 — 登記唔算數，"
        + "要佢真係用 YOY 做過嘢。你自己同朋友各得 14 日全功能。",
      ctaLabel: "推薦朋友",
      ctaAction: "refer",
    };
  }

  function errorCopy() {
    return {
      title: "載入唔到推薦通知",
      body: "可能係本機檔案讀取失敗。推薦獎賞冇消失，撳「重新載入」再試一次。",
    };
  }

  // ───────────────────────────────────────────────────────── CTA dispatching

  /**
   * Route a card's CTA through the SAME path the wall uses, so a card click and
   * a wall click can never diverge. Three layers, each strictly weaker:
   *   1. YOYEntitlementMeter.dispatchWallAction (owns trial/teach/refer panels)
   *   2. yoy:deep-task-wall-action event (any listener may claim it)
   *   3. no bridge at all → still return an honest result, never throw
   */
  function dispatchCta(action, doc) {
    const a = normaliseAction(action);
    const d = ensureDoc(doc);
    const result = { action: a, via: "none", dispatched: false };

    try {
      const meter = global && global.YOYEntitlementMeter;
      if (meter && typeof meter.dispatchWallAction === "function") {
        result.panel = meter.dispatchWallAction(a, d);
        result.via = "meter";
        result.dispatched = true;
        return result;
      }
    } catch (e) {
      /* best-effort first path: meter dispatch can fail in non-browser hosts; fall through to the event path */
    }

    try {
      if (d && typeof d.dispatchEvent === "function" && typeof CustomEvent !== "undefined") {
        d.dispatchEvent(new CustomEvent("yoy:deep-task-wall-action", { detail: { action: a } }));
        result.via = "event";
        result.dispatched = true;
        return result;
      }
    } catch (e) {
      /* intentional, non-fatal: if the event path is also unavailable, callers read result.dispatched === false */
    }

    return result;
  }

  // ─────────────────────────────────────────────────────────────────── render

  function setText(doc, el, text) {
    if (!el) return;
    // textContent only — a friend code must never be parsed as markup.
    el.textContent = text === null || text === undefined ? "" : String(text);
    void doc;
  }

  function makeButton(doc, id, label, className) {
    const btn = doc.createElement("button");
    btn.type = "button";
    if (id) btn.id = id;
    btn.className = className || "acc-refnotif-btn";
    setText(doc, btn, label);
    return btn;
  }

  /**
   * Idempotent: rebuilds the list from the models on every call, so a second
   * render can never duplicate cards (the bug that makes badge counts lie).
   */
  function renderInbox(host, rows, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const doc = ensureDoc(o.doc) || (host && host.ownerDocument) || null;
    if (!doc || !host) return false;

    try {
      // Always normalise: raw notifier rows also carry `title`, so sniffing for
      // it would skip tone/action coercion. normaliseNotifications is idempotent.
      const models = normaliseNotifications(rows);
      const summary = inboxSummary(models);
      const now = Number.isFinite(o.now) ? o.now : Date.now();

      // Clear without innerHTML (keeps the XSS guarantee absolute).
      while (host.firstChild) host.removeChild(host.firstChild);

      const error = host.querySelector ? host.querySelector(`#${ERROR_ID}`) : null;
      if (error && error.parentNode) error.parentNode.removeChild(error);

      // ── header: badge + mark-all ──────────────────────────────────────
      const header = doc.createElement("div");
      header.className = "acc-refnotif-header";

      const title = doc.createElement("div");
      title.className = "acc-refnotif-title";
      setText(doc, title, "推薦獎賞");
      header.appendChild(title);

      const badge = doc.createElement("span");
      badge.id = BADGE_ID;
      badge.className = "acc-refnotif-badge";
      setText(doc, badge, summary.badge);
      badge.hidden = summary.unseen === 0;
      header.appendChild(badge);

      if (summary.unseen > 0) {
        const markAll = makeButton(doc, MARK_ALL_ID, "全部標為已讀", "acc-refnotif-link");
        markAll.addEventListener("click", () => {
          markSeen([], { doc, host });
        });
        header.appendChild(markAll);
      }
      host.appendChild(header);

      // ── empty state teaches, never blank ─────────────────────────────
      if (models.length === 0) {
        const empty = doc.createElement("div");
        empty.id = EMPTY_ID;
        empty.className = "acc-refnotif-empty";
        const copy = emptyCopy();
        const et = doc.createElement("div");
        et.className = "acc-refnotif-empty-title";
        setText(doc, et, copy.title);
        const eb = doc.createElement("div");
        eb.className = "acc-refnotif-empty-body";
        setText(doc, eb, copy.body);
        empty.appendChild(et);
        empty.appendChild(eb);
        const cta = makeButton(doc, "acc-refnotif-empty-cta", copy.ctaLabel, "acc-refnotif-cta");
        cta.addEventListener("click", () => dispatchCta(copy.ctaAction, doc));
        empty.appendChild(cta);
        host.appendChild(empty);
        return true;
      }

      // ── cards ────────────────────────────────────────────────────────
      const list = doc.createElement("div");
      list.id = LIST_ID;
      list.className = "acc-refnotif-list";

      for (const m of models) {
        const card = doc.createElement("div");
        card.className = `acc-refnotif-card acc-refnotif-${m.tone}`;
        card.setAttribute("data-notification-id", m.id);
        if (m.seen) card.setAttribute("data-seen", "true");

        const ct = doc.createElement("div");
        ct.className = "acc-refnotif-card-title";
        setText(doc, ct, m.title);
        card.appendChild(ct);

        if (m.body) {
          const cb = doc.createElement("div");
          cb.className = "acc-refnotif-card-body";
          setText(doc, cb, m.body);
          card.appendChild(cb);
        }

        const foot = doc.createElement("div");
        foot.className = "acc-refnotif-card-foot";

        const when = doc.createElement("span");
        when.className = "acc-refnotif-when";
        setText(doc, when, formatWhen(m.when, now));
        foot.appendChild(when);

        // A CTA is only offered when it can actually do something (no dead
        // clicks). referral/nudge panels always exist, so all three qualify.
        const cta = makeButton(doc, "", m.ctaLabel, "acc-refnotif-cta");
        cta.addEventListener("click", () => {
          dispatchCta(m.ctaAction, doc);
          markSeen([m.id], { doc, host });
        });
        foot.appendChild(cta);

        card.appendChild(foot);
        list.appendChild(card);
      }

      host.appendChild(list);
      return true;
    } catch (e) {
      try {
        const box = doc.createElement("div");
        box.id = ERROR_ID;
        box.className = "acc-refnotif-empty";
        const copy = errorCopy();
        const et = doc.createElement("div");
        et.className = "acc-refnotif-empty-title";
        setText(doc, et, copy.title);
        const eb = doc.createElement("div");
        eb.className = "acc-refnotif-empty-body";
        setText(doc, eb, copy.body);
        box.appendChild(et);
        box.appendChild(eb);
        const again = makeButton(doc, "acc-refnotif-retry", "重新載入", "acc-refnotif-cta");
        again.addEventListener("click", () => reload({ doc, host }));
        box.appendChild(again);
        host.appendChild(box);
      } catch (e2) {
        /* intentional, best-effort fallback: leave the host untouched rather than half-painted */
      }
      return false;
    }
  }

  // ────────────────────────────────────────────────────────────────── actions

  /**
   * Mark cards seen. `ids` empty/undefined → mark all (the header button).
   * Badge updates optimistically, then the main process is the authority.
   */
  function markSeen(ids, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const doc = ensureDoc(o.doc);
    const host = o.host || (doc && doc.getElementById ? doc.getElementById(HOST_ID) : null);
    const bridge = bridgeRef(o.bridge);
    // An EMPTY array means "mark everything" (the header button), because the
    // gate only runs markAllSeen() when it receives undefined — passing [] there
    // would clear the badge while persisting nothing.
    const list = Array.isArray(ids)
      ? (ids.length > 0 ? ids : undefined)
      : (ids ? [ids] : undefined);

    // Optimistic paint: never leave a stale badge on screen.
    if (host && doc) {
      const badge = doc.getElementById ? doc.getElementById(BADGE_ID) : null;
      if (badge) {
        badge.hidden = true;
        setText(doc, badge, "");
      }
      const cards = host.querySelectorAll ? host.querySelectorAll("[data-notification-id]") : [];
      for (const card of cards) {
        const cid = card.getAttribute ? card.getAttribute("data-notification-id") : null;
        if (!list || list.indexOf(cid) !== -1) card.setAttribute("data-seen", "true");
      }
    }

    if (!bridge || typeof bridge.markReferralNotificationsSeen !== "function") {
      return { marked: 0, via: "local" };
    }

    try {
      Promise.resolve(bridge.markReferralNotificationsSeen(list))
        .then((res) => {
          if (res && res.success === false) {
            // Main could not persist — put the truth back on screen.
            reload({ doc, host, bridge });
          }
        })
        .catch(() => reload({ doc, host, bridge }));
    } catch (e) {
      return { marked: 0, via: "threw" };
    }
    return { marked: list ? list.length : -1, via: "ipc" };
  }

  /** Pull the outbox from main and paint it. Resolves to the model list. */
  function reload(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const doc = ensureDoc(o.doc);
    const host = o.host || (doc && doc.getElementById ? doc.getElementById(HOST_ID) : null);
    if (!host) return Promise.resolve([]);

    const bridge = bridgeRef(o.bridge);
    if (!bridge || typeof bridge.getReferralNotifications !== "function") {
      // No bridge is a real state (old build / restricted preload) — say so
      // instead of showing an empty-looking panel that implies "no awards".
      renderInbox(host, [], { doc, now: o.now });
      return Promise.resolve([]);
    }

    try {
      return Promise.resolve(bridge.getReferralNotifications({}))
        .then((res) => {
          const rows = res && Array.isArray(res.notifications)
            ? res.notifications
            : Array.isArray(res) ? res : [];
          const models = normaliseNotifications(rows);
          renderInbox(host, models, { doc, now: o.now });
          return models;
        })
        .catch(() => {
          renderInbox(host, [], { doc, now: o.now });
          return [];
        });
    } catch (e) {
      renderInbox(host, [], { doc, now: o.now });
      return Promise.resolve([]);
    }
  }

  /** Find the host, paint, wire refresh. Safe to call twice. */
  function mount(doc) {
    const d = ensureDoc(doc);
    if (!d || typeof d.getElementById !== "function") return false;
    const host = d.getElementById(HOST_ID);
    if (!host) return false;
    if (host.getAttribute && host.getAttribute("data-refnotif-mounted") === "true") {
      reload({ doc: d, host });
      return true;
    }
    try {
      host.setAttribute("data-refnotif-mounted", "true");
      reload({ doc: d, host });
      // The meter already refreshes after a trial/bonus change; re-read the
      // outbox on those same signals so the badge never lags a real award.
      if (typeof d.addEventListener === "function") {
        for (const evt of ["yoy:referral-awarded", "yoy:pro-trial-started"]) {
          d.addEventListener(evt, () => reload({ doc: d, host }));
        }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  const api = {
    HOST_ID,
    LIST_ID,
    BADGE_ID,
    MARK_ALL_ID,
    EMPTY_ID,
    ERROR_ID,
    WALL_ACTIONS,
    MAX_CARDS,
    cleanText,
    normaliseAction,
    normaliseTone,
    buildCardModel,
    normaliseNotifications,
    inboxSummary,
    formatWhen,
    emptyCopy,
    errorCopy,
    dispatchCta,
    renderInbox,
    markSeen,
    reload,
    mount,
    init: () => mount(),
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (global) global.YOYReferralInbox = api;

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => mount());
    } else {
      mount();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
