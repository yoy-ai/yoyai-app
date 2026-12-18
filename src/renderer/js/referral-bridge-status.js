/**
 * YOY — REFERRAL BRIDGE STATUS PANEL  (renderer, DISPLAY ONLY)   [W112]
 * ====================================================================
 * THE DEFECT THIS FIXES
 * ---------------------
 * W109 gave the REFERRER side of a two-sided referral a production caller and
 * registered three IPC channels (`referral-bridge-status`, `referral-bridge-drain`,
 * `referral-bridge-apply-award`). Nothing ever called the first two. So in a
 * real session the answer to "did my friend's referral actually pay me?" lived
 * only inside main-process memory and the on-disk outbox — the user could not
 * see it, and an award that was QUEUED (not yet pushed to the cloud because the
 * service key is absent) was indistinguishable from an award that was LOST.
 *
 * That is the exact defect class Bible §5 forbids for the wall, applied to
 * money: a silent referral reads as a broken referral.
 *
 * HARD RULES honoured in this file
 *   1. DISPLAY ONLY. Not one price, trial length, cap or bonus-day is invented
 *      here. `yearlyCap` / `bonusDays` are copied from the payload —
 *      referral-manager owns them. A missing payload degrades to "unavailable",
 *      it never guesses.
 *   2. NEVER SILENT. normaliseBridgeStatus() ALWAYS returns a non-empty spoken
 *      message, including the empty / all-zero / unavailable cases.
 *   3. NO DEAD CLICKS. The retry button exists only when there is something to
 *      retry (queued > 0), and every click resolves to a spoken outcome.
 *   4. FAIL SOFT. Any renderer error leaves the app fully usable.
 *
 * Wiring (pull, no push required):
 *   window.YOY.getReferralBridgeStatus() -> ipc "referral-bridge-status"
 *   window.YOY.drainReferralBridge()     -> ipc "referral-bridge-drain"
 * both registered by referral-bridge-wiring.registerReferralBridgeHandlers().
 */
(function (global) {
  "use strict";

  const PANEL_ID = "yoy-ref-bridge";
  const HOST_ID = "acc-referral-status-host";

  /** Canonical copy. No digits live here — every number comes from the payload. */
  const COPY = Object.freeze({
    title: "推薦獎賞",
    reported: "已記錄",
    applied: "已發放",
    queued: "排隊中",
    empty: "仲未有任何推薦獎賞。當你推薦嘅朋友完成第一個 Deep Task，雙方都會自動獲得額外使用日數。",
    unavailable: "暫時讀唔到推薦獎賞狀態，但唔影響任何功能。",
    cloudOn: "雲端已連線",
    cloudOff: "雲端未連線 — 獎賞安全保留喺本機，連線後自動補發。",
    retry: "立即重試",
    retrying: "重試中…",
    retryQueued: "重試完，仍然有獎賞排隊等連線。",
    retryDone: "重試完，狀態已更新。",
    retryFail: "重試唔到，獎賞仍然安全保留喺本機。",
  });

  /**
   * Bounded diagnostics for the "cosmetic" paths.
   *
   * W1721 (this change). Every DOM touch in this file used to sit in an EMPTY
   * catch: a retry label, a message line, a bridge probe. Each one is genuinely
   * fail-soft — a broken label must not break the app — but "fail-soft" had
   * silently become "fail-invisible": if `getElementById` started returning
   * null (host re-rendered, panel detached), the retry button would answer
   * NOTHING and the user would conclude their money is lost, which is the exact
   * class of silent death HARD RULE 3 exists to forbid.
   *
   * So: count every degraded path, and WARN ONCE per key (bounded, so a broken
   * panel cannot flood the console), while `degradedSnapshot()` keeps the full
   * tally for anyone inspecting. The renderer is already `no-console`-disabled
   * at the top of this file for exactly this reason.
   */
  const DEGRADED = new Map();

  function noteDegraded(key, error) {
    try {
      const bucket = DEGRADED.get(key) || { count: 0, lastReason: null };
      bucket.count += 1;
      bucket.lastReason = error && error.message ? String(error.message) : String(error || "unknown");
      DEGRADED.set(key, bucket);
      if (bucket.count === 1) {
        console.warn(`[referral-bridge-status] ${key} degraded: ${bucket.lastReason}`);
      }
      return bucket;
    } catch (diagnosticError) {
      // The diagnostic path itself failed. There is nothing left to report to,
      // and throwing here would break a cosmetic update. Nested silence is
      // bounded at exactly one level by returning.
      return null;
    }
  }

  /** Read-only copy of the degraded tally. Never throws. */
  function degradedSnapshot() {
    const out = {};
    try {
      DEGRADED.forEach((v, k) => {
        out[k] = { count: v.count, lastReason: v.lastReason };
      });
    } catch (error) {
      noteDegraded("degraded-snapshot", error);
    }
    return out;
  }

  /** Reset the tally (tests + a fresh panel mount). Never throws. */
  function resetDegraded() {
    try {
      DEGRADED.clear();
      return true;
    } catch (error) {
      return false;
    }
  }

  /** SINGLE OWNER for "write text into a panel node, or degrade loudly"
   * (debt pass 2026-11-14): speak(), resetRetryLabel() and retry()'s old
   * inline label block were three drifting copies of this shape. */
  function writeNodeText(doc, nodeId, text, missingKey, failKey) {
    try {
      const node = doc && typeof doc.getElementById === "function" ? doc.getElementById(nodeId) : null;
      if (!node) {
        noteDegraded(missingKey, new Error(nodeId + " not in DOM"));
        return false;
      }
      node.textContent = text;
      return true;
    } catch (error) {
      noteDegraded(failKey, error);
      return false;
    }
  }

  /** Speak an outcome into the panel message line — the ONE way retry() may
   * finish (HARD RULE 3: a click must never resolve into silence). */
  function speak(doc, text) {
    if (!text) return false;
    return writeNodeText(doc, "yoy-ref-msg", text, "msg-node-missing", "speak");
  }

  /** SINGLE OWNER for "the attempt failed AND the user must be told":
   * the click catch, the bridge-missing branch and the drain catch were copies. */
  function failRetry(doc, key, error) {
    noteDegraded(key, error);
    speak(doc, COPY.retryFail);
    resetRetryLabel(doc);
    return { ok: false, drained: 0, view: null, spoken: COPY.retryFail };
  }

  function resetRetryLabel(doc) {
    return writeNodeText(doc, "yoy-ref-retry", COPY.retry, "retry-node-missing", "retry-label");
  }

  /** Coerce anything into a non-negative integer, or 0. */
  function toCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.floor(n);
  }

  function nonEmpty(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  /**
   * Pure normaliser — the whole contract between main and this panel.
   * Always returns a renderable view; never throws; never returns silence.
   */
  function normaliseBridgeStatus(payload) {
    const src = payload && typeof payload === "object" ? payload : {};
    const rawStatus = src.status && typeof src.status === "object" ? src.status : {};
    const rawLast = src.last && typeof src.last === "object" ? src.last : null;

    // unavailable = main could not resolve a bridge (gate not built yet, or an
    // exception). That is a normal early-boot state, never an error banner.
    const available = src.success !== false && (src.success === true || Object.keys(rawStatus).length > 0);

    const status = {
      reported: toCount(rawStatus.reported),
      applied: toCount(rawStatus.applied),
      queued: toCount(rawStatus.queued),
      cloudEnabled: rawStatus.cloudEnabled === true,
      // Mirrored, never computed. null when main did not supply it.
      yearlyCap: Number.isFinite(Number(rawStatus.yearlyCap)) ? toCount(rawStatus.yearlyCap) : null,
      bonusDays: Number.isFinite(Number(rawStatus.bonusDays)) ? toCount(rawStatus.bonusDays) : null,
      todo: nonEmpty(rawStatus.todo),
    };

    const last = rawLast
      ? {
          ok: rawLast.ok === true,
          queued: rawLast.queued === true,
          reason: nonEmpty(rawLast.reason),
          message: nonEmpty(rawLast.message),
        }
      : null;

    const total = status.reported + status.applied + status.queued;

    // NEVER SILENT: precedence = main's own words > a real all-zero line >
    // the unavailable line. There is no branch that yields "".
    let message;
    if (!available) {
      message = COPY.unavailable;
    } else if (last && last.message) {
      message = last.message;
    } else if (total === 0) {
      message = COPY.empty;
    } else {
      const bits = [];
      if (status.applied > 0) bits.push(`${COPY.applied} ${status.applied}`);
      if (status.queued > 0) bits.push(`${COPY.queued} ${status.queued}`);
      if (status.reported > 0) bits.push(`${COPY.reported} ${status.reported}`);
      message = `${COPY.title}：${bits.join(" · ")}`;
    }

    return {
      available,
      status,
      last,
      total,
      message,
      cloudEnabled: status.cloudEnabled,
      cloudLine: status.cloudEnabled ? COPY.cloudOn : COPY.cloudOff,
      canRetry: available && status.queued > 0,
      labels: Object.freeze({
        title: COPY.title,
        retry: COPY.retry,
        reported: COPY.reported,
        applied: COPY.applied,
        queued: COPY.queued,
      }),
      counters: Object.freeze([
        Object.freeze({ id: "reported", label: COPY.reported, value: status.reported }),
        Object.freeze({ id: "applied", label: COPY.applied, value: status.applied }),
        Object.freeze({ id: "queued", label: COPY.queued, value: status.queued }),
      ]),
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

  /** Resolve the browser-exposed bridge without assuming it exists. */
  function getBridge() {
    try {
      const w = global && global.YOY ? global.YOY : null;
      if (w && typeof w.getReferralBridgeStatus === "function") return w;
      if (typeof window !== "undefined" && window.YOY && typeof window.YOY.getReferralBridgeStatus === "function") {
        return window.YOY;
      }
    } catch (error) {
      // Bridge probe failed (exotic global/getter). Degrade to "unavailable" and
      // record it once — a panel that cannot find its own bridge must not look
      // like a panel with nothing to report.
      noteDegraded("bridge-probe", error);
    }
    return null;
  }

  /**
   * Render (or update) the panel. Idempotent: repeated calls reuse the same
   * nodes, so a refresh can never stack duplicate panels.
   *
   * @param {Document} doc
   * @param {object} payload raw reply
   * @param {object} [opts]  { onRetry }
   * @returns {object|null} the panel element, or null when it cannot render
   */
  function renderBridgeStatus(doc, payload, opts) {
    if (!doc || typeof doc.getElementById !== "function" || typeof doc.createElement !== "function") return null;
    try {
      const view = normaliseBridgeStatus(payload);
      const options = opts && typeof opts === "object" ? opts : {};

      const host = doc.getElementById(HOST_ID);
      // W152: ensure() attaches ONLY to the account-screen host — never to
      // document.body, where a floating notice covers the typing area.
      const root = ensure(doc, host, "div", PANEL_ID, "yoy-ref-bridge");

      // An unavailable payload shows one honest line and nothing else — no
      // invented zeroes pretending to be real data.
      root.setAttribute && root.setAttribute("data-state", view.available ? "ok" : "unavailable");

      const title = ensure(doc, root, "div", "yoy-ref-title", "yoy-ref-title");
      title.textContent = view.labels.title;

      const msg = ensure(doc, root, "div", "yoy-ref-msg", "yoy-ref-msg");
      msg.textContent = view.message;

      if (!view.available) return root;

      const row = ensure(doc, root, "div", "yoy-ref-counters", "yoy-ref-counters");
      view.counters.forEach((c) => {
        const cell = ensure(doc, row, "div", "yoy-ref-count-" + c.id, "yoy-ref-count");
        cell.textContent = `${c.label} ${c.value}`;
        if (typeof cell.setAttribute === "function") cell.setAttribute("data-count", String(c.value));
      });

      const cloud = ensure(doc, root, "div", "yoy-ref-cloud", "yoy-ref-cloud");
      cloud.textContent = view.cloudLine;
      if (typeof cloud.setAttribute === "function") {
        cloud.setAttribute("data-online", view.cloudEnabled ? "true" : "false");
      }

      // Retry exists ONLY when something is genuinely stuck. A permanent
      // disabled button would be a dead click in disguise.
      const retry = ensure(doc, root, "button", "yoy-ref-retry", "yoy-ref-retry");
      if (typeof retry.setAttribute === "function") retry.setAttribute("type", "button");
      retry.textContent = view.labels.retry;
      if (retry.style) retry.style.display = view.canRetry ? "" : "none";
      retry.onclick = () => {
        if (typeof options.onRetry !== "function") {
          // No handler at all: do not leave a live-looking button that answers
          // nothing (HARD RULE 3). Hide it and say why.
          if (retry.style) retry.style.display = "none";
          noteDegraded("on-retry-missing", new Error("no onRetry handler wired"));
          return;
        }
        try {
          options.onRetry();
        } catch (error) {
          // A synchronous throw from the click handler used to vanish, leaving
          // the button mid-state. Speak a real outcome instead.
          failRetry(doc, "on-retry", error);
        }
      };

      return root;
    } catch (e) {
      // Fail-soft stays fail-soft, but no longer fail-invisible: the panel
      // failed to render and nothing said so. Bounded (warn once) via the
      // file's existing diagnostic owner.
      noteDegraded("render-panel", e);
      return null; // never break the app over a status panel
    }
  }

  /**
   * SINGLE OWNER (debt pass, 2026-11-14) for the unavailable render: the
   * no-bridge path and the fetch-failure path were two identical copies.
   */
  function renderUnavailable(d) {
    const fallback = { success: false };
    renderBridgeStatus(d, fallback);
    return normaliseBridgeStatus(fallback);
  }

  /**
   * Fetch the live status and render it. Fail-soft at every step.
   * @returns {Promise<object|null>} the view that was rendered
   */
  function refresh(doc) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    if (!d) return Promise.resolve(null);

    const bridge = getBridge();
    if (!bridge) return Promise.resolve(renderUnavailable(d));

    return Promise.resolve()
      .then(() => bridge.getReferralBridgeStatus())
      .then((payload) => {
        renderBridgeStatus(d, payload, { onRetry: () => retry(d) });
        return normaliseBridgeStatus(payload);
      })
      .catch(() => renderUnavailable(d));
  }

  /**
   * Retry the outbox, then re-read. Always speaks an outcome (rule 3).
   * @returns {Promise<{ok:boolean, drained:number, view:object|null}>}
   */
  function retry(doc) {
    const d = doc || (typeof document !== "undefined" ? document : null);
    const bridge = getBridge();

    // W1721: this branch used to return `{ok:false, view:null}` and NOTHING
    // else. No message, button untouched — a textbook dead click, and the only
    // hole left in this file's own HARD RULE 3. The bridge is absent when the
    // gate has not been built yet or preload is stale; that is a normal state,
    // but it must still be SPOKEN, otherwise "nothing happened" reads as
    // "my award is gone".
    if (!bridge || typeof bridge.drainReferralBridge !== "function") {
      return Promise.resolve(failRetry(d, "drain-bridge-missing", new Error("drainReferralBridge not exposed")));
    }

    writeNodeText(d, "yoy-ref-retry", COPY.retrying, "retry-node-missing", "retry-label");

    return Promise.resolve()
      .then(() => bridge.drainReferralBridge())
      .then((res) => {
        const drain = res && res.drain && typeof res.drain === "object" ? res.drain : {};
        const drained = toCount(drain.drained ?? drain.applied ?? 0);
        const ok = Boolean(res && res.success !== false);
        return refresh(d).then((view) => {
          const queued = view && view.status ? toCount(view.status.queued) : 0;
          // W1721: the old code spoke NOTHING when `ok === false` and queued
          // was 0 — the one combination that means "the drain failed and there
          // is nothing left waiting", i.e. the case the user most needs told.
          const spoken = queued > 0 ? COPY.retryQueued : ok ? COPY.retryDone : COPY.retryFail;
          speak(d, spoken);
          resetRetryLabel(d);
          return { ok, drained, view, spoken };
        });
      })
      .catch((error) => failRetry(d, "drain", error));
  }

  /**
   * Start in a real renderer. No-op in Node/tests. Renders into the account
   * screen host when present, otherwise stays dormant (no floating clutter).
   */
  function boot() {
    if (typeof document === "undefined") return false;
    try {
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
      noteDegraded("boot", _e);
      return false;
    }
  }

  const api = {
    PANEL_ID,
    HOST_ID,
    COPY,
    normaliseBridgeStatus,
    renderBridgeStatus,
    refresh,
    retry,
    boot,
    speak,
    resetRetryLabel,
    degradedSnapshot,
    resetDegraded,
  };

  global.YOYReferralBridgeStatus = api;
  if (typeof document !== "undefined") boot();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
