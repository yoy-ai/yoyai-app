"use strict";
/**
 * [MS-CERT 10.1.2.10 2026-10-27] "Why did my saved key not work?" diagnostics.
 *
 * Incident: the Store reviewer added an API key, chat still said
 * "No AI provider configured" — 6 rejections under policy 10.1.2.10.
 *
 * Proven cause: selectModel()'s key loop silently `continue`s in four ways —
 *   1. the provider name is not recognised at all,
 *   2. the provider name is misspelt / wrongly cased ("Z.AI" vs "zai"),
 *   3. useFor[] excludes "chat",
 *   4. the key string did not survive save→reload (empty).
 * All four produced the identical, misleading message.
 *
 * This module is DIAGNOSTIC ONLY: it explains why an entry was skipped and
 * canonicalises the provider id so exact-key registry lookups stop missing.
 * It changes no routing decision, and it is deliberately kept out of
 * providers.js — that file sits under a 40,960B architecture red line enforced
 * by r48-providers-data-split.test.js (G5).
 */

const logger = require("../logger.js");
const { COMPAT_PROVIDERS, normalizeProviderId } = require("./providers-data");

/** Canonical provider id for registry lookups; never throws. */
function canonicalizeProviderId(raw) {
  return normalizeProviderId(raw);
}

/**
 * Canonicalise an entry IN PLACE and return the usable provider id, or "" when
 * the entry is too broken to route. Mutating the entry keeps the caller's
 * cascade-failover bookkeeping (which compares entries by signature) coherent.
 */
function canonicalizeProviderEntry(entry) {
  const provider = normalizeProviderId(entry.provider);
  if (!provider) return "";
  if (provider !== entry.provider) {
    logger.warn(
      `[SDK:Providers] Provider id "${entry.provider}" normalised to "${provider}" — update the saved key`,
    );
    entry.provider = provider;
  }
  return provider;
}

/**
 * One call for the "no provider" tail: returns the error to throw, or null when
 * there is nothing to explain. Kept here so providers.js stays under its
 * 40,960B architecture red line (r48 G5).
 */
function unusableKeysError(apiKeys) {
  const diag = buildSavedKeyDiagnostics(apiKeys);
  return diag.length ? buildUnusableKeysError(diag) : null;
}

/** Human-readable reasons why each saved key was skipped. Never throws. */
function buildSavedKeyDiagnostics(apiKeys) {
  const diag = [];
  // [2026-11-29 win#985 port] Accept an OBJECT map as well as an array. Internal
  // callers (routines such as Morning Briefing, DraftEngine) pass config.apiKeys
  // as a {provider: entry} map, and `for (const entry of apiKeys || [])` then
  // threw "(apiKeys || []) is not iterable" - a user-visible "No AI provider
  // available" bubble. Diagnostics must never be the reason a turn fails.
  const entries = Array.isArray(apiKeys)
    ? apiKeys
    : apiKeys && typeof apiKeys === "object"
      ? Object.entries(apiKeys).map(([k, v]) =>
          v && typeof v === "object" ? { provider: k, ...v } : { provider: k, key: v },
        )
      : [];
  for (const entry of entries) {
    if (!entry?.provider) {
      diag.push("an entry has no provider field");
      continue;
    }
    const pid = normalizeProviderId(entry.provider);
    const known =
      pid === "anthropic" || pid === "openai" || pid === "google" || !!COMPAT_PROVIDERS[pid];
    if (!known) {
      diag.push(`provider "${entry.provider}" is not recognised — check spelling and lower-case`);
    } else if (!entry.key && !COMPAT_PROVIDERS[pid]?.local) {
      diag.push(`provider "${entry.provider}" has an EMPTY key — it did not survive save/reload`);
    } else if (Array.isArray(entry.useFor) && entry.useFor.length > 0 && !entry.useFor.includes("chat")) {
      diag.push(`provider "${entry.provider}" is limited to [${entry.useFor.join(", ")}] and excluded from chat`);
    }
  }
  return diag;
}

/**
 * Build the thrown error. The "No AI provider configured" prefix is load-bearing:
 * cascade-failover.js and all-keys-exhausted-response.js both regex-match it.
 * Only the REASON is appended, never the prefix replaced.
 */
function buildUnusableKeysError(diag) {
  console.warn("[SDK:Providers] Saved key(s) exist but none is usable:", diag);
  return new Error(
    `No AI provider configured — ${diag.length} saved key(s) could not be used: ` +
      `${diag.join("; ")}. Fix it in Settings → API Keys, or add a different key.`,
  );
}

module.exports = {
  canonicalizeProviderId,
  canonicalizeProviderEntry,
  buildSavedKeyDiagnostics,
  buildUnusableKeysError,
  unusableKeysError,
};
