"use strict";

/**
 * R06-F001 (2026-10-08): mask secrets echoed back by providers before they
 * reach logs or the UI. Providers echo invalid keys verbatim
 * ("Incorrect API key provided: sk-xxxx..."); the 9/15 incident proved
 * ciphertext ("djEw...") leaked into the chatroom this way.
 *
 * AME PASS6 (2026-10-18): extracted from src/runtime/sdk/agent.js so the real
 * regex chain can be unit-tested directly. Previously the regression suite
 * re-implemented this function inside the test file, which meant the test only
 * ever proved that its own local copy worked — weakening the production masks
 * (or renaming them) could never turn the suite red. The single source of truth
 * now lives here and agent.js imports it.
 *
 * Never relies on the caller: every branch returns a masked string.
 */

function maskSecrets(s) {
  if (!s || typeof s !== "string") return s;
  return s
    .replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, "$1***")
    .replace(/(djEw[A-Za-z0-9+/=]{4})[A-Za-z0-9+/=]+/g, "$1***")
    .replace(/(yoyfs1\|?[A-Za-z0-9+/=]{4})[A-Za-z0-9+/=]+/g, "$1***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1***")
    .replace(/(api[_-]?key[\s"':=]+)[A-Za-z0-9._-]{12,}/gi, "$1***");
}

module.exports = { maskSecrets };
