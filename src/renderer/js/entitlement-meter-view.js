/* entitlement-meter-view.js - AME u301 seam-2 (Boss speed lane)
 * Byte-verbatim home of the entitlement-meter view helpers: the cap-notice
 * panel family, the clipboard / node helpers it shares, the direction stamp
 * and the Notice-Centre host resolver. Nothing inside the lifted bodies was
 * edited - every host-owned value arrives through install(deps).
 * Loaded BEFORE entitlement-meter.js so install() exists when the host runs.
 */
(function (root) {
  "use strict";

  function install(deps) {
    // biome-ignore format: r216 G3.dep pins assert each injected dependency on
    // its own line. Biome's 120-col lineWidth would collapse this destructuring
    // to one line and silently break 8 pins (seen in 35bfa559f: 89/9 red).
    const {
      T,
      toCount,
      normaliseCapNotice,
      ensureDoc,
      bridgeRef,
      CAP_ID,
      global,
    } = deps || {};
    /**
     * W153 (Boss directive 2026-10-21): notices must NEVER pop up over the chat
     * typing area. `.yoy-dt-panel` is `position: fixed` (viewport-relative, so
     * re-parenting alone changes nothing) — we return the Notice Centre host and
     * notice-centre.css neutralises the fixed positioning once the panel lives
     * there. No host == nowhere to show this; we fail soft rather than pin it
     * over the input.
     */
    function resolveNoticeHost(d) {
      // No try/catch on purpose: YOYNoticeCentre.host() is already fail-soft
      // internally and the getElementById branch is typeof-guarded, so a catch
      // here could only ever swallow a real bug (W50 silent-catch ratchet).
      if (global && global.YOYNoticeCentre && typeof global.YOYNoticeCentre.host === "function") {
        const h = global.YOYNoticeCentre.host(d);
        if (h) return h;
      }
      return d && typeof d.getElementById === "function" ? d.getElementById("acc-notice-centre-host") : null;
    }

    /**
     * Text direction (W140).
     *
     * Arabic is the only RTL locale YOY ships. Without a mirrored container the
     * Arabic wall renders its number pill, its option list and every mixed
     * Arabic+digit run (3/5, +14) in the wrong visual order — legible to someone
     * who cannot read Arabic, broken to the exact reader it was translated for.
     *
     * DISPLAY ONLY: sets dir and nothing else. No copy, no pricing, no quota.
     */
    function applyDirection(el) {
      try {
        if (!el || typeof el.setAttribute !== "function") return;
        const m = global && global.YOY_PRICING_I18N;
        const rtl = !!(m && typeof m.isRTL === "function" && m.isRTL());
        el.setAttribute("dir", rtl ? "rtl" : "ltr");
        el.setAttribute("data-dir", rtl ? "rtl" : "ltr");
      } catch (e) {
        /* non-fatal: direction is polish — never a reason to fail a render */
      }
    }

    /**
     * Copy text using whichever clipboard API this build exposes. W89 called
     * bridge.copyToClipboard(), which preload does NOT provide (it exposes
     * setClipboard) — so choice (c) silently copied nothing.
     */
    function copyText(text) {
      const b = bridgeRef();
      if (!b || typeof text !== "string" || !text) return Promise.resolve(false);
      const fn =
        typeof b.setClipboard === "function"
          ? b.setClipboard
          : typeof b.copyToClipboard === "function"
            ? b.copyToClipboard
            : null;
      if (!fn) return Promise.resolve(false);
      try {
        return Promise.resolve(fn.call(b, text))
          .then(() => true)
          .catch(() => false);
      } catch (e) {
        return Promise.resolve(false);
      }
    }

    function removeNode(doc, id) {
      const d = ensureDoc(doc);
      if (!d || typeof d.getElementById !== "function") return;
      const el = d.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }

    const dismissedCaps = Object.create(null);
    let lastCapKey = null;

    /** Call one preload bridge function by name. Never throws, never rejects. */
    function bridgeCall(name) {
      const args = Array.prototype.slice.call(arguments, 1);
      const b = bridgeRef();
      if (!b || typeof b[name] !== "function") return Promise.resolve(null);
      try {
        return Promise.resolve(b[name].apply(b, args)).catch(() => null);
      } catch (e) {
        return Promise.resolve(null);
      }
    }

    /** Stable identity for one cap event, so a repaint cannot re-pop the panel. */
    function capKey(notice) {
      if (!notice) return "";
      if (notice.taskKey) return notice.taskKey;
      return notice.at !== null ? `at:${notice.at}` : "";
    }

    /** Bible §4: a failed/capped task auto-refunds. This is the user's handle. */
    function refundCappedTask(taskKey) {
      const key = typeof taskKey === "string" ? taskKey : "";
      return bridgeCall("refundCappedEntitlementTask", key).then((res) => {
        const refunded = toCount(res && res.refunded);
        return {
          ok: !!(res && res.success !== false && refunded !== null),
          refunded: refunded === null ? 0 : refunded,
          used: toCount(res && res.used),
          reason: (res && res.reason) || null,
        };
      });
    }

    /** Clears the gate's pending cap notice so the pill stops saying it. */
    function ackCapNotice() {
      return bridgeCall("ackEntitlementCapNotice").then((res) => {
        const acked = toCount(res && res.acknowledged);
        return {
          ok: !!(res && res.success !== false),
          acknowledged: acked === null ? 0 : acked,
        };
      });
    }

    function removeCapPanel(doc) {
      // [P1 governor] free the blocking slot when the panel leaves.
      if (root && root.YOYNotificationGovernor) root.YOYNotificationGovernor.release("deep-task-cap");
      removeNode(ensureDoc(doc), CAP_ID);
    }

    /** Never blank: the panel always says what happened, even with no payload. */
    function capHeadline(notice) {
      if (notice && notice.message) return notice.message;
      return "20 分鐘上限已停咗呢個 Deep Task。";
    }

    function capSubline(notice) {
      if (notice && notice.refunded) {
        return "呢個 task 嘅 1 個 Deep Task 已經自動退回。";
      }
      if (notice && notice.refundable) {
        return "呢個 task 未完成 — 你可以即刻退回嗰 1 個 Deep Task。";
      }
      return "呢個 task 未完成。傾偈永遠免費。";
    }

    /**
     * Paint the cap panel. Idempotent (remove-then-append), textContent only,
     * and every button is a real path: refund or acknowledge.
     */
    function showCapPanel(notice, doc) {
      const d = ensureDoc(doc);
      const n = normaliseCapNotice(notice);
      const out = { shown: false, refundable: !!(n && n.refundable), asked: false };
      if (!d || !d.body || !n) return out;
      const dismissedKey = capKey(n);
      if (dismissedKey && dismissedCaps[dismissedKey]) return out;
      // [P1 governor] cap panel is blocking; the wall (priority 100) outranks it.
      if (root && root.YOYNotificationGovernor) {
        const gov = root.YOYNotificationGovernor;
        gov.register("deep-task-cap", { hide: () => removeCapPanel(d) });
        if (gov.request("deep-task-cap").granted === false) return out;
      }
      try {
        removeCapPanel(d);
        const box = d.createElement("div");
        box.id = CAP_ID;
        box.className = "yoy-dt-panel yoy-dt-cap";
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", capHeadline(n));

        const title = d.createElement("h2");
        title.className = "yoy-dt-panel-title";
        title.textContent = capHeadline(n);
        box.appendChild(title);

        const sub = d.createElement("p");
        sub.className = "yoy-dt-panel-note";
        sub.textContent = capSubline(n);
        box.appendChild(sub);

        if (n.refundable && !n.refunded) {
          const refund = d.createElement("button");
          refund.type = "button";
          refund.className = "yoy-dt-panel-primary yoy-dt-cap-refund";
          refund.textContent = "退回呢個 Deep Task";
          refund.addEventListener("click", () => {
            out.asked = true;
            refundCappedTask(n.taskKey).then((r) => {
              const msg = d.getElementById(`${CAP_ID}-result`);
              if (msg) {
                msg.textContent =
                  r.refunded > 0
                    ? "已退回 1 個 Deep Task，今日嘅額度已經還原。"
                    : "退款未成功，但唔會扣你多一次 — 撳「知道喇」我幫你查。";
              }
              removeNode(d, `${CAP_ID}-refund`);
            });
          });
          refund.id = `${CAP_ID}-refund`;
          box.appendChild(refund);

          const result = d.createElement("p");
          result.id = `${CAP_ID}-result`;
          result.className = "yoy-dt-panel-result";
          result.textContent = "";
          box.appendChild(result);
        }

        const close = d.createElement("button");
        close.type = "button";
        close.className = "yoy-dt-panel-close";
        close.textContent = "知道喇";
        close.addEventListener("click", () => {
          const key = capKey(n);
          if (key) dismissedCaps[key] = true;
          lastCapKey = null;
          removeCapPanel(d);
          ackCapNotice();
        });
        box.appendChild(close);

        const __noticeHost = resolveNoticeHost(d);
        if (__noticeHost) {
          __noticeHost.appendChild(box);
        } else {
          // W153: no Notice Centre host mounted. Still paint — a dead click on
          // the revenue path reads as a broken app (Bible §5) — but tag it
          // inline so CSS can never pin it over the chat input.
          if (!d.body) {
            out.shown = false;
            return out;
          }
          box.className = box.className + " yoy-dt-panel--inline";
          d.body.appendChild(box);
        }
        out.shown = true;
      } catch (e) {
        /* non-fatal: a panel must never break the app (cap panel view) */
      }
      return out;
    }

    /** Keep the panel in sync with whatever the gate last pushed. */
    function syncCapPanel(notice, doc) {
      const n = normaliseCapNotice(notice);
      if (!n) {
        lastCapKey = null;
        removeCapPanel(doc);
        return { shown: false, refundable: false, asked: false };
      }
      const key = capKey(n);
      if (key && key === lastCapKey) {
        return { shown: true, reused: true, refundable: n.refundable };
      }
      lastCapKey = key;
      return showCapPanel(n, doc);
    }

    return {
      copyText,
      removeNode,
      bridgeCall,
      capKey,
      refundCappedTask,
      ackCapNotice,
      removeCapPanel,
      capHeadline,
      capSubline,
      showCapPanel,
      syncCapPanel,
      applyDirection,
      resolveNoticeHost,
    };
  }

  const api = { install };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.YOY_ENTITLEMENT_METER_VIEW = api;
})(typeof window !== "undefined" ? window : globalThis);
