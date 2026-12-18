/**
 * Hamburger Menu — status indicator CSS (extracted from hamburger-menu.js, AME L2 knife).
 *
 * ZERO BEHAVIOUR CHANGE: the injection body below is byte-identical to the
 * pre-cut host blob. It is a standalone classic-script family with no exports.
 * Load contract: this file loads immediately after hamburger-menu.js.
 */
(function () {
  "use strict";

  // ── Inject CSS (status indicator animations — same visual language as TopicSidebar) ──
  (function _injectCSS() {
    if (document.getElementById("hm-menu-css")) return;
    const st = document.createElement("style");
    st.id = "hm-menu-css";
    st.textContent = `
      /* Streaming wave — signature ai-bar equalizer (matches chatroom thinking + TopicSidebar) */
      .hm-topic-status { flex-shrink:0; width:8px; height:8px; margin-left:4px; }
      .hm-topic-status.streaming {
        width:20px; height:14px; display:inline-flex; align-items:flex-end; gap:2px;
        background:transparent;
      }
      .hm-topic-status.streaming i {
        display:inline-block; width:3px; border-radius:2px; background:#3b82f6;
        animation:hm-aiwave 1.05s ease-in-out infinite;
      }
      .hm-topic-status.streaming i:nth-child(1){ height:9px; animation-delay:0s; }
      .hm-topic-status.streaming i:nth-child(2){ height:14px; animation-delay:.18s; }
      .hm-topic-status.streaming i:nth-child(3){ height:11px; animation-delay:.36s; }
      @keyframes hm-aiwave {
        0%,100% { transform:scaleY(.45); }
        50%     { transform:scaleY(1); }
      }
      /* Response ready, unread — green dot (Boss spec: clear signal to come look) */
      .hm-topic-status.result-pending {
        width:9px; height:9px; border-radius:50%;
        background:#10b981;
        box-shadow:0 0 0 0 rgba(16,185,129,.5);
        animation:hm-pulse 1.6s ease-out infinite;
      }
      @keyframes hm-pulse {
        0%   { box-shadow:0 0 0 0 rgba(16,185,129,.5); }
        70%  { box-shadow:0 0 0 7px rgba(16,185,129,0); }
        100% { box-shadow:0 0 0 0 rgba(16,185,129,0); }
      }
      /* idle / read → nothing (no CSS needed — transparent default) */
    `;
    (document.head || document.documentElement).appendChild(st);
  })();

})();
