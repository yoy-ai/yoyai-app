"use strict";
// AME C175: AUTO-UPDATE staggered schedule extracted verbatim from src/main.js whenReady region.
// autoUpdater is a LIVE binding via ctx getter (conditional require at main.js top).
// dualUpdater: same require-cache instance as main.js L417 (init'd there pre-whenReady).
const dualUpdater = require("../runtime/dual-updater");
const logger = require("../runtime/logger.js");
const { broadcastUpdateToAllWindows } = require("./update-window-broadcast.js");


// ── W1110-A24: process-wide wiring state (settle-once).
// `autoUpdater` is a PROCESS-WIDE singleton (Electron autoUpdater), so the
// wiring state has to be process-wide too. A ctx-scoped flag would evaporate:
// whenready-orchestrator passes a FRESH literal `{ get autoUpdater() {} }` on
// every call, so a second registerAutoUpdate() used to stack 4 more listeners
// (2× update-available / progress / downloaded IPC emits) AND a whole second
// staggered schedule (startup + daily + 6h interval) — i.e. the anti
// update-storm design inverted itself into an update storm against GitHub.
const _wiring = { generation: 0, handlers: [], timers: new Set(), updater: null };

function _clearTimers() {
  for (const handle of _wiring.timers) {
    try {
      clearTimeout(handle);
    } catch (e) {
      // [2026-11-23 01:35 Charles] Not swallowed any more: a clearTimeout that throws means the handle was already
      // destroyed, which is harmless — but the empty-catch ratchet exists precisely so "harmless" is a claim someone
      // wrote down, not a silence. One bounded debug line per occurrence.
      logger.debug("[AutoUpdate] timer handle already released:", e?.message || e);
    }
  }
  _wiring.timers.clear();
}

// Every scheduler tick goes through here: the handle is tracked, unref'd (an
// app-lifetime poll must never hold the event loop open), and tagged with the
// generation that armed it so a superseded chain stops instead of re-arming
// alongside the new one (replace-not-stack).
function _schedule(fn, ms, generation) {
  const handle = setTimeout(() => {
    _wiring.timers.delete(handle);
    if (generation !== _wiring.generation) return; // superseded — do not re-arm
    fn();
  }, ms);
  if (handle && typeof handle.unref === "function") handle.unref();
  _wiring.timers.add(handle);
  return handle;
}

function _unwire(fallback) {
  _clearTimers();
  for (const [event, handler, owner] of _wiring.handlers) {
    const target = owner || fallback;
    if (!target) continue;
    try {
      target.removeListener(event, handler);
    } catch (e) {
      logger.debug(`[AutoUpdate] Could not detach ${event}:`, e.message);
    }
  }
  _wiring.handlers.length = 0;
}

// Shutdown / test teardown surface: stop every chain and detach exactly the 4
// handlers this module installed (never removeAllListeners — autoUpdater is a
// shared singleton and other modules may legitimately listen to it).
function detachAutoUpdate() {
  const updater = _wiring.updater;
  _wiring.generation += 1; // orphans any in-flight chain
  _wiring.updater = null;
  if (updater) _unwire(updater);
  else _clearTimers();
}

function registerAutoUpdate(ctx) {
  const updater = ctx.autoUpdater;

  // W1110-A24 settle-once: a re-registration REPLACES the previous wiring
  // instead of stacking on top of it.
  if (!updater) {
    console.log("[AutoUpdate] Not available (dev mode) — skipping scheduler");
    return;
  }
  _unwire(updater);
  const generation = ++_wiring.generation;
  _wiring.updater = updater;

  const on = (event, handler) => {
    updater.on(event, handler);
    _wiring.handlers.push([event, handler, updater]);
  };

  // ── AUTO-UPDATE — staggered schedule (anti update-storm; Chrome/VS Code/Sparkle
  // practice: every device checks at a DIFFERENT time so 10k+ users never hammer
  // GitHub simultaneously). 1. Startup check fires immediately (1.5s after
  // whenReady) — Boss directive 2026-12-22: the first launch after a fix
  // must see the update, not 30–90s later;
  // 2. Daily per-device random minute in 09:00–23:00 local (seeded machine-id+date:
  // stable per day, drifts daily); 3. Interval 6h ± 30min. electron-updater
  // downloads + installs on next quit automatically.
  // Configure silent background behaviour
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;

    // ── RENDERER NOTIFICATION BRIDGE (gap fix).
    // preload.js already exposed onUpdateAvailable / onUpdateProgress /
    // onUpdateDownloaded (lines 402–412) but NOTHING ever emitted those IPC
    // channels, and no renderer ever listened — so updates downloaded and
    // installed silently with zero user awareness. Wire the emit side here.
    // [A6 multi-window-update] FIX: legacy _send delivered autoUpdater events
    // to ctx.getMainWindow() ONLY — with multiple windows open, window #2+
    // never saw the update banner (root cause measured in ledger row 35).
    // Delegates to update-window-broadcast.js: ALL live windows get the
    // channel; one dead/duplicate window can no longer starve the family.
    const _send = (channel, payload) => {
      try {
        const res = broadcastUpdateToAllWindows(ctx, channel, payload, (msg, e) => logger.debug(msg, e));
        if (res.sent === 0) {
          logger.debug(`[AutoUpdate] ${channel}: no live window to notify`);
        }
      } catch (e) {
        logger.debug(`[AutoUpdate] Could not emit ${channel}:`, e.message);
      }
    };

    on("update-available", (info) => {
      logger.debug("[AutoUpdate] Update available:", info && info.version);
      _send("update-available", {
        version: info && info.version,
        releaseDate: info && info.releaseDate,
      });
    });

    on("download-progress", (progress) => {
      _send("update-progress", {
        percent: progress && Math.round(progress.percent || 0),
        transferred: progress && progress.transferred,
        total: progress && progress.total,
        bytesPerSecond: progress && progress.bytesPerSecond,
      });
    });

    on("update-downloaded", (info) => {
      logger.debug("[AutoUpdate] Update downloaded:", info && info.version);
      _send("update-downloaded", {
        version: info && info.version,
        releaseDate: info && info.releaseDate,
      });
    });

    on("error", (err) => {
      // [1955-audit] LAUNCH READINESS: a failed check used to be a console.log
      // ONLY. The user saw nothing, so "no update" and "update check is broken"
      // were indistinguishable — silent-failure death at version 2. Surface it:
      // bounded log + the same renderer bridge the other 3 events use.
      const message = String((err && err.message) || "unknown error").slice(0, 300);
      logger.debug("[AutoUpdate] Updater error:", message);
      _send("update-error", { message });
    });

    // Startup check: fire at the EARLIEST moment after whenReady — Boss
    // directive 2026-12-22: a user who opens YOY, finds it broken and quits
    // within 30s must still get the fix. Fixed 1.5s lets the window + AI init
    // paint without competing with the download; anti-thundering-herd now
    // rests on the per-device daily minute + the 6h ± 30min interval.
    _schedule(
      () => {
        logger.debug("[AutoUpdate] Startup check (dual-source)...");
        dualUpdater.checkForUpdates().catch((e) => logger.debug("[AutoUpdate] Startup check:", e.message));
      },
      1500,
      generation,
    );

    // Daily check at a per-device random minute inside 09:00–23:00 local time.
    (function _scheduleDailyUpdate() {
      const _os = require("os");
      const _crypto = require("crypto");
      const _machineId = (() => {
        try {
          return `${_os.hostname()}|${_os.userInfo().username}`;
        } catch {
          return _os.hostname() || "yoy-device";
        }
      })();
      // Deterministic per (device, date) → all devices spread across the
      // 14h window; each device drifts to a new minute every day.
      const _minuteOfDay = (target) => {
        const dayKey = `${target.getFullYear()}-${target.getMonth() + 1}-${target.getDate()}`;
        const hash = _crypto.createHash("sha256").update(`${_machineId}:${dayKey}`).digest();
        return hash.readUInt32BE(0) % (14 * 60); // 0–839 minutes past 09:00
      };
      const _armDaily = () => {
        const now = new Date();
        const candidate = new Date(now);
        candidate.setHours(9, 0, 0, 0);
        candidate.setMinutes(_minuteOfDay(candidate));
        let next = candidate;
        if (next <= now) {
          next = new Date(candidate);
          next.setDate(next.getDate() + 1);
          next.setHours(9, 0, 0, 0);
          next.setMinutes(_minuteOfDay(next)); // re-roll for tomorrow's date
        }
        const msUntil = next.getTime() - now.getTime();
        logger.debug(
          `[AutoUpdate] Next daily check at ${next.toLocaleTimeString()} (${Math.round(msUntil / 60000)} min away)`,
        );
        _schedule(() => {
          logger.debug("[AutoUpdate] Daily check (dual-source)...");
          dualUpdater.checkForUpdates().catch((e) => logger.debug("[AutoUpdate] Daily check:", e.message));
          _armDaily(); // re-arm → re-rolls the random minute for the next day
        }, msUntil, generation);
      };
      _armDaily();
    })();

    // Interval check for long-running sessions: 6h ± 30min jitter (5h30–6h30)
    (function _scheduleIntervalUpdate() {
      const _nextMs = () => (5.5 * 60 + Math.random() * 60) * 60 * 1000;
      const _runAndReschedule = () => {
        logger.debug("[AutoUpdate] Interval check (dual-source)...");
        dualUpdater.checkForUpdates().catch((e) => logger.debug("[AutoUpdate] Interval check:", e.message));
        _schedule(_runAndReschedule, _nextMs(), generation);
      };
      _schedule(_runAndReschedule, _nextMs(), generation);
    })();
}

module.exports = { registerAutoUpdate, detachAutoUpdate };
