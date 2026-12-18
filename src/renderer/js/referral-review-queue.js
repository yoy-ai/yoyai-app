"use strict";

/**
 * YOY — Referral Review Queue (W131)
 *
 * Launch Bible §6 says a suspicious attribution is "held for MANUAL REVIEW".
 * Here is the defect W131 fixes, in one sentence:
 *
 *     The hold existed. The review did not.
 *
 * `referral-manager.recordFriendCompletion()` has always guarded the same-IP
 * rule by pushing a row into `state.blocked` with reason "same_ip_review" and
 * returning `{ awarded:false, reason:"manual_review" }`. `referral-notifier`
 * then showed the referrer these exact words:
 *
 *     "呢個推薦需要人手審核，我哋會盡快處理。你嘅獎賞唔會消失。"
 *     ("A human will review this soon. Your reward will not disappear.")
 *
 * But NOTHING read `state.blocked` — no list API, no resolve API, no IPC, no
 * UI. The reward DID disappear, permanently, and the sentence above was a
 * promise the product had no mechanism to keep. That is the same class of lie
 * as W124 (card written, never shown) and W125 (milestone stamped "已發放"),
 * and the exact silence Bible §9.1 forbids.
 *
 * W131 adds the missing half: `listBlocked()` + `resolveBlocked()` in the
 * manager, `getReferralReviewQueue()` / `resolveReferralReview()` on the gate,
 * two IPC channels, two preload bridges — and this panel, which lets a human
 * (the user, or support on their machine) actually release or dismiss a hold.
 *
 * Rules this file obeys, without exception:
 *
 *   1. DISPLAY ONLY. No price, day-count or reward is computed here. An
 *      approved award is paid by referral-manager through the SAME
 *      `_grantAward()` path a live award uses — so approving can never pay a
 *      different amount than the normal flow.
 *   2. NEVER SILENT. Empty is a state, not a blank panel: it explains WHY a
 *      referral can be held, so the user understands the rule instead of
 *      suspecting a bug. Render failure says so instead of vanishing.
 *   3. NO DEAD CLICKS. Approve/Deny report their real outcome (approved,
 *      denied, already_resolved, yearly_cap, unavailable). A refused action
 *      still prints a sentence.
 *   4. XSS-SAFE. textContent only — these rows carry friend codes.
 *   5. FAIL SOFT. Any error leaves the app usable; the section hides rather
 *      than half-painting.
 *
 * Copy stays Traditional Chinese (Cantonese) like the wall, notifier and nudge.
 * Comments and logs stay English like the rest of src/.
 */
(function (global) {
  "use strict";

  // ── DOM contract (stable ids; tests rely on them) ────────────────────────
  const HOST_ID = "acc-referral-review-host";
  const LIST_ID = "acc-referral-review-list";
  const EMPTY_ID = "acc-referral-review-empty";
  const ERROR_ID = "acc-referral-review-error";
  const BADGE_ID = "acc-referral-review-badge";

  /** Never paint an unbounded list on a settings panel. */
  const MAX_ROWS = 12;

  const DECISIONS = Object.freeze(["approve", "deny"]);

  /**
   * Why a row is here, in the user's language. No "unknown" hole: an
   * unrecognised reason still speaks, because a silent row is a bug report.
   */
  const REASON_COPY = Object.freeze({
    same_ip_review:
      "同日同一網絡已經有幾次推薦。呢個唔代表有問題,只係我哋想確認一下。",
    same_machine: "同一個機器嘅推薦唔計數。",
    yearly_cap: "今年推薦上限（6 個）已經用滿,下年一月會重新計算。",
    self_referral: "唔可以用自己嘅推薦碼。",
    already_awarded: "呢個推薦已經發放過,唔會重複。",
  });

  function cleanText(value) {
    if (value === null || value === undefined) return "";
    return String(value).replace(/\s+/g, " ").trim();
  }

  function reasonLabel(reason) {
    const key = cleanText(reason);
    if (REASON_COPY[key]) return REASON_COPY[key];
    return `推薦需要人手確認（${key || "原因未明"}）。獎賞仍然記錄住,唔會消失。`;
  }

  /**
   * Relative time that can never render "Invalid Date" (the inbox had this
   * bug class; it reads as a broken product).
   */
  function formatWhen(value, now) {
    // `new Date(null)` is epoch 0, not NaN — a missing timestamp would render
    // as "57 年前" and look absurd. Treat empty as unknown.
    if (value === null || value === undefined || cleanText(value) === "") return "時間未明";
    const ts = new Date(value).getTime();
    if (!Number.isFinite(ts)) return "時間未明";
    const at = Number.isFinite(now) ? now : Date.now();
    const diff = at - ts;
    if (diff < 0) return "剛剛";
    const min = Math.floor(diff / 60000);
    if (min < 1) return "剛剛";
    if (min < 60) return `${min} 分鐘前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小時前`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day} 日前`;
    const month = Math.floor(day / 30);
    if (month < 12) return `${month} 個月前`;
    return `${Math.floor(month / 12)} 年前`;
  }

  /** One queue row → the only shape the DOM layer is allowed to see. */
  function buildRowModel(entry, now) {
    const row = entry && typeof entry === "object" ? entry : {};
    const decision = cleanText(row.decision);
    const resolved = row.resolved === true || Boolean(row.resolvedAt);
    return {
      id: cleanText(row.id) || `${cleanText(row.friendCode)}@${cleanText(row.at)}`,
      friendCode: cleanText(row.friendCode) || "朋友",
      reason: cleanText(row.reason) || "unknown",
      reasonLabel: reasonLabel(row.reason),
      when: formatWhen(row.at, now),
      resolved,
      decision: DECISIONS.includes(decision) ? decision : null,
      statusLabel: resolved
        ? decision === "approved"
          ? "已發放"
          : decision === "denied"
            ? "已拒絕"
            : "已處理"
        : "待審核",
    };
  }

  function normaliseQueue(payload, now) {
    const rows = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.queue)
        ? payload.queue
        : [];
    return rows
      .filter((r) => r && typeof r === "object")
      .slice(0, MAX_ROWS)
      .map((r) => buildRowModel(r, now));
  }

  /** Nothing held is good news — say so, and teach the rule while we're here. */
  function emptyCopy() {
    return {
      title: "冇推薦需要審核",
      body:
        "有人用你嘅連結加入並完成第一個 Deep Task,獎賞會自動發放。" +
        "只有同一日同一網絡出現多次推薦時,我哋先會停低確認一下。",
    };
  }

  function errorCopy(reason) {
    const key = cleanText(reason) || "unavailable";
    return {
      title: "睇唔到推薦審核狀態",
      body: `推薦獎賞記錄仍然安全,只係暫時讀唔到（${key}）。你嘅獎賞冇消失。`,
    };
  }

  /** Honest sentence for whatever the main process actually decided. */
  function resolveMessage(result) {
    const r = result && typeof result === "object" ? result : {};
    if (r.resolved === true && r.decision === "approved") {
      return `已發放,多謝你確認。（+${Number(r.days) || 0} 日）`;
    }
    if (r.resolved === true && r.decision === "denied") {
      return "已標記為不發放,記錄保留作審計。";
    }
    const reason = cleanText(r.reason) || "unknown";
    if (reason === "already_resolved") return "呢個推薦已經處理過,唔會重複。";
    if (reason === "yearly_cap") return REASON_COPY.yearly_cap;
    if (reason === "already_awarded") return REASON_COPY.already_awarded;
    if (reason === "same_machine" || reason === "self_referral") return reasonLabel(reason);
    if (reason === "unavailable") return "推薦系統暫時未接上,獎賞記錄冇丟失,遲啲再試。";
    if (reason === "not_found") return "搵唔到呢一筆推薦記錄,可能已經處理咗。";
    return `未能處理（${reason}）,獎賞記錄仍然保留。`;
  }

  function bridge() {
    const yoy = global && global.YOY ? global.YOY : null;
    return yoy && typeof yoy.getReferralReviewQueue === "function" ? yoy : null;
  }

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /**
   * Paint the queue. Idempotent: re-rendering rebuilds the list from scratch,
   * so a badge can never disagree with the rows (the exact bug W124's inbox
   * re-render guarantee was written to prevent).
   */
  function renderQueue(doc, host, model) {
    if (!doc || !host) return { painted: 0 };
    const rows = Array.isArray(model) ? model : [];

    const list = host.querySelector(`#${LIST_ID}`) || el(doc, "div", "yoy-rq-list");
    list.id = LIST_ID;
    while (list.firstChild) list.removeChild(list.firstChild);

    const empty = host.querySelector(`#${EMPTY_ID}`) || el(doc, "div", "yoy-rq-empty");
    empty.id = EMPTY_ID;
    while (empty.firstChild) empty.removeChild(empty.firstChild);

    const badge = host.querySelector(`#${BADGE_ID}`) || el(doc, "span", "yoy-rq-badge");
    badge.id = BADGE_ID;

    const pending = rows.filter((r) => r.resolved !== true).length;
    badge.textContent = pending > 0 ? `${pending}` : "";
    badge.hidden = pending === 0;
    if (pending > 0) badge.setAttribute("aria-label", `${pending} 個推薦等審核`);
    else badge.removeAttribute("aria-label");

    if (rows.length === 0) {
      const copy = emptyCopy();
      empty.appendChild(el(doc, "strong", "yoy-rq-empty-title", copy.title));
      empty.appendChild(el(doc, "p", "yoy-rq-empty-body", copy.body));
      empty.hidden = false;
      list.hidden = true;
    } else {
      empty.hidden = true;
      list.hidden = false;
      for (const row of rows) {
        const item = el(doc, "div", "yoy-rq-row");
        item.setAttribute("data-referral-review-id", row.id);
        item.setAttribute("data-referral-review-state", row.resolved ? "resolved" : "pending");

        item.appendChild(el(doc, "div", "yoy-rq-row-head", row.friendCode));
        item.appendChild(el(doc, "div", "yoy-rq-row-reason", row.reasonLabel));
        item.appendChild(
          el(doc, "div", "yoy-rq-row-meta", `${row.when} · ${row.statusLabel}`)
        );

        if (row.resolved !== true) {
          const actions = el(doc, "div", "yoy-rq-row-actions");
          const approve = el(doc, "button", "yoy-rq-btn yoy-rq-approve", "確認發放");
          approve.type = "button";
          approve.setAttribute("data-referral-review-action", "approve");
          approve.setAttribute("data-referral-review-id", row.id);

          const deny = el(doc, "button", "yoy-rq-btn yoy-rq-deny", "唔發放");
          deny.type = "button";
          deny.setAttribute("data-referral-review-action", "deny");
          deny.setAttribute("data-referral-review-id", row.id);

          actions.appendChild(approve);
          actions.appendChild(deny);
          item.appendChild(actions);
        }

        list.appendChild(item);
      }
    }

    if (!list.parentNode) host.appendChild(list);
    if (!empty.parentNode) host.appendChild(empty);
    if (!badge.parentNode) host.appendChild(badge);

    const error = host.querySelector(`#${ERROR_ID}`);
    if (error && !error.textContent) error.hidden = true;

    return { painted: rows.length, pending };
  }

  function paintError(doc, host, reason) {
    if (!doc || !host) return;
    const copy = errorCopy(reason);
    let node = host.querySelector(`#${ERROR_ID}`);
    if (!node) {
      node = el(doc, "div", "yoy-rq-error");
      node.id = ERROR_ID;
      host.appendChild(node);
    }
    while (node.firstChild) node.removeChild(node.firstChild);
    node.appendChild(el(doc, "strong", "yoy-rq-error-title", copy.title));
    node.appendChild(el(doc, "p", "yoy-rq-error-body", copy.body));
    node.hidden = false;
  }

  function paintNote(doc, host, message) {
    if (!doc || !host) return;
    let node = host.querySelector(`#${ERROR_ID}`);
    if (!node) {
      node = el(doc, "div", "yoy-rq-error");
      node.id = ERROR_ID;
      host.appendChild(node);
    }
    while (node.firstChild) node.removeChild(node.firstChild);
    node.appendChild(el(doc, "p", "yoy-rq-error-body", cleanText(message)));
    node.hidden = false;
  }

  let _lastModel = [];

  /** Load the queue and paint it. Never throws. */
  async function reload(opts = {}) {
    const doc = opts.doc || (typeof document !== "undefined" ? document : null);
    const host = opts.host || (doc ? doc.getElementById(HOST_ID) : null);
    if (!doc || !host) return { mounted: false, painted: 0 };

    const api = bridge();
    if (!api) {
      paintError(doc, host, "unavailable");
      return { mounted: true, painted: 0, reason: "unavailable" };
    }

    try {
      const payload = await api.getReferralReviewQueue({});
      if (payload && payload.success === false) {
        paintError(doc, host, payload.reason || "unavailable");
        return { mounted: true, painted: 0, reason: payload.reason || "unavailable" };
      }
      const model = normaliseQueue(payload, Date.now());
      _lastModel = model;
      const painted = renderQueue(doc, host, model);
      return { mounted: true, ...painted };
    } catch (e) {
      paintError(doc, host, e && e.message ? e.message : "error");
      return { mounted: true, painted: 0, reason: "error" };
    }
  }

  /**
   * Release or dismiss one held award. Reports the real outcome — never a
   * silent no-op.
   */
  async function resolve(id, decision, opts = {}) {
    const doc = opts.doc || (typeof document !== "undefined" ? document : null);
    const host = opts.host || (doc ? doc.getElementById(HOST_ID) : null);
    const choice = DECISIONS.includes(decision) ? decision : null;
    if (!choice) return { ok: false, message: "未知動作,獎賞記錄冇變。" };

    const api = bridge();
    if (!api || typeof api.resolveReferralReview !== "function") {
      const message = "推薦系統暫時未接上,獎賞記錄冇丟失。";
      if (doc && host) paintNote(doc, host, message);
      return { ok: false, message };
    }

    try {
      const result = await api.resolveReferralReview({ id, decision: choice });
      const message = resolveMessage(result);
      if (doc && host) paintNote(doc, host, message);
      // Re-read from the ledger: the row's new state comes from main, not
      // from an optimistic guess in the renderer.
      await reload({ doc, host });
      return {
        ok: Boolean(result && result.resolved === true),
        decision: (result && result.decision) || null,
        reason: (result && result.reason) || null,
        message,
      };
    } catch (e) {
      const message = `未能處理（${e && e.message ? e.message : "error"}）,獎賞記錄仍然保留。`;
      if (doc && host) paintNote(doc, host, message);
      return { ok: false, message };
    }
  }

  /** Mount onto the account panel. Safe to call more than once. */
  function mount(opts = {}) {
    const doc = opts.doc || (typeof document !== "undefined" ? document : null);
    if (!doc) return { mounted: false };
    const host = opts.host || doc.getElementById(HOST_ID);
    if (!host) return { mounted: false };
    if (host.getAttribute("data-yoy-rq-bound") !== "1") {
      host.setAttribute("data-yoy-rq-bound", "1");
      host.addEventListener("click", (ev) => {
        const btn = ev.target && ev.target.closest
          ? ev.target.closest("[data-referral-review-action]")
          : null;
        if (!btn) return;
        ev.preventDefault();
        const action = btn.getAttribute("data-referral-review-action");
        const id = btn.getAttribute("data-referral-review-id");
        btn.disabled = true;
        Promise.resolve(resolve(id, action, { doc, host })).finally(() => {
          btn.disabled = false;
        });
      });
    }
    return Promise.resolve(reload({ doc, host })).then(
      (r) => ({ mounted: true, ...r }),
      () => ({ mounted: true, painted: 0, reason: "error" })
    );
  }

  function lastModel() {
    return _lastModel.slice();
  }

  const api = {
    HOST_ID,
    LIST_ID,
    EMPTY_ID,
    ERROR_ID,
    BADGE_ID,
    MAX_ROWS,
    DECISIONS,
    REASON_COPY,
    cleanText,
    reasonLabel,
    formatWhen,
    buildRowModel,
    normaliseQueue,
    emptyCopy,
    errorCopy,
    resolveMessage,
    renderQueue,
    reload,
    resolve,
    mount,
    lastModel,
    init: () => mount(),
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (global) global.YOYReferralReviewQueue = api;

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => mount());
    } else {
      mount();
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
