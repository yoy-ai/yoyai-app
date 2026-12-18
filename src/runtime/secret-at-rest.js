/**
 * secret-at-rest.js — R06-F001
 *
 * The SAVE path (main.js saveConfig) encrypted secrets only inside
 * `safeStorage.isEncryptionAvailable()` guards. file-keyring.encryptString()
 * was never called anywhere on the write side — only the READ side
 * (_decryptKeys, internal-provider-router) used it.
 *
 * Consequence: on a Keychain-less session (SSH / headless — the exact scenario
 * file-keyring.js was written for) a key entered or edited in the UI was
 * persisted to config.json as PLAINTEXT, while file-keyring.js documents a
 * "three layers of defence" contract and the read path already claims to
 * support that same fallback.
 *
 * This module is the single seal step, and it is pure so it can be tested:
 *   - `_cipher` ciphertext is restored exactly as stored (never double-encrypted)
 *   - plaintext + OS keychain available  -> OS encryption
 *   - plaintext + keychain unavailable   -> machine-local keystore blob
 *   - plaintext + neither available      -> reported, never silently "sealed"
 */

/**
 * @param {object} cfg   config clone that is about to be written to disk (mutated)
 * @param {object} opts
 * @param {boolean} opts.safeStorageAvailable
 * @param {Function|null} opts.safeStorageEncrypt  (plain) -> Buffer|string
 * @param {Function|null} opts.keystoreEncrypt     (plain, dataDir) -> string|null ("yoyfs1|…")
 * @param {string|null} opts.dataDir
 * @returns {{sealedWithKeychain:number,sealedWithKeystore:number,restoredCipher:number,alreadySealed:number,unsealed:string[]}}
 */
function sealSecretsForDisk(cfg, opts = {}) {
  const { safeStorageAvailable = false, safeStorageEncrypt = null, keystoreEncrypt = null, dataDir = null } = opts;

  const stats = {
    sealedWithKeychain: 0,
    sealedWithKeystore: 0,
    restoredCipher: 0,
    alreadySealed: 0,
    unsealed: [],
  };
  if (!cfg || typeof cfg !== "object") return stats;

  function seal(holder, field, label) {
    if (!holder || typeof holder !== "object") return;

    // (a) ciphertext that was blanked/locked on read: write it back verbatim.
    if (holder._cipher) {
      if (field === "key") {
        const cipher = holder._cipher;
        for (const k of Object.keys(holder)) delete holder[k];
        holder.key = cipher;
        holder._encrypted = true;
      } else {
        holder[field] = holder._cipher;
        holder._encrypted = true;
        delete holder._cipher;
        delete holder._locked;
      }
      stats.restoredCipher++;
      return;
    }

    const value = holder[field];
    if (typeof value !== "string" || value.length === 0) return;
    if (holder._encrypted) {
      stats.alreadySealed++;
      return;
    }

    // (b) OS keychain first — it is the system of record when present.
    if (safeStorageAvailable && typeof safeStorageEncrypt === "function") {
      try {
        const enc = safeStorageEncrypt(value);
        holder[field] = Buffer.from(enc).toString("base64");
        holder._encrypted = true;
        stats.sealedWithKeychain++;
        return;
      } catch (_) {
        /* intentional: OS keychain encrypt failed — fall through to the
         * machine-local keystore (layered defence, non-fatal at this layer) */
      }
    }

    // (c) R06-F001: machine-local keystore — this is the branch that was missing.
    if (typeof keystoreEncrypt === "function") {
      try {
        const blob = keystoreEncrypt(value, dataDir);
        if (blob) {
          holder[field] = blob;
          holder._encrypted = true;
          stats.sealedWithKeystore++;
          return;
        }
      } catch (_) {
        /* intentional: keystore failed — fall through to stats.unsealed[]
         * reporting so the caller never sees a silently-pretend-sealed secret */
      }
    }

    // (d) nothing could seal it.
    //
    // [2026-11-22 19:02] ROOT CAUSE of a launch-security hole: this branch used to only push the label onto
    // stats.unsealed[] and LEAVE THE PLAINTEXT IN PLACE, and config-store's caller merely console.warn'd — so on a machine
    // where the OS keychain is unavailable AND the local keystore cannot seal (SSH session with a locked keychain, a
    // damaged keyring), every provider key was written to config.json in cleartext under a warning nobody reads.
    // "Reported, never silently sealed" (the file's own header) was half true: it reported, and then sealed nothing.
    // Now the plaintext is REMOVED from the object that is about to be written, and the removal is recorded so the caller
    // can tell the user. The value stays in memory for the running session (config-store keeps its own copy), so nothing
    // breaks — but it cannot reach the disk unencrypted.
    stats.unsealed.push(label);
    try {
      if (holder._cipher) return; // nothing plaintext to strip
      delete holder[field];
      holder._encrypted = false;
      holder._sealedFailed = true;
    } catch (_) {
      /* deleting a field cannot throw on a plain object; keep the branch so a frozen object does not crash the save.
       * Recorded rather than swallowed: a frozen holder means the plaintext stayed in memory-only and the caller's
       * "unsealed" count still owes the user a notice, so the fact that we could not strip it must be visible. */
      stats.stripFailed = (stats.stripFailed || 0) + 1;
    }
  }

  if (Array.isArray(cfg.apiKeys)) {
    cfg.apiKeys = cfg.apiKeys.map((k, i) => {
      const copy = { ...k };
      seal(copy, "key", `apiKeys[${i}]`);
      return copy;
    });
  }
  if (cfg.security && cfg.security.enhancements) {
    for (const [cat, c] of Object.entries(cfg.security.enhancements)) {
      seal(c, "apiKey", `security.enhancements.${cat}`);
    }
  }
  if (cfg.skills) {
    for (const [cap, c] of Object.entries(cfg.skills)) {
      seal(c, "key", `skills.${cap}`);
    }
  }
  const ce = cfg.advanced && cfg.advanced.localAI && cfg.advanced.localAI.customEndpoint;
  if (ce) seal(ce, "key", "advanced.localAI.customEndpoint");

  return stats;
}

module.exports = { sealSecretsForDisk };
