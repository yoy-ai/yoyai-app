"use strict";
/**
 * Email sync → USAP write side.
 *
 * WHY [Boss directive 2026-12-23]: the user-situation ledger only ever got a
 * write when someone tapped a reply-card button. Everything else the app knew
 * about the user's inbox — that a sync ran, that N new messages landed, that M
 * are still awaiting a reply — never reached the registry, so the next session
 * started blind and re-asked questions the app could already answer.
 *
 * This is the missing automatic write: one bounded line per sync that actually
 * brought mail in. No new storage, no new file — it rides the existing
 * situation-actions ledger (TTL + MAX_ENTRIES + coalescing already bound it).
 *
 * Never throws: every path is try/catch'd and fails open.
 */

const MAX_SUMMARY = 160;

/** Coerce any counter shape into a non-negative int. */
function _n(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Pull the "how much new mail" number out of a sync result.
 * Both sync paths (Gmail API + IMAP) return `{ processed, skipped, errors }`;
 * older callers sometimes nest them under `folders[]`.
 * @returns {{processed:number, skipped:number, errors:number}}
 */
function _counters(result) {
  if (!result || typeof result !== "object") return { processed: 0, skipped: 0, errors: 0 };
  let processed = _n(result.processed);
  let skipped = _n(result.skipped);
  let errors = _n(result.errors);
  if (Array.isArray(result.folders)) {
    for (const f of result.folders) {
      if (!f || typeof f !== "object") continue;
      processed += _n(f.processed);
      skipped += _n(f.skipped);
      errors += _n(f.errors);
    }
  }
  return { processed, skipped, errors };
}

/**
 * Record one sync into the USAP ledger when it actually brought mail in.
 *
 * @param {object} result   sync result (either transport)
 * @param {object} [opts]   { account }
 * @returns {{recorded:boolean, processed:number, reason?:string}}
 */
function recordSyncToUsap(result, opts = {}) {
  try {
    const { processed, errors } = _counters(result);
    if (processed <= 0) {
      return { recorded: false, processed: 0, reason: "no-new-mail" };
    }

    const actions = require("../runtime/sdk/situation-actions");
    if (!actions || typeof actions.record !== "function") {
      return { recorded: false, processed, reason: "no-ledger" };
    }

    const account = String(opts.account || "").trim();
    const who = account ? ` (${account})` : "";
    const errBit = errors > 0 ? ` · ${errors} error${errors === 1 ? "" : "s"}` : "";
    // Stable summary → the ledger coalesces repeats instead of appending a line
    // per sync. The counts therefore read as "this happened N times", which is
    // the signal the next session needs.
    const summary = `Email synced — ${processed} new message${processed === 1 ? "" : "s"}${who}${errBit}`.slice(
      0,
      MAX_SUMMARY,
    );

    actions.record({
      type: "email",
      site: "email",
      account,
      summary,
      outcome: errors > 0 ? "partial" : "ok",
    });

    try {
      const reg = require("../runtime/sdk/user-situation-registry");
      if (reg && typeof reg.invalidate === "function") reg.invalidate();
    } catch (e) {
      console.debug("[sync-usap] invalidate skipped:", (e && e.message) || e); // fail-open
    }

    return { recorded: true, processed };
  } catch (e) {
    console.debug("[sync-usap] record skipped:", (e && e.message) || e); // fail-open
    return { recorded: false, processed: 0, reason: "error" };
  }
}

module.exports = { recordSyncToUsap, _counters };
