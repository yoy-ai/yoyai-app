// telegram-poll-lock.js
// Cross-instance getUpdates singleton lock (Plan B, 2026-10-24) + LIFTED
// 2026-10-28 out of telegram.js to keep the file under the r37 G5 red line
// (40,960B). Same prototype-wiring mixin house style as
// telegram-media-methods.js, so the bodies stay byte-identical in spirit.
//
// Root cause this fixes: two YOY instances long-polled the SAME bot token and
// Telegram serves getUpdates round-robin, so ONE user message could be ingested
// by BOTH instances -> duplicate replies (proven 2026-10-24, PIDs 73838/74012
// sharing one token). The lock is a file keyed by a bot-token hash under
// ~/YOY/shared/locks/, shared across every instance on the machine.
//
// Contract: a non-owner keeps every other capability (send, media, tools); it
// only skips getUpdates. The owner heartbeats on every successful poll, and a
// stale lock (no heartbeat for STALE_MS, or dead PID) is stolen automatically,
// so failover needs no manual intervention.
"use strict";

const logger = require("../runtime/logger.js");
const boundary = require("../runtime/util/boundary-fs");
const { _fsTarget } = require("../runtime/util/fs-target");

const STALE_MS = 90000;
// Bounded warn-once budget: a lock failure repeats on every poll/watchdog tick
// (20s), so un-deduped logging would flood the log and hide the real cause.
const WARN_SITES_MAX = 12;

// Node gives us the only actionable part of a lock error: EPERM means the PID
// EXISTS but belongs to another user (a root-run instance), ESRCH means it is
// truly gone. Collapsing both into "dead" is what steals a live lock.
function errCode(e) {
  return (e && (e.code || e.name)) || "unknown";
}

// ─── fs single owner ─────────────────────────────────────────────────────
// security/detect-non-literal-fs-filename choke point for this module. The
// rule stays ON for src/chatroom/** (input-facing boundary), so every fs
// call in this file goes through ONE audited owner family instead of raw
// calls at scattered sites (house form per #3351 plugin-slot-manager):
//   _fsTarget(): rejects non-string / empty / NUL-containing paths (NUL
//     truncates paths inside native code). Lock paths here are built
//     locally from homedir() + a sha1 token-hash prefix, never from user
//     input, so an invalid target is programmer error: it throws into the
//     caller's existing try/catch, which already reports a bounded warn —
//     no change to any reachable behaviour.

function _fsMkdir(p) {
  return boundary.mkdirp(_fsTarget(p)); // recursive:true == owner mkdirp
}

function _fsWriteFile(p, data) {
  return boundary.write(_fsTarget(p), data);
}

function _fsExists(p) {
  try {
    return boundary.exists(_fsTarget(p));
  } catch (_) {
    return false; // keep existsSync's never-throw contract
  }
}

function _fsReadFile(p) {
  return boundary.read(_fsTarget(p), "utf8");
}

function _fsUnlink(p) {
  return boundary.remove(_fsTarget(p));
}

function applyTelegramPollLock(TelegramHandler) {
  TelegramHandler.prototype._TG_LOCK_STALE_MS = STALE_MS;
  TelegramHandler.prototype._telegramLockOwned = false;
  TelegramHandler.prototype._telegramLockSuppressed = false;
  TelegramHandler.prototype._telegramLockWarned = null;

  // Returns true only the first time a given (site, detail) pair is seen.
  TelegramHandler.prototype._telegramLockNote = function (site, detail) {
    if (!this._telegramLockWarned) this._telegramLockWarned = new Set();
    const key = site + "|" + String(detail);
    if (this._telegramLockWarned.has(key)) return false;
    if (this._telegramLockWarned.size >= WARN_SITES_MAX) return false;
    this._telegramLockWarned.add(key);
    return true;
  };

  TelegramHandler.prototype._telegramLockPath = function () {
    try {
      const crypto = require("crypto");
      const h = crypto
        .createHash("sha1")
        .update(String(this.botToken || ""))
        .digest("hex")
        .slice(0, 12);
      return require("path").join(require("os").homedir(), "YOY", "shared", "locks", "tg-poll-" + h + ".lock");
    } catch (e) {
      // Same bound as the other lock sites: path-building failures previously
      // vanished into a silent catch-underscore (return null, reason eaten),
      // the exact shape this file's own G7 pin forbids. Fail-closed is kept
      // (null = this instance never polls), only the reason survives now.
      if (this._telegramLockNote("path", errCode(e))) {
        logger.warn(
          "[Telegram] Poll lock path build failed (" +
            errCode(e) +
            ") - this instance will NOT poll until the path resolves.",
        );
      }
      return null;
    }
  };

  TelegramHandler.prototype._telegramLockWrite = function () {
    const p = this._telegramLockPath();
    if (!p) return;
    try {
      _fsMkdir(require("path").dirname(p));
      _fsWriteFile(
        p,
        JSON.stringify({ pid: process.pid, ts: Date.now(), name: process.env.YOY_INSTANCE || "unknown" }),
      );
    } catch (e) {
      // Fail-open (polling continues) but NOT silent: an unpersisted lock means
      // this instance believes it owns getUpdates while the file on disk says
      // otherwise, so a second instance can take over and duplicate every reply.
      if (this._telegramLockNote("write", errCode(e))) {
        logger.warn(
          "[Telegram] Poll lock write failed (" +
            errCode(e) +
            ") at " +
            p +
            " - ownership is unpersisted; another instance may take over this token and duplicate replies.",
        );
      }
    }
  };

  TelegramHandler.prototype._telegramLockAcquire = function () {
    const p = this._telegramLockPath();
    if (!p) return false; // no lock infra -> don't poll (fail-closed)
    try {
      if (_fsExists(p)) {
        let live = true;
        try {
          const d = JSON.parse(_fsReadFile(p));
          if (d.pid === process.pid)
            live = false; // our own stale file
          else if (Date.now() - (d.ts || 0) > this._TG_LOCK_STALE_MS) live = false;
          else {
            try {
              process.kill(d.pid, 0);
              live = true;
            } catch (e) {
              // EPERM = the PID exists but is owned by another user (e.g. a
              // root-launched instance). Treating that as dead steals a LIVE lock
              // and re-opens the exact duplicate-reply bug this file exists to
              // prevent, so only "no such process" (or an unknown code) is dead.
              const code = errCode(e);
              // EPERM = alive (not ours to kill, but definitely running).
              // ESRCH / anything else = unprovable / dead -> stale takeover is safe.
              live = code === "EPERM";
              if (this._telegramLockNote("probe", code)) {
                logger.warn(
                  "[Telegram] Poll lock PID probe on " +
                    d.pid +
                    " failed (" +
                    code +
                    ") - treating holder as " +
                    (live ? "ALIVE, not stealing the lock" : "dead, lock can be stolen"),
                );
              }
            }
          }
        } catch (e) {
          // Corrupt or unreadable lock file: no live owner can be proven, so the
          // steal path is correct — but say so, else "duplicate replies came
          // back" is undebuggable.
          live = false;
          if (this._telegramLockNote("parse", errCode(e))) {
            logger.warn(
              "[Telegram] Poll lock file unreadable (" +
                errCode(e) +
                ") at " +
                p +
                " - treating as stale and taking over polling.",
            );
          }
        }
        if (live) return false;
      }
      this._telegramLockWrite();
      this._telegramLockOwned = true;
      return true;
    } catch (_) {
      return false;
    }
  };

  TelegramHandler.prototype._telegramLockHeartbeat = function () {
    if (!this._telegramLockOwned) return;
    this._telegramLockWrite();
  };

  TelegramHandler.prototype._telegramLockRelease = function () {
    this._telegramLockOwned = false;
    const p = this._telegramLockPath();
    if (!p) return;
    try {
      const d = JSON.parse(_fsReadFile(p));
      if (d.pid === process.pid) _fsUnlink(p);
    } catch (e) {
      // Orphan lock stays behind; the 90s stale takeover recovers it, so this
      // stays fail-open — only the reason was being destroyed.
      if (this._telegramLockNote("release", errCode(e))) {
        logger.warn(
          "[Telegram] Poll lock release failed (" +
            errCode(e) +
            ") at " +
            p +
            " - orphan lock left behind; stale takeover (" +
            this._TG_LOCK_STALE_MS +
            "ms) will recover it.",
        );
      }
    }
  };

  // startPolling() gate: true = this instance may poll, false = someone else owns it.
  TelegramHandler.prototype._telegramPollLockGate = function () {
    if (!this._telegramLockAcquire()) {
      if (!this._telegramLockSuppressed) {
        this._telegramLockSuppressed = true;
        logger.info(
          "[Telegram] Poll lock held by another instance - this instance will NOT poll (prevents duplicate replies). Watchdog retries every 20s.",
        );
      }
      return false;
    }
    if (this._telegramLockSuppressed) {
      this._telegramLockSuppressed = false;
      logger.info("[Telegram] Poll lock acquired - this instance is now the live poller.");
    }
    return true;
  };
}

module.exports = { applyTelegramPollLock, STALE_MS };
