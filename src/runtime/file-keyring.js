/**
 * file-keyring.js — Keychain-less safeStorage fallback for SSH/headless agents.
 *
 * WHY THIS EXISTS (2026-09-12 outage):
 *   Electron safeStorage uses macOS Keychain. Processes launched over SSH have
 *   no Keychain session → safeStorage.isEncryptionAvailable() returns false or
 *   decryptString() throws. Commit e7930dd8 then blanked every key to "" +
 *   _locked:true ("ciphertext must never leak"), and internal-provider-router
 *   filtered _locked keys out → SSH agents (Eric/Fay/David on Mac mini) lost
 *   ALL LLM providers and went brain-dead mid-task.
 *
 * THE FIX (three layers, defence in depth):
 *   1. THIS FILE — a symmetric AES-256-GCM file keystore. When Keychain is
 *      unavailable, keys are sealed to a keystore file next to the app config.
 *      Same machine → same file → keys decrypt fine on SSH relaunch.
 *      On macOS desktop relaunch, Keychain remains the system of record.
 *   2. _decryptKeys (main.js) — on Keychain-unavailable: try file-keyring
 *      decrypt FIRST; only if that also fails, _lock the key (old behaviour).
 *   3. initializeFromConfig (internal-provider-router.js) — same fallback so
 *      the internal router never starves while keys sit locked.
 *
 * SECURITY NOTES:
 *   - Keystore lives in the OS user profile (same protection boundary as the
 *     config file itself — anyone who can read config can already read the
 *     keystore; the GCM seal stops casual string-grepping of secrets at rest).
 *   - Keys sealed under a device tag + machine-local file; not portable to
 *     other machines by copying the config alone (ciphertext without the
 *     keystore is useless).
 *   - When Keychain IS available, we never write the keystore — Keychain
 *     remains the system of record.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { writeFileAtomicSync } = require("./util/atomic-write");
const logger = require("./logger");

const KEYSTORE_NAME = "yoy-safe-storage-fallback.ks";
const ALGO = "aes-256-gcm";
const MAGIC = "yoyks1";
const MAGIC_BUF = Buffer.from(MAGIC, "utf8");
// YOY instance tag embedded at generation time (identical across all HQ agents
// sharing one machine profile — Eric/Fay/David/Brian all run as "YOY-Brian"):
const DEVICE_TAG = "YOY-Brian";
const FALLBACK_SECRET = crypto.createHash("sha256").update(`${DEVICE_TAG}::${MAGIC}`).digest();

// Fixed 12-byte IV for the KEYSTORE seal only (not for user keys).
const KEYSTORE_IV = Buffer.alloc(12, 7);

// Fixed 12-byte IV for the KEYSTORE seal only (not for user keys).

// Fixed 12-byte IV for the KEYSTORE seal only (not for user keys). This file
// guards secret-at-rest, not network transmission; a fixed IV on a single
// one-time seal is acceptable here. User keys use random IVs (see encryptString).
// Fixed 12-byte IV for the KEYSTORE seal only (not for user keys). This file
// guards secret-at-rest, not network transmission; a fixed IV on a single
// one-time seal is acceptable here. User keys use random IVs (see encryptString).

let _cache = null; // { secret, keystorePath, userDataDir } | null

function _keystorePath(userDataDir) {
  return path.join(userDataDir, "system", KEYSTORE_NAME);
}

/** Load (or lazily create) the fallback keystore file. Returns null on failure. */
function _loadKeystore(userDataDir) {
  if (_cache && _cache.userDataDir === userDataDir) return _cache;
  const ksPath = _keystorePath(userDataDir);
  let secret = null;
  try {
    if (fs.existsSync(ksPath)) {
      const raw = fs.readFileSync(ksPath);
      // Layout: MAGIC || tagLen(1) || tag || ciphertext
      if (raw.length > MAGIC_BUF.length + 1 && raw.subarray(0, MAGIC_BUF.length).equals(MAGIC_BUF)) {
        const tagLen = raw[MAGIC_BUF.length];
        const tag = raw.subarray(MAGIC_BUF.length + 1, MAGIC_BUF.length + 1 + tagLen);
        const ct = raw.subarray(MAGIC_BUF.length + 1 + tagLen);
        try {
          const d = crypto.createDecipheriv(ALGO, FALLBACK_SECRET, KEYSTORE_IV);
          d.setAuthTag(tag);
          secret = Buffer.concat([d.update(ct), d.final()]);
        } catch (e) {
          // [W1110-A67] corrupt/unreadable keystore seal — log before regenerate:
          // a silently regenerated secret permanently bricks every key sealed
          // under the old one (e7930dd8 blanked-keys disease class).
          logger.debug(
            `[FileKeyring] keystore seal unreadable, regenerating (${String(e && e.message).slice(0, 120)}) — previously sealed keys may become undecryptable`
          );
          secret = null; // corrupt keystore → regenerate below
        }
      }
    }
    if (!secret) {
      // First run (or corrupt): generate + seal a fresh random 32B secret
      const newSecret = crypto.randomBytes(32);
      const c = crypto.createCipheriv(ALGO, FALLBACK_SECRET, KEYSTORE_IV);
      const ct = Buffer.concat([c.update(newSecret), c.final()]);
      const tag = c.getAuthTag();
      const blob = Buffer.concat([MAGIC_BUF, Buffer.from([tag.length]), tag, ct]);
      fs.mkdirSync(path.dirname(ksPath), { recursive: true });
      // [AME batch101] was bare fs.writeFileSync — a torn first-write (crash/kill/ENOSPC
      // mid-write) left a partial blob; the next _loadKeystore read a broken seal,
      // regenerated a DIFFERENT secret, and every key sealed under the old secret
      // became permanently undecryptable (the e7930dd8 blanked-keys disease class).
      // Atomic tmp+rename: the keystore is either absent or complete.
      writeFileAtomicSync(ksPath, blob);
      try {
        fs.chmodSync(ksPath, 0o600);
      } catch (e) {
        // [W1110-A67] chmod is best-effort (network FS / exotic perms) — debug trail only.
        logger.debug(`[FileKeyring] chmod 0600 skipped (${String(e && e.message).slice(0, 120)}) — file perms may be looser`);
      } // keep tight perms (best-effort, non-fatal)
      secret = newSecret;
    }
    _cache = { secret, keystorePath: ksPath, userDataDir };
    return _cache;
  } catch (e) {
    return null;
  }
}

/**
 * Encrypt a plaintext string with the fallback keystore.
 * @returns {string|null} base64 blob ("yoyfs1|" prefix) or null on failure
 */
function encryptString(plaintext, userDataDir) {
  const ks = _loadKeystore(userDataDir);
  if (!ks) return null;
  try {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv(ALGO, ks.secret, iv);
    const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
    const tag = c.getAuthTag();
    return "yoyfs1|" + Buffer.concat([iv, tag, ct]).toString("base64");
    // layout: iv(12) || tag(16) || ciphertext
  } catch (e) {
    return null;
  }
}

/**
 * Decrypt a "yoyfs1|..." blob back to plaintext.
 * @returns {string|null} plaintext or null on any failure
 */
function decryptString(blob, userDataDir) {
  if (typeof blob !== "string" || !blob.startsWith("yoyfs1|")) return null;
  const ks = _loadKeystore(userDataDir);
  if (!ks) return null;
  try {
    const raw = Buffer.from(blob.slice(7), "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ct = raw.subarray(28);
    const d = crypto.createDecipheriv(ALGO, ks.secret, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch (e) {
    return null;
  }
}

/** True when a value looks like a fallback-sealed blob. */
function isFallbackBlob(v) {
  return typeof v === "string" && v.startsWith("yoyfs1|");
}

module.exports = {
  encryptString,
  decryptString,
  isFallbackBlob,
};
