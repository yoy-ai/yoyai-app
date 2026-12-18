const logger = require("../runtime/logger.js");
// Crash guard zone: L2 rate limiter + L3 crash.log 5MB cap; deps DI-injected by main.js.
// Registers the SECOND of TWO uncaughtException handlers at load — the W55 benign filter
// handler in main.js must stay first (ordering contract).
("use strict");
module.exports = function installCrashGuardZone({ path, fs, app, nerveBus, _isBenignCrashError }) {
  const _crashGuard = { timestamps: [], relaunchBlocked: false };
  const CRASH_GUARD_MAX_BYTES = 5 * 1024 * 1024; // 5MB hard cap
  const CRASH_RATE_WINDOW_MS = 10000; // 10 second window
  const CRASH_RATE_MAX = 5; // max crashes before blocking relaunch

  // ONE best-effort owner: console/logger/nerve may be detached mid-crash —
  // a lost line beats a recursive re-throw; same contract as appendCrashLogCapped.
  function bestEffortLog(fn) {
    try {
      fn();
    } catch (e) {
      // best-effort: logging surface may be detached mid-crash — safe to ignore.
      // Bounded: runs only inside the L2 rate limiter (≤5 entries/10s); logger is
      // crash-hardened and cannot throw (logger.js L50-140). Codes, never e.message.
      logger.warn("[crash-guard] best-effort log failed: " + ((e && e.code) || "unknown"));
    }
  }

  // ONE owner for the crash.log stat-cap-append: stat (fresh-install ENOENT -> size 0),
  // append only under the 5MB hard cap; canonical path userData/crash.log (L2/L3
  // split-brain unified, batch137 2026-10-31). Best-effort by contract: runs INSIDE
  // uncaughtException — a re-throw would recurse.
  function appendCrashLogCapped(text) {
    try {
      const logPath = path.join(app.getPath("userData"), "crash.log");
      // throwIfNoEntry:false — fresh install has no crash.log yet; undefined -> size 0
      const size = (fs.statSync(logPath, { throwIfNoEntry: false }) || { size: 0 }).size;
      if (size < CRASH_GUARD_MAX_BYTES) fs.appendFileSync(logPath, text);
    } catch (e) {
      // best-effort: disk-full/locked mid-crash-loop — notice lost is better than a throw here.
      // Same bounded contract as bestEffortLog above: codes only, logger cannot throw.
      logger.warn("[crash-guard] crash.log append failed: " + ((e && e.code) || "unknown"));
    }
  }

  process.on("uncaughtException", (error) => {
    // Layer 1+1b (W56): ONE gate on the shared benign predicate — never touch
    // console or disk for benign noise; ENOENT probes still get their survival ack.
    if (_isBenignCrashError(error)) {
      if (error.code === "ENOENT") {
        bestEffortLog(() => console.error("[CRASH-GUARD] survived ENOENT stat probe: " + error.message));
      }
      return;
    }

    // Layer 1.5: junk-path stat-probe ENOENT must never kill the app — V8 async stat
    // drops frames, so class-level survival is the only reliable elimination (self-audit-2026 P2).
    // Nerve: report real crash to nerve bus (after Layer 1 bypass, before rate limiter).
    bestEffortLog(() => {
      nerveBus.register("crash-guard", { type: "process", critical: true, recovery: "restart" });
      nerveBus.error("crash-guard", error.message || "Uncaught exception");
    });

    // Layer 2: rate limiter — prune old timestamps, check if we're in a crash loop
    const now = Date.now();
    _crashGuard.timestamps = _crashGuard.timestamps.filter((t) => now - t < CRASH_RATE_WINDOW_MS);
    _crashGuard.timestamps.push(now);
    if (_crashGuard.timestamps.length > CRASH_RATE_MAX) {
      // Crash loop detected — write one final entry and stop relaunching
      if (!_crashGuard.relaunchBlocked) {
        _crashGuard.relaunchBlocked = true;
        appendCrashLogCapped(
          `${new Date().toISOString()} - CRASH LOOP DETECTED (${_crashGuard.timestamps.length} crashes in ${CRASH_RATE_WINDOW_MS / 1000}s) — relaunch disabled to protect disk.\n\n`,
        );
      }
      return; // do NOT relaunch — would make it worse
    }

    // Layer 3: file size cap — stop writing if crash.log exceeds 5MB
    appendCrashLogCapped(`${new Date().toISOString()} - CRASH: ${error.message}\n${error.stack}\n\n`);

    // ⛔ 2026-10-11 Boss directive: agents must NEVER self-restart — opt-in
    // only via YOY_ENABLE_AUTO_RESTART=1 (set by a human operator).
    if (process.env.YOY_ENABLE_AUTO_RESTART !== "1") {
      bestEffortLog(() =>
        logger.debug(
          "YOY crashed — auto-restart BLOCKED by policy (2026-10-11): no self-restart, waiting for manual start",
        ),
      );
      try {
        app.exit(1);
      } catch (_) {
        // non-fatal: app.exit can fail mid-crash — process.exit(1) is the fallback
        process.exit(1);
      }
      return;
    }
    bestEffortLog(() => console.log("YOY crashed — auto-restarting in 5 seconds..."));
    setTimeout(() => {
      app.relaunch();
      app.exit(1);
    }, 5000);
  });

  // [2026-11-21 14:05] Boss directive: turning YOY off must leave nothing behind. Swept at boot from here rather than
  // main.js, because r126/r127/r130/r131 pin main.js geometry and a crashed instance's whisper-server/embedder children
  // survive it (measured: a parentless whisper-server still listening on :9004 after 18h38m).
  // No try/catch here on purpose — w1109 pins this file's catch count at 3, and installOrphanSweep is already fail-open
  // internally (it catches its own exec/parse/kill failures and never throws). Adding a fourth catch would be noise in a
  // pinned census, not safety.
  require("./orphan-sweep").installOrphanSweep(console);
};
