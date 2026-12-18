/**
 * Update Notifier — desktop renderer banner.
 *
 * WHY THIS EXISTS
 * ---------------
 * preload.js exposed window.YOY.onUpdateAvailable / onUpdateProgress /
 * onUpdateDownloaded, and src/main/whenready-autoupdate.js now emits those IPC
 * channels — but the renderer had ZERO listeners. Result: updates downloaded
 * and installed silently, and the user never knew a new version existed.
 *
 * This module closes the last link of the chain:
 *   autoUpdater event → main webContents.send → preload bridge → THIS banner
 *
 * Design rules
 * ------------
 * - Never blocks the chat UI (fixed top overlay, dismissible).
 * - Never auto-restarts. "Restart now" is an explicit user click (install-update
 *   handler itself refuses while a task is busy — R21 guard).
 * - Uses the desktop light-theme tokens (matches css/main.css).
 * - Zero dependencies, fails silently if the bridge is missing (browser context).
 */
(function () {
  "use strict";

  var BRIDGE = (typeof window !== "undefined" && window.YOY) || null;
  if (!BRIDGE || typeof BRIDGE.onUpdateDownloaded !== "function") {
    // Browser / chat-web context — this banner is Electron-only.
    return;
  }

  var C = {
    primary: "#0284c7",
    primaryDark: "#0369a1",
    bg: "#ffffff",
    bgAlt: "#f8fafc",
    border: "#e2e8f0",
    text: "#1e293b",
    text2: "#475569",
    ok: "#10b981",
  };

  var _banner = null;
  var _dismissedVersion = null;
  var _downloadHidden = false;

  // Close is wired once, when the banner is built, so it works on every banner
  // state. What it remembers depends on the banner:
  //   downloaded  → "later": this version is not offered again
  //   downloading → hide the progress of this download (restart prompt still comes)
  //   error       → nothing; the next event shows as usual
  function _dismiss() {
    var el = _banner;
    if (!el) return;
    var kind = el.getAttribute("data-yoy-upd-kind");
    var shown = el.getAttribute("data-yoy-upd-version");
    if (kind === "downloaded") {
      if (shown) _dismissedVersion = shown;
    } else if (kind === "downloading") {
      _downloadHidden = true;
    }
    _hide();
  }

  function _ensureBanner() {
    if (_banner && document.body.contains(_banner)) return _banner;

    var el = document.createElement("div");
    el.id = "yoy-update-banner";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.style.cssText = [
      "position:fixed",
      "top:12px",
      "left:50%",
      "transform:translateX(-50%)",
      "z-index:2147483000",
      "display:none",
      "align-items:center",
      "gap:12px",
      "max-width:min(620px,calc(100vw - 32px))",
      "padding:10px 14px",
      "border-radius:12px",
      "border:1px solid " + C.border,
      "background:" + C.bg,
      "box-shadow:0 8px 24px rgba(15,23,42,.14)",
      "font:13px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      "color:" + C.text,
    ].join(";");

    el.innerHTML =
      '<span id="yoy-upd-dot" style="flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:' +
      C.ok +
      '"></span>' +
      '<span id="yoy-upd-text" style="flex:1 1 auto;min-width:0"></span>' +
      '<span id="yoy-upd-progress" style="flex:0 0 auto;font-variant-numeric:tabular-nums;color:' +
      C.primary +
      ';font-weight:600"></span>' +
      '<button id="yoy-upd-action" type="button" style="flex:0 0 auto;cursor:pointer;border:0;border-radius:8px;padding:7px 13px;font-size:12.5px;font-weight:600;color:#fff;background:' +
      C.primary +
      '">重啟更新</button>' +
      '<button id="yoy-upd-close" type="button" aria-label="關閉" style="flex:0 0 auto;cursor:pointer;border:0;background:transparent;color:' +
      C.text2 +
      ';font-size:16px;line-height:1;padding:2px 4px">\u00D7</button>';

    el.querySelector("#yoy-upd-close").onclick = _dismiss;
    document.body.appendChild(el);
    _banner = el;
    return el;
  }

  function _show(opts) {
    var el = _ensureBanner();
    var dot = el.querySelector("#yoy-upd-dot");
    var text = el.querySelector("#yoy-upd-text");
    var prog = el.querySelector("#yoy-upd-progress");
    var action = el.querySelector("#yoy-upd-action");

    if (opts.version) el.setAttribute("data-yoy-upd-version", opts.version);
    else el.removeAttribute("data-yoy-upd-version");
    if (opts.kind) el.setAttribute("data-yoy-upd-kind", opts.kind);
    else el.removeAttribute("data-yoy-upd-kind");
    text.textContent = opts.message || "";
    dot.style.background = opts.dot || C.ok;
    prog.textContent = opts.progress || "";
    action.style.display = opts.actionLabel ? "inline-block" : "none";
    if (opts.actionLabel) action.textContent = opts.actionLabel;
    action.onclick = opts.onAction || null;

    el.style.display = "flex";
  }

  function _hide() {
    if (_banner) _banner.style.display = "none";
  }

  // ── Event: update available (download starting) ──────────────────────────
  BRIDGE.onUpdateAvailable(function (info) {
    var v = (info && info.version) || "";
    // The user said "later" to this version: the next scheduled check
    // announces it again, and it must not come back.
    if (v && _dismissedVersion === v) return;
    // Any other version is a new offer.
    if (v) _dismissedVersion = null;
    _downloadHidden = false;
    _show({
      kind: "downloading",
      message: "新版本" + (v ? " v" + v : "") + " 已發佈 — 正在背景下載",
      dot: C.primary,
      actionLabel: null,
      progress: "",
    });
  });

  // ── Event: download progress ─────────────────────────────────────────────
  BRIDGE.onUpdateProgress(function (p) {
    var pct = (p && p.percent) || 0;
    if (pct >= 100) return; // downloaded handler takes over
    if (_dismissedVersion || _downloadHidden) return; // "later" stands
    _show({
      kind: "downloading",
      message: "正在下載更新…",
      dot: C.primary,
      actionLabel: null,
      progress: pct + "%",
    });
  });

  // ── Event: downloaded & ready ────────────────────────────────────────────
  BRIDGE.onUpdateDownloaded(function (info) {
    var v = (info && info.version) || "";
    if (v && _dismissedVersion === v) return; // user already said "later"

    _show({
      kind: "downloaded",
      version: v,
      message: "新版本" + (v ? " v" + v : "") + " 已下載完成 — 重啟即生效（亦會於下次退出時自動安裝）",
      dot: C.ok,
      progress: "",
      actionLabel: "重啟更新",
      onAction: function () {
        try {
          BRIDGE.installUpdate().then(function (res) {
            if (res && res.success === false && res.reason === "busy") {
              _show({
                message: res.message || "有任務進行中 — 完成後再重啟更新",
                dot: "#f59e0b",
                progress: "",
                actionLabel: "重試",
                onAction: function () {
                  BRIDGE.installUpdate();
                },
              });
            }
          });
        } catch (e) {
          // [W50 2026-11-03] Never destroy the error: if the toast helper is
          // absent (early boot / minimal renderer) this used to vanish silently.
          if (typeof window.toast === "function") {
            window.toast("更新安裝失敗：" + e.message);
          } else {
            console.error("[Update] installUpdate failed:", e && e.message);
          }
        }
      },
    });
  });

  // ── Event: check/install FAILED (must be visible, not a log line) ─────────
  // [1955-audit] "Auto-update failing silently is how a launched app dies at
  // version 2." Before this, a failed check was a main-process console.log, so
  // the user could not tell "you're up to date" from "updates are broken".
  if (typeof BRIDGE.onUpdateError === "function") {
    BRIDGE.onUpdateError(function (info) {
      var msg = (info && info.message) || "未知錯誤";
      _show({
        kind: "error",
        message: "更新檢查失敗：" + msg + " — 稍後會自動重試",
        dot: "#f59e0b",
        progress: "",
        actionLabel: null,
      });
    });
  }

  // Expose a tiny manual probe for diagnostics.
  window.__yoyUpdateBanner = {
    show: _show,
    hide: _hide,
    isReady: function () {
      return !!(_banner && _banner.style.display === "flex");
    },
  };
})();
