"use strict";
// AME f303 (2026-11-06): hoisted config resolver + truthful failure-status classifier
// moved VERBATIM out of relay.js (804 -> 758 lines) so the host stays under the
// 800-line monster cap. Both symbols are relay-local; relay.js requires them back.
// Source block sha256: 1fddd32a0ee35fdca79cba7c5abcc3678871fc7a2b13d73357254970cf641895
const chatroomFs = require("./chatroom-fs");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger");

// Bounded warn-once: this (map + emsg + prefix) trio was a COPY of
// tools/warn-once-owner.js — that owner names this file as one of its copies.
// Take the shared owner; keep only the tag. Log lines only, no behaviour change.
const { makeWarnOnce, emsg: _emsg } = require("../tools/warn-once-owner");
const _warnOnce = makeWarnOnce("relay-config");

// [FIX 2026-09-15] Hoisted config resolver. The ToolExecutor block below used to
// declare `configLoader` INSIDE a local block, yet two later call sites (engine-
// primary suppression + region config) referenced it across that block boundary →
// ReferenceError, so both code paths silently never ran. Single source, decrypted
// in-memory config first (disk holds safeStorage-encrypted API keys).
function _resolveRelayConfig(relay) {
  try {
    if (relay && relay.config) return relay.config;
  } catch (e) {
    // best-effort cascade: in-memory config unavailable (getter threw) — warn
    // once, then fall through to the disk fallback below, which exists for
    // exactly this case.
    _warnOnce("cfg-memory", "in-memory config getter threw (" + _emsg(e) + ") - cascading to disk fallback");
  }
  try {
    const fs = require("fs");
    const configPath = getPath("config", relay && relay.dataDir);
    if (chatroomFs.existsSync(configPath)) return JSON.parse(chatroomFs.readFileSync(configPath, "utf8"));
  } catch (e) {
    // best-effort cascade: disk config missing/unreadable/corrupt JSON — warn
    // once, then fall through to the fail-safe default below so a broken
    // config file can never unlock the relay.
    _warnOnce("cfg-disk", "disk config unreadable (" + _emsg(e) + ") - cascading to fail-safe lockedMode default");
  }
  return { security: { lockedMode: true } };
}

// B1 (2026-09-18): Derive a TRUTHFUL failure status from the real error text.
// Mid-task stream death and cascade-failover reporting used to fabricate
// `status = 429`, so the API health monitor mis-classified every failure as a
// transient rate limit -> short 30 min cooldown -> the dead key got re-picked on
// the next turn and killed that turn too (the "agent stops mid-task" storm).
// Auth / billing / quota / model-not-found failures now reach the classifier with
// their true identity -- or with NO status at all, letting the monitor's
// message-based classifier decide -- so money-type failures go DEAD with the long
// cooldown they deserve instead of a 30 minute slap on the wrist.
function _deriveFailureStatus(msg) {
  const m = String(msg || "").toLowerCase();
  if (!m) return null;
  if (
    /timeout|timed out|abort|econnrefused|econnreset|enotfound|dns|socket|network|fetch failed|connection (reset|refused|error)/.test(
      m,
    )
  )
    return 0;
  if (
    /invalid api key|incorrect api key|unauthorized|authentication|api key.*(invalid|expired|revoked)|permission denied|not authorised|not authorized/.test(
      m,
    )
  )
    return 401;
  if (/model.*(not found|does not exist|unsupported|decommission|deprecated)/.test(m)) return 404;
  if (/credit_balance_exhausted|insufficient_quota|no credits|exceeded your current quota/.test(m)) return 429;
  if (/quota|insufficient|balance|credit|billing|rate limit|too many|exhaust|exceeded|limit will reset/.test(m))
    return 429;
  return null;
}

// Single owner (fallback-badge): best-effort primary-provider probe — contract pinned by w1110 A63.
function _resolvePrimaryProvider(relay) {
  try {
    const cfg = _resolveRelayConfig(relay);
    const list = cfg?.routing?.priorityList || [];
    const keys = Array.isArray(cfg?.apiKeys) ? cfg.apiKeys : [];
    const ordered = list.length ? list : keys.map((_, i) => `${keys[i]?.provider || ""}:${i}`);
    for (const entry of ordered) {
      const parts = String(entry).split(":");
      const idx = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(idx) && keys[idx] && keys[idx].key) {
        return keys[idx].provider || null;
      }
    }
  } catch (e) {
    // expected: best-effort primary-provider probe — fallback (null) keeps the
    // failover badge active; bounded trail (W1110 A63-1), never rethrows.
    logger.debug(
      "[SmartRouter] primary-provider probe failed — failover badge will still fire: " +
        ((e && e.message) || String(e)),
    );
  }
  return null;
}

module.exports = { _resolveRelayConfig, _deriveFailureStatus, _resolvePrimaryProvider };
