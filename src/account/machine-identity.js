/**
 * YOY Developer: Machine Identity
 *
 * Anonymous, stable, per-machine identifier. This is what lets the Free tier
 * exist WITHOUT forcing an account at download time (Launch Bible v2.0 §3):
 *
 *   - the 14-day full-access clock is bound to the MACHINE, not the email,
 *     so re-downloading with a fresh Google account does not restart the trial;
 *   - the owner may still claim the account later (link → Google 1-click) and
 *     carry the accumulated memory + remaining clock with them.
 *
 * Guarantees:
 *  - Stable across app restarts and upgrades (persisted to disk).
 *  - Never contains PII: sha256(salt + hostname + username + platform + arch)
 *    plus a persisted random salt. Not reversible, not shared with third
 *    parties, not used for advertising.
 *  - Falls back to an ephemeral id if disk is read-only so the app never
 *    crashes at startup.
 */

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const logger = require("../runtime/logger.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

const FILE_NAME = "machine-identity.json";

let _cached = null;

/**
 * Single owner for "which directory holds persisted yoyai state" across the
 * account stack — before 2026-11-13 seven drifted copies of this same
 * Electron-userData -> OS-app-data ladder lived in account/*.js. Electron's
 * userData when available (respects portable/multi-instance builds);
 * `tag` keeps the debug log attributable to the caller.
 */
function resolveAppDataDir(explicitDir, tag = "AppData") {
  if (explicitDir) return explicitDir;
  try {
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") {
      return app.getPath("userData");
    }
  } catch (e) {
    logger.debug?.(`[${tag}] Electron userData unavailable, using OS path: ${e.message}`);
  }
  const home = os.homedir() || ".";
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "yoyai");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "yoyai");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "yoyai");
}

/** Raw hardware/OS fingerprint inputs. Deliberately coarse + non-identifying. */
function _fingerprintInput() {
  let username = "unknown";
  try {
    username = os.userInfo().username || "unknown";
  } catch (e) {
    logger.debug?.(`[MachineIdentity] os.userInfo() unavailable: ${e.message}`);
  }
  return [os.hostname() || "yoy", username, process.platform, process.arch].join("|");
}

function _deriveId(salt) {
  return crypto.createHash("sha256").update(`${salt}::${_fingerprintInput()}`).digest("hex").slice(0, 32);
}

function _readState(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.machineId === "string" && parsed.machineId.length === 32) {
      return parsed;
    }
  } catch (e) {
    logger.debug?.(`[MachineIdentity] Identity file unreadable, will recreate: ${e.message}`);
  }
  return null;
}

function _writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomicSync(file, state); // batch150: a dropped identity save forked trial-clock onto an ephemeral machineId
  // [W83] The atomic write creates its temp file with the default umask (0644) and
  // renames it into place, so the salt + machineId ended up world-readable — the
  // batch150 fix silently dropped the owner-only mode this file used to be written
  // with. Re-apply 0600 after the rename (POSIX only; chmod is a no-op on Windows).
  // Same pattern as referral-milestone-claims.js / credential-vault.js.
  try {
    fs.chmodSync(file, 0o600);
  } catch (e) {
    logger.debug?.(`[MachineIdentity] Could not tighten permissions on ${file}: ${e.message}`);
  }
}

/**
 * Return the stable machine identity.
 * @param {{dir?: string, refresh?: boolean}} [opts]
 * @returns {{machineId: string, createdAt: string, source: "disk"|"created"|"ephemeral"}}
 */
function getMachineIdentity(opts = {}) {
  if (_cached && !opts.refresh && !opts.dir) return _cached;

  const dir = resolveAppDataDir(opts.dir, "MachineIdentity");
  const file = path.join(dir, FILE_NAME);

  const existing = _readState(file);
  if (existing) {
    _cached = { machineId: existing.machineId, createdAt: existing.createdAt, source: "disk" };
    return _cached;
  }

  const salt = crypto.randomBytes(24).toString("hex");
  const state = {
    version: 1,
    machineId: _deriveId(salt),
    salt,
    createdAt: new Date().toISOString(),
    note: "Anonymous machine id — no PII, non-reversible. See Launch Bible v2.0 §3.",
  };

  try {
    _writeState(file, state);
    _cached = { machineId: state.machineId, createdAt: state.createdAt, source: "created" };
    logger.info?.(`[MachineIdentity] Created ${state.machineId.slice(0, 8)}… at ${file}`);
    return _cached;
  } catch (e) {
    // Read-only disk / locked profile: keep running with a per-session id.
    logger.warn?.(`[MachineIdentity] Persist failed (${e.message}) — using ephemeral id`);
    _cached = {
      machineId: _deriveId(`ephemeral-${Date.now()}`),
      createdAt: new Date().toISOString(),
      source: "ephemeral",
    };
    return _cached;
  }
}

/** Convenience accessor. */
function getMachineId(opts) {
  return getMachineIdentity(opts).machineId;
}

/** Test helper — clears the in-process cache. */
function _resetCache() {
  _cached = null;
}

module.exports = {
  getMachineIdentity,
  getMachineId,
  resolveAppDataDir,
  _resetCache,
  _deriveId,
  FILE_NAME,
};
