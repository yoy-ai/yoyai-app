// [AME C528] Window lifecycle band — extracted from src/main.js (dock-click recreate + always-on agent zone).
// Factory DI (C224/C424/C426 idiom): registerWindowLifecycleBand(ctx) called ONCE at the old band site;
// handler registration order preserved 1:1 (window-all-closed, then activate).
// LIVE binding: mainWindow is a top-level `let` in main.js — passed via ctx getter and referenced as
// ctx.mainWindow at handler-run time (the ONLY rewrite vs original: bare mainWindow -> ctx.mainWindow,
// single occurrence in the activate condition). createWindow/windowInitCtx stable by wiring time.
// Zero top-level requires: no side effects until the factory is invoked (boot-require-smoke safe).
module.exports.registerWindowLifecycleBand = function registerWindowLifecycleBand(ctx) {
  const { app, BrowserWindow, createWindow, windowInitCtx } = ctx;

// ── Window lifecycle: recreate on macOS dock click + keep agent alive ────
// Always-on agent: chatroom channels (Telegram/Discord/etc.) run in main process and stay
// connected, so we do NOT quit on window-all-closed; `activate` handler restores the window
// (fixes macOS "zombie dock process": closed window left app headless with no way to reopen).
//
// [T2-BI 2026-11-16] Tell the user ONCE that the app is still running.
// Boss closed the window on Windows, saw processes still alive, and reasonably concluded the app
// would not quit. The design is intentional (channels must stay connected) but it was invisible:
// nothing said "still running", and the tray icon is usually hidden in the Windows overflow area.
// One notification per process lifetime — enough to teach, not enough to nag.
let _closeNoticeShown = false;
app.on("window-all-closed", () => {
  // Intentionally does NOT quit: YOY keeps running in the background as an agent.
  // Do NOT add app.quit() here — it would disconnect all connected channels.
  if (_closeNoticeShown) return;
  _closeNoticeShown = true;
  try {
    const { Notification, app: electronApp } = require("electron");
    if (!Notification || !Notification.isSupported || !Notification.isSupported()) return;
    const name = (ctx.HQ_CONFIG && ctx.HQ_CONFIG.displayName) || "YOY";
    new Notification({
      title: `${name} is still running`,
      body: "The window is closed but the agent keeps working so your channels stay connected. Right-click the tray icon and choose Quit to stop it.",
      silent: true,
    }).show();
    electronApp.dock?.hide?.(); // no-op on Windows; keeps macOS dock behaviour unchanged
  } catch (e) {
    // A missing notification sink must never break the window lifecycle.
    if (typeof console !== "undefined") console.warn("[Window] close notice skipped:", e && e.message);
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && !ctx.mainWindow) {
    createWindow(windowInitCtx);
  }
});
};
