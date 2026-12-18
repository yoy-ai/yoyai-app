/**
 * AME C214R: crash-log writer zone extracted from src/main.js.
 * Contract preserved verbatim: re-entry guard, EPIPE console skip, 50MB rotation, never throws.
 * DATA_DIR is late-bound via ctx getter — main.js assigns it later via setupPaths().
 *
 * [AME C794 2026-11-09] All four catch sites were silent (empty catch bodies). This zone's
 * ONLY job is preserving crash evidence, so a swallow erases exactly what it exists to keep.
 * Site 2 was a real rotation bug — full WHY owned by src/tests/unit/c794-crash-zone-silent-catch.test.js.
 *
 * Every site now reports via src/runtime/logger (hardened for ENOSPC/EIO: can never
 * throw) behind a bounded warn-once.
 * Fail-open unchanged (no site throws); error CODES are the payload, never bare messages — "EPERM" hides which call failed.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger");

function createCrashZone(ctx) {
  const CRASH_LOG_MAX_BYTES = 50 * 1024 * 1024; // 50MB cap — rotate beyond this
  let _crashLogWriting = false; // re-entry guard to prevent recursive EPIPE loop

  // ── bounded warn-once (watchdog-shaped: a permanently broken disk retries every
  //    crash and every boot, so unbounded reporting would bury the crash entry) ──
  const DIAG_MAX_KEYS = 8;
  const _diagSeen = new Set();
  function _diagOnce(key) {
    if (_diagSeen.has(key)) return false;
    if (_diagSeen.size >= DIAG_MAX_KEYS) _diagSeen.delete(_diagSeen.values().next().value);
    _diagSeen.add(key);
    return true;
  }
  function _diagCode(e) {
    // NEVER call String(e.message) here: e.message can carry a 2K prompt body and this
    // runs inside a crash path. e.code is what tells the operator which call failed.
    return (e && (e.code || e.name)) || "unknown";
  }

  function writeCrashLog(prefix, detail) {
    // GUARD: prevent recursive re-entry (EPIPE → console.error → EPIPE → ...)
    if (_crashLogWriting) return;
    _crashLogWriting = true;
    try {
      const ts = new Date().toISOString();
      const entry = `${ts} — ${prefix}: ${detail}\n\n`;
      // Only console.error if NOT an EPIPE error (EPIPE means the pipe is broken — console will fail too)
      if (!String(detail).includes("EPIPE")) {
        try {
          console.error(`YOY ${prefix}: ${detail}`);
        } catch (_ce) {
          if (_diagOnce("console:" + _diagCode(_ce))) {
            logger.warn(
              `[crash-zone] console.error failed (${_diagCode(_ce)}) — crash entry now depends on crash.log alone`,
            );
          }
        }
      }
      try {
        const logDir = (() => {
          try {
            return require("../runtime/paths").getPath(
              "logs",
              ctx.DATA_DIR || require("../runtime/paths").getDataDir(),
            );
          } catch (_) {
            return ctx.DATA_DIR || path.join(os.homedir(), "YOY");
          }
        })();
        if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
        const logFile = path.join(logDir, "crash.log");
        // LOG ROTATION: if file exceeds cap, rename to crash.log.old and start fresh
        try {
          const stat = fs.statSync(logFile);
          if (stat.size > CRASH_LOG_MAX_BYTES) {
            const oldFile = path.join(logDir, "crash.log.old");
            try {
              fs.unlinkSync(oldFile);
            } catch (_ue) {
              // ENOENT = no previous rotation (the common first-rotation case) — expected.
              // Anything else (EBUSY/EPERM/EACCES) is what silently breaks rotation later:
              // on Windows renameSync() does NOT overwrite, so a stale crash.log.old makes
              // the rename below throw, rotation is skipped, and the 50MB cap stops holding.
              if (_diagCode(_ue) !== "ENOENT" && _diagOnce("unlink:" + _diagCode(_ue))) {
                logger.warn(
                  `[crash-zone] unlinkSync(crash.log.old) failed (${_diagCode(_ue)}) — rotation may be skipped, 50MB cap unenforced`,
                );
              }
            }
            fs.renameSync(logFile, oldFile);
          }
        } catch (_se) {
          // ENOENT = normal first-crash case (no crash.log yet). Anything else
          // (EACCES/EPERM/EBUSY) means rotation is skipped and the cap is unenforced.
          if (_diagCode(_se) !== "ENOENT" && _diagOnce("stat:" + _diagCode(_se))) {
            logger.warn(
              `[crash-zone] statSync(crash.log) failed (${_diagCode(_se)}) — rotation skipped, 50MB cap unenforced`,
            );
          }
        }
        fs.appendFileSync(logFile, entry);
      } catch (_fe) {
        /* best effort — but a swallow here means THIS crash never reaches disk */
        if (_diagOnce("append:" + _diagCode(_fe))) {
          logger.error(
            `[crash-zone] CRASH LOG WRITE FAILED (${_diagCode(_fe)}) — entry lost: YOY ${prefix}: ${String(detail).slice(0, 200)}`,
          );
        }
      }
    } finally {
      _crashLogWriting = false;
    }
  }

  return { writeCrashLog, CRASH_LOG_MAX_BYTES };
}

module.exports = { createCrashZone };
