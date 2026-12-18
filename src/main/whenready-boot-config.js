"use strict";
// AME C195: extracted from main.js whenReady cluster B — setupPaths + initTelemetry
// invocation and Advanced tab → Log Detail Level env mapping (2026-08-23 fix body).
// setupPaths/initTelemetry remain main.js functions (refs passed in; they assign
// module-level vars via live-bindings ctx; loadConfig getter DI, C171 idiom).
module.exports = function whenreadyBootConfig({ setupPaths, initTelemetry, loadConfig, saveConfig }) {
  setupPaths();
  initTelemetry();
  // ── Boot config migrations — MUST run after setupPaths() ──────────────────
  // [2026-11-24] They used to run at main.js module scope, BEFORE setupPaths had
  // assigned CONFIG_FILE. loadConfig() therefore saw an undefined path and every
  // migration in boot-migrations.js silently no-opped: the clipboardAccess
  // default never landed and legacy `approvedTools` names were never renamed or
  // de-scoped (the file's own header already said "must run AFTER setupPaths").
  // One migration had been moved out for exactly this bug; the rest were left.
  // Moved here as a family, after paths are live, and it is idempotent.
  try {
    require("./boot-migrations").runBootConfigMigrations({ loadConfig, saveConfig });
  } catch (err) {
    console.error("[whenready-boot-config] boot config migrations failed: " + (err && err.message));
  }
  // Apply Advanced tab → Log Detail Level at startup (2026-08-23: the dropdown
  // saved config but nothing ever read it — now maps to the env vars logger.js
  // already respects, so changes take effect immediately too)
  try {
    const _lvlCfg = loadConfig()?.advanced?.dev?.logLevel;
    if (_lvlCfg === "debug") {
      process.env.YOY_DEBUG = "true";
    } else if (_lvlCfg === "verbose") {
      process.env.VERBOSE = "true";
    } else {
      delete process.env.YOY_DEBUG;
      delete process.env.VERBOSE;
    }
  } catch (err) {
    console.error("[whenready-boot-config] log-level apply failed: " + err.message);
  }
};
