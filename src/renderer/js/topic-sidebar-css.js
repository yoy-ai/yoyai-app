// topic-sidebar-css.js — CSS injection family pack for TopicSidebar (AME Cycle 645)
// Byte-verbatim extraction of topic-sidebar.js L34-L458 (_injectCSS, 425L) from commit 0f70e010b.
// Loaded via <script defer> immediately BEFORE topic-sidebar.js; head composes the full
// object literal via spread — `this` binds to the composite at call time, so _cssInjected
// state field (kept in topic-sidebar.js) is untouched. Zone sha256:
// 045d251c4f40f6e34dd1828920f8bf2df4dff902dab0e9974f12cc6a88cc16d4
// W1111: bounded, redaction-safe degraded trail for the sidebar CSS pack.
// Never throws (observability must not break rendering); one line per code,
// max 10 codes per process; only err.code/err.name is reported (never message).
var _yoySidebarCssDegradedSeen = Object.create(null);
var _yoySidebarCssDegradedCount = 0;
var _YOY_SIDEBAR_CSS_DEGRADED_CAP = 10;
var _yoySidebarCssDegraded = {
  log: function (code, err) {
    if (_yoySidebarCssDegradedCount >= _YOY_SIDEBAR_CSS_DEGRADED_CAP) return;
    if (_yoySidebarCssDegradedSeen[code]) return;
    _yoySidebarCssDegradedSeen[code] = 1;
    _yoySidebarCssDegradedCount += 1;
    var detail = (err && (err.code || err.name)) || "unknown";
    if (typeof console === "undefined" || typeof console.warn !== "function") return;
    try {
      console.warn("[TOPIC-SIDEBAR-DEGRADED] " + code + " (" + detail + ")");
    } catch (_e) {
      return;
    }
  },
};
function topicSidebarCssPart() {
  return {
  _injectCSS() {
    if (this._cssInjected) return;
    if (!document.head) return;
    const style = document.createElement("style");
    style.id = "yoy-topic-sidebar-css";
    style.textContent = _YOY_TOPIC_SIDEBAR_CSS; // debt L2197: 382-line template -> single-owner const (verbatim)

    _yoySidebarCssInjectBootSkeleton();
    _yoySidebarCssDeclareBootSkeletonHelpers();
    document.head.appendChild(style);
    this._cssInjected = true;
  },
  };
}
window.topicSidebarCssPart = topicSidebarCssPart;


// ── debt L2197 (2026-11-20): single owners split out of _injectCSS (429-line body -> 12-line sequencer) ──
// Byte-lineage proven by r25 W1111_EXCISIONS.css W-css-split entries (literals generated from the
// pinned 0f70e010b blob at surgery time, Cycle 19 doctrine): template body verbatim -> const,
// boot-skeleton injector + global helpers -> two single-owner functions (dedented 2).
const _YOY_TOPIC_SIDEBAR_CSS = `
      /* ── Topic Sidebar ─────────────────────────────────────────────── */
      .yoy-topic-sidebar {
        width: 0;
        min-width: 0;
        max-width: 0;
        overflow: hidden;
        background: var(--bg-secondary, #f8fafc);
        border-right: 1px solid var(--border-light, #e2e8f0);
        transition: width 0.25s cubic-bezier(0.4, 0, 0.2, 1),
                    min-width 0.25s cubic-bezier(0.4, 0, 0.2, 1),
                    max-width 0.25s cubic-bezier(0.4, 0, 0.2, 1);
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        height: 100%;
      }

      .yoy-topic-sidebar.visible {
        width: var(--topic-sidebar-width, 280px);
        min-width: 200px;
        max-width: 380px;
      }

      .yoy-topic-sidebar-header {
        padding: 12px 14px 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .yoy-topic-sidebar-title {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: var(--text-tertiary, #94a3b8);
      }

      /* ── Home Button ───────────────────────────────────────────────── */
      .yoy-topic-home-btn {
        margin: 0 8px 8px;
        padding: 10px 12px;
        border-radius: 8px;
        background: #ebf5ff;
        border: 1px solid #c3dafe;
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        font-weight: 600;
        font-size: 14px;
        color: #1e3a5f;
        transition: background 0.15s;
      }

      .yoy-topic-home-btn:hover {
        background: #d4e6fc;
      }

      .yoy-topic-home-btn.active {
        background: #c3dafe;
        box-shadow: inset 0 0 0 2px #7c9fd8;
      }

      /* ── Search ────────────────────────────────────────────────────── */
      .yoy-topic-search {
        margin: 0 8px 8px;
        padding: 6px 10px;
        border-radius: 6px;
        border: 1px solid var(--border-light, #e2e8f0);
        background: var(--bg-primary, #ffffff);
        font-size: 13px;
        width: calc(100% - 16px);
        outline: none;
      }

      .yoy-topic-search:focus {
        border-color: #a78bfa;
      }

      /* ── New Topic Button ──────────────────────────────────────────── */
      .yoy-topic-new-btn {
        margin: 0 8px 8px;
        padding: 8px 12px;
        border-radius: 6px;
        background: #ede9fe;
        border: 1px solid #c4b5fd;
        color: #6d28d9;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: background 0.15s;
      }

      .yoy-topic-new-btn:hover {
        background: #ddd6fe;
      }

      /* ── Topic List ────────────────────────────────────────────────── */
      .yoy-topic-list {
        flex: 1;
        overflow-y: auto;
        padding: 0 4px 8px;
      }

      .yoy-topic-item {
        padding: 9px 12px;
        margin: 1px 4px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 13px;
        color: var(--text-secondary, #475569);
        display: flex;
        align-items: center;
        justify-content: space-between;
        transition: background 0.12s;
        position: relative;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .yoy-topic-item:hover {
        background: rgba(124, 58, 237, 0.06);
      }

      .yoy-topic-item.active {
        background: rgba(124, 58, 237, 0.1);
        border-left: 3px solid #7c3aed;
        padding-left: 9px;
        font-weight: 500;
        color: #5b21b6;
      }

      .yoy-topic-item-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }

      .yoy-topic-item-badge {
        background: #ef4444;
        color: white;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 10px;
        min-width: 18px;
        text-align: center;
        flex-shrink: 0;
      }

      /* ── Resize Handle ─────────────────────────────────────────────── */
      .yoy-topic-resize-handle {
        width: 4px;
        cursor: col-resize;
        background: transparent;
        flex-shrink: 0;
        transition: background 0.15s;
      }

      .yoy-topic-resize-handle:hover,
      .yoy-topic-resize-handle.dragging {
        background: #c4b5fd;
      }

      /* ── Kebab (⋯) Topic Management Button ─────────────────────────── */
      .yoy-topic-item { position: relative; }

      .yoy-topic-kebab {
        display: none;
        position: absolute;
        right: 4px;
        top: 50%;
        transform: translateY(-50%);
        border: none;
        background: var(--bg-primary, #ffffff);
        cursor: pointer;
        font-size: 15px;
        line-height: 1;
        color: var(--text-secondary, #64748b);
        padding: 4px 7px;
        border-radius: 6px;
        box-shadow: 0 1px 4px rgba(0,0,0,0.15);
        z-index: 5;
      }

      .yoy-topic-item:hover .yoy-topic-kebab { display: inline-block; }
      .yoy-topic-kebab:hover { background: var(--bg-secondary, #f1f5f9); color: var(--text-primary, #1e293b); }

      /* ── Archived Section ───────────────────────────────────────────── */
      .yoy-topic-archived-head {
        margin: 6px 8px 2px;
        padding: 6px 10px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 600;
        color: var(--text-tertiary, #94a3b8);
        cursor: pointer;
        display: flex;
        justify-content: space-between;
        align-items: center;
        letter-spacing: 0.04em;
      }
      .yoy-topic-archived-head:hover { background: rgba(124,58,237,0.05); }
      .yoy-topic-item.archived { opacity: 0.62; font-style: italic; }

      /* ── Context Menu ──────────────────────────────────────────────── */
      .yoy-topic-context-menu {
        position: fixed;
        background: var(--bg-primary, #ffffff);
        border: 1px solid var(--border-light, #e2e8f0);
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
        padding: 4px;
        z-index: 10000;
        font-size: 13px;
      }

      .yoy-topic-context-item {
        padding: 6px 12px;
        border-radius: 4px;
        cursor: pointer;
        color: var(--text-primary, #1e293b);
      }

      .yoy-topic-context-item:hover {
        background: var(--bg-secondary, #f1f5f9);
      }

      .yoy-topic-context-item.danger {
        color: #ef4444;
      }

      .yoy-topic-context-divider {
        height: 1px;
        background: var(--border-light, #e2e8f0);
        margin: 4px 0;
      }

      /* ── Purple Zone (topic active) ────────────────────────────────── */
      .messages.topic-active {
        background: linear-gradient(135deg,
          rgba(124, 58, 237, 0.04) 0%,
          rgba(167, 139, 250, 0.03) 100%);
        border-left: 3px solid rgba(124, 58, 237, 0.3);
      }

      /* ── Topic Label in Header ─────────────────────────────────────── */
      .yoy-topic-header-label {
        font-size: 14px;
        font-weight: 600;
        padding: 4px 12px;
        border-radius: 6px;
      }

      .yoy-topic-header-label.home {
        color: #1e3a5f;
        background: #ebf5ff;
      }

      .yoy-topic-header-label.topic {
        color: #5b21b6;
        background: #ede9fe;
      }

      
      /* ── Topic Status Indicators ──────────────────────────────── */
      .yoy-topic-item-status {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        margin-left: 6px;
        background: transparent;
      }

      /* 2-state design (Boss spec): dynamic icon = AI responding, green dot = response ready/unseen, nothing = idle/read */
      /* Streaming state reuses the signature chatroom thinking animation (ai-bar equalizer) */
      .yoy-topic-item-status.streaming {
        background: transparent;
        width: 22px;
        height: 14px;
        display: inline-flex;
        align-items: flex-end;
        gap: 2px;
        margin-left: 6px;
      }
      .yoy-topic-item-status.streaming::before,
      .yoy-topic-item-status.streaming::after,
      .yoy-topic-item-status.streaming i {
        content: "";
        display: inline-block;
        width: 3px;
        border-radius: 2px;
        background: #3b82f6;
        animation: yoy-topic-aiwave 1.05s ease-in-out infinite;
      }
      .yoy-topic-item-status.streaming::before {
        height: 9px;
        animation-delay: 0s;
      }
      .yoy-topic-item-status.streaming i {
        height: 13px;
        animation-delay: 0.14s;
      }
      .yoy-topic-item-status.streaming::after {
        height: 8px;
        animation-delay: 0.28s;
      }

      /* Green tick = response ready & unseen (Boss spec) */
      .yoy-topic-item-status.result-pending {
        background: transparent;
        width: 14px;
        height: 14px;
        margin-left: 6px;
        color: #10b981;
        font-size: 13px;
        font-weight: 700;
        line-height: 14px;
        text-align: center;
        text-shadow: 0 0 6px rgba(16,185,129,0.35);
      }

      .yoy-topic-item-status.read {
        background: transparent;
        width: 0;
        height: 0;
        margin-left: 0;
      }

      .yoy-topic-item-status.idle {
        background: transparent;
        width: 0;
        height: 0;
        margin-left: 0;
      }

      @keyframes yoy-topic-aiwave {
        0%, 100% { transform: scaleY(0.25); opacity: 0.3; }
        50% { transform: scaleY(1); opacity: 1; }
      }

      .yoy-topic-item-badge-count {
        background: #ef4444;
        color: white;
        font-size: 10px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 10px;
        min-width: 18px;
        text-align: center;
        flex-shrink: 0;
        margin-left: 4px;
      }


      /* ── Mobile Responsive ─────────────────────────────────────────── */
      @media (max-width: 768px) {
        .yoy-topic-sidebar.visible {
          position: absolute;
          z-index: 1000;
          height: 100%;
          box-shadow: 2px 0 12px rgba(0, 0, 0, 0.15);
        }
      }
`;

function _yoySidebarCssInjectBootSkeleton() {
  // ── v1.5.218 BOOT HISTORY SKELETON ──────────────────────────────────────
  // "Restart shows an empty chatroom for a few seconds" is the single worst
  // UX moment in the app. A shimmer skeleton communicates "loading" instead
  // of "data lost".
  if (!document.getElementById("yoy-boot-skeleton-style")) {
    const sk = document.createElement("style");
    sk.id = "yoy-boot-skeleton-style";
    sk.textContent = `
      .yoy-boot-skeleton { padding: 18px 22px; }
      .yoy-skel-line { height: 12px; border-radius: 8px; margin: 14px 0;
        background: linear-gradient(90deg, rgba(128,128,128,.12) 25%, rgba(128,128,128,.22) 50%, rgba(128,128,128,.12) 75%);
        background-size: 200% 100%; animation: yoy-skel 1.2s ease-in-out infinite; }
      .yoy-skel-line.user { width: 46%; margin-left: auto; }
      .yoy-skel-line.ai { width: 68%; }
      .yoy-skel-line.short { width: 34%; }
      @keyframes yoy-skel { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
    `;
    document.head.appendChild(sk);
  }
}

function _yoySidebarCssDeclareBootSkeletonHelpers() {
  // Expose global skeleton helpers (used by both boot paths)
  window._yoyShowBootSkeleton = function () {
    try {
      const mc = document.getElementById("messages") || document.querySelector(".messages");
      if (!mc || mc.childElementCount > 0 || mc.querySelector(".yoy-boot-skeleton")) return;
      const wrap = document.createElement("div");
      wrap.className = "yoy-boot-skeleton";
      wrap.id = "yoy-boot-skeleton";
      ["user", "ai", "ai short", "user", "ai", "ai short"].forEach((cls) => {
        const d = document.createElement("div");
        d.className = "yoy-skel-line " + cls;
        wrap.appendChild(d);
      });
      mc.appendChild(wrap);
    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_show", err); }
  };
  window._yoyShowBootSkeletonIfNeeded = window._yoyShowBootSkeleton;
  window._yoyHideBootSkeleton = function () {
    try {
      const sk = document.getElementById("yoy-boot-skeleton");
      if (sk) sk.remove();
    } catch (err) { _yoySidebarCssDegraded.log("boot_skeleton_hide", err); }
  };
}