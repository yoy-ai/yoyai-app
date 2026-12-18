"use strict";
/**
 * locked-keys-error.js — [FIX 2026-10-27]
 *
 * "No AI provider configured" was a LIE whenever the keys merely failed to
 * decrypt: a headless relaunch (SSH / launchd without an Aqua GUI session) loses
 * Keychain access, safeStorage.decryptString() throws, config-store marks every
 * entry `_locked` and blanks the secret, and selectModel used to tell the user to
 * "Add an API key" while their API tab was full of keys. Name the real cause.
 *
 * Lives outside providers.js because that head sits 336B under the 40,960B
 * scanner red line (r48 G5).
 */
function lockedKeysError(apiKeys) {
  const all = Array.isArray(apiKeys) ? apiKeys : [];
  // The _locked flag is the authoritative Keychain-failure signal (config-store
  // sets it when safeStorage.decryptString() throws on a headless relaunch).
  // A key blanked to null/undefined (decrypt threw before the flag was set) also
  // counts as locked. An empty-string key WITHOUT the flag is a user-saved empty
  // entry — that falls through to the "no key" onboarding error (ms-cert), NOT
  // a Keychain lock.
  const n = all.filter((k) => k && (k._locked || (k.provider && k.key == null))).length;
  if (!n) return null;
  return (
    `\u{1F512} ${n} of ${all.length} API keys are locked \u2014 YOY could not read the macOS Keychain. ` +
    `Quit and relaunch YOY from the desktop (not from SSH / a background task), then keys decrypt again.`
  );
}

module.exports = { lockedKeysError };
