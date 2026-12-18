// [AME C530] Autosave + quit-guard band — extracted from src/main.js (L745-766 @ 33d1b653d,
// zone sha 094d50022bac9d36). Factory DI (C224/C424/C426 idiom): registerAutosaveQuitBand(ctx)
// called ONCE at the old band site; emission order preserved 1:1 (60s chat-history auto-save
// interval first, then app.on("quit") force-exit guard).
// relayState is the SAME module instance main.js required (./main/chatroom-relay-state is a
// singleton) — passed via ctx, so live property mutations stay visible. Zone body is 100%
// VERBATIM (zero rewrites, unlike C528 which needed the ctx.mainWindow live-getter conversion).
// Zero top-level requires: no side effects until the factory is invoked (boot-require-smoke safe).
// ── [W1110-A19 2026-11-10] Timer-lifecycle hardening (leak-sweep continuation) ──
// The C530 zone below stays BYTE-VERBATIM (r129 G2 round-trip contract intact); the
// lifecycle is added strictly AROUND it:
//   • module-scoped handle   → survives re-invocation, so it can actually be released
//   • replace-not-stack      → a second registerAutosaveQuitBand() must not stack a second
//                              60 s history writer against the same relay (hot-restart /
//                              re-require / test harness all re-invoke this factory)
//   • stopAutosaveQuitBand() → real teardown; returns true only on a genuine release so
//                              callers may invoke it unconditionally
// Pre-fix this was invisible to BOTH censuses: the handle had a binding AND an unref(),
// and audit-interval-leaks.js only reports discarded handles while
// audit-timer-async-callback.cjs only reports unguarded async callbacks — "bound handle,
// zero lifecycle" falls through both. Same structural blind spot as W1110-A18.
// ── [W1113-G1 2026-11-13] Bounded instrument in the silent catch ──
// The 60 s saveHistory() catch swallowed every failure silently (debt queue score 5).
// Mechanical transform: ONE log-once console.warn inside the catch — no retry, no guard,
// no behaviour change (bounded: fires at most once per process lifetime).
// Consequence: the C530 zone gains one line, so r129 G2's byte-equal pin is re-pinned
// to a sha256 content snapshot of the instrumented zone (queue transform #3).
let _autosaveBandTimer = null;
let _autoSaveBandLog = false; // [W1113-G1] bounded log-once flag — max one warn per process
// [W1116] quit-arm ownership. Module-scoped because teardown has no ctx to read app from.
let _autosaveApp = null;
let _autosaveQuitArmed = [];

module.exports.registerAutosaveQuitBand = function registerAutosaveQuitBand(ctx) {
  const { app, relayState } = ctx;

// [W1110-A19] replace-not-stack: release any handle left by a previous invocation
// BEFORE arming, so a re-register never orphans a live 60 s writer.
if (_autosaveBandTimer) {
  clearInterval(_autosaveBandTimer);
  _autosaveBandTimer = null;
}

// ── [W1116 2026-11-16] Single owner for the verbatim zone's quit arm ──
// The zone below arms its quit listener anonymously, so the W1110-A19
// replace-not-stack lifecycle could not see it: only the 60 s interval was
// de-stacked. Every re-register left ANOTHER quit listener bound forever, and
// stopAutosaveQuitBand() could not release any of them — so a quit AFTER teardown
// still armed a 2 s process.exit(0) against torn-down state. In any harness
// process that is a real exit(0): the runner dies with no failing assertion to
// explain it. The zone stays byte-verbatim (r129 G2 sha pin), so ownership is
// tracked strictly AROUND it: snapshot the listener list, capture what the zone
// adds, then release that exact set on the next register and on teardown.
if (_autosaveApp && _autosaveQuitArmed.length) {
  for (const _fn of _autosaveQuitArmed) {
    try {
      _autosaveApp.removeListener("quit", _fn);
    } catch (e) {
      if (!_autoSaveBandLog) { _autoSaveBandLog = true; console.warn("[autosave-quit-band] quit-arm release failed:", e && e.message); } // bounded
    }
  }
}
_autosaveQuitArmed = [];
_autosaveApp = app;
const _autosaveQuitBefore = typeof app.listeners === "function" ? app.listeners("quit").slice() : [];

// ── Periodic auto-save: chat history every 60 seconds ────
// Prevents data loss if app crashes between AI responses.
const _autoSaveTimer = setInterval(() => {
  try {
    if (relayState.chatroomRelay?.saveHistory) {
      relayState.chatroomRelay.saveHistory();
    }
  } catch (e) {
    /* silent — don't crash on save error */
    if (!_autoSaveBandLog) { _autoSaveBandLog = true; console.warn("[autosave-quit-band] saveHistory failed:", e && e.message); } // [W1113-G1 bounded]
  }
}, 60000);
_autoSaveTimer.unref();

// CRITICAL: Force clean exit - kill all child processes and polling
// before-quit shutdown sequence lives in ./main/shutdown-orchestrator (registered above — AME C423)

// Force exit if app hangs after quit
app.on("quit", () => {
  setTimeout(() => {
    process.exit(0);
  }, 2000);
});
_autosaveQuitArmed = typeof app.listeners === "function"
  ? app.listeners("quit").filter((_fn) => !_autosaveQuitBefore.includes(_fn))
  : [];
_autosaveBandTimer = _autoSaveTimer; // [W1110-A19] retained for teardown

};

// [W1110-A19] Real teardown. Safe to call unconditionally: a second call (or a call
// before any registration) is a clean no-op returning false, not a throw.
module.exports.stopAutosaveQuitBand = function stopAutosaveQuitBand() {
  let _released = false;
  if (_autosaveBandTimer) {
    clearInterval(_autosaveBandTimer);
    _autosaveBandTimer = null;
    _released = true;
  }
  // [W1116] Release the quit arm too — a teardown that leaves a live
  // process.exit(0) armed against torn-down state is not a teardown.
  if (_autosaveApp && _autosaveQuitArmed.length) {
    for (const _fn of _autosaveQuitArmed) {
      try {
        _autosaveApp.removeListener("quit", _fn);
      } catch (e) {
        if (!_autoSaveBandLog) { _autoSaveBandLog = true; console.warn("[autosave-quit-band] quit-arm release failed:", e && e.message); } // bounded
      }
    }
    _autosaveQuitArmed = [];
    _released = true;
  }
  return _released;
};
