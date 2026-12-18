// whenready-appnap.js — [2026-11-26] src::main::app-nap-durable-fix (Charles row)
//
// WHY THIS EXISTS:
//   Mini2 froze twice on 2026-11-26 (09:51 / 10:15) — kernel-level root cause:
//   macOS App Nap suspends idle agent processes (full-fleet catatonia: ports
//   listen but never accept). W329 (2026-11-06) added Chromium commandLine
//   switches in src/main.js, but no powerSaveBlocker was ever started
//   (grep-verified). Machine-level NSAppSleepDisabled covers Mini2 only — the
//   durable fix belongs in app code so every host gets it.
//
// CONTRACT:
//   createWhenreadyAppNap({ app }) — on app.whenReady() start
//   powerSaveBlocker.start("prevent-app-suspension"). Idempotent: one blocker
//   per process (global slot guard), exactly ONE log line on start, silent on
//   repeat invocations. Fail-open: any malformed ctx / missing electron API is
//   swallowed — boot must never die here.
//
// AME C481 placement: called from src/main/whenready-orchestrator.js app-ready
// body (this module is a whenready-* family member; C181 double-mock idiom in
// tests covers the lazy require("electron") below).

module.exports = function createWhenreadyAppNap(ctx) {
  try {
    if (!ctx || !ctx.app || typeof ctx.app.whenReady !== "function") return; // fail-open

    ctx.app.whenReady().then(() => {
      try {
        if (global.__YOY_APPNAP_PSB_ID != null) return; // idempotent — single instance
        const { powerSaveBlocker } = require("electron");
        if (!powerSaveBlocker || typeof powerSaveBlocker.start !== "function") return; // fail-open
        global.__YOY_APPNAP_PSB_ID = powerSaveBlocker.start("prevent-app-suspension");
        console.log(
          `[AppNap] powerSaveBlocker started (id=${global.__YOY_APPNAP_PSB_ID}, type=prevent-app-suspension)`,
        );
      } catch (e) {
        console.warn("[AppNap] powerSaveBlocker unavailable (fail-open):", e && e.message);
      }
    });
  } catch (e) {
    console.warn("[AppNap] whenReady wiring unavailable (fail-open):", e && e.message);
  }
};
