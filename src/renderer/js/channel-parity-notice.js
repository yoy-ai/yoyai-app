/**
 * [P3-87 2026-10-29] Channel-parity notices.
 *
 * Boss: "點解 chatroom 唔見佢哋彈出嚟但係淨係 Telegram 彈出嚟" — progress
 * checkpoints were Telegram-only, so the desktop chatroom silently missed
 * information the phone got. Registered here (own file — pinned-geometry files
 * stay byte-identical) and rendered as an ephemeral toast: visible in the
 * chatroom, zero history / AI-context cost.
 */
(function () {
  "use strict";
  function _register() {
    if (!window.YOY || typeof window.YOY.onSystemNotice !== "function") return false;
    window.YOY.onSystemNotice(function (data) {
      try {
        var text = data && data.text ? String(data.text) : "";
        if (!text) return;

        // [P1 governor] A parity notice is an ATTENTION surface. It yields when
        // something bigger owns the screen — but the information is NEVER
        // dropped (Launch Bible §5): it falls back into the chat log.
        var gov = window.YOYNotificationGovernor;
        if (gov && typeof gov.request === "function" && gov.request("channel-parity-notice").granted === false) {
          if (typeof log === "function") log("notice: " + text);
          return;
        }

        // Release is scheduled on EVERY granted path — including the no-showToast
        // fallback — otherwise the attention slot leaks and every later parity
        // notice is denied forever ("tier-occupied"). Toast fades in ~3s; 6s is safe.
        if (gov && typeof gov.release === "function") {
          setTimeout(function () {
            gov.release("channel-parity-notice");
          }, 6000);
        }
        if (typeof showToast === "function") showToast(text, "info");
        else if (typeof log === "function") log("notice: " + text);
      } catch (e) {
        console.warn("[channel-parity] notice render failed:", e && e.message ? e.message : e);
      }
    });
    if (typeof log === "function") log("Registered system-notice listener (channel parity)");
    return true;
  }
  if (!_register()) {
    document.addEventListener("DOMContentLoaded", function () {
      _register();
    });
  }
})();
