/**
 * temporal-validity.js — Bi-temporal validity for memory records (Zep-style)
 * ─────────────────────────────────────────────────────────────────────────────
 * Step 2 of the next-actions ledger (2026-11-08).
 *
 * Adds ADDITIVE validity metadata to memory records:
 *   valid_at    — ISO timestamp; fact became true at this moment (default: write time)
 *   invalid_at  — ISO timestamp; fact stopped being true (null = still valid)
 *   superseded_by — key of the newer record that replaced this fact
 *
 * Design invariants:
 *   1. ADDITIVE ONLY — records without these fields behave exactly as before.
 *   2. FAIL-OPEN — any parse/read error ⇒ record treated as currently valid.
 *      A broken timestamp must never hide a memory.
 *   3. KILL SWITCH — YOY_TEMPORAL_VALIDITY=off disables stamping, supersede
 *      and expiry filtering in one switch. Zero behaviour change when off.
 *   4. NO GLOBALS — every function receives its inputs; unit-testable pure.
 *
 * @module memory/temporal-validity
 */

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

const FIELD_VALID = "valid_at";
const FIELD_INVALID = "invalid_at";
const FIELD_SUPERSEDED_BY = "superseded_by";

/** Kill switch: true ⇒ feature fully enabled (default). */
function temporalEnabled() {
  return process.env.YOY_TEMPORAL_VALIDITY !== "off";
}

/** @returns {string|null} ISO string or null when unparseable */
function _toIso(input) {
  if (input instanceof Date) {
    return isNaN(input.getTime()) ? null : input.toISOString();
  }
  if (typeof input !== "string" || !input.trim()) return null;
  const d = new Date(input);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Stamp an entry (in place) with validity fields. Additive — existing
 * fields on the entry are never removed or overwritten except the three
 * validity fields themselves.
 *
 * @param {object} entry — memory record (mutated)
 * @param {{ validAt?: string|Date, invalidAt?: string|Date|null, supersededBy?: string }} [opts]
 * @returns {object} the same entry (for chaining)
 */
function stampValidity(entry, opts = {}) {
  if (!entry || typeof entry !== "object") return entry;
  if (!temporalEnabled()) return entry;

  // Explicit valid_at wins; garbage falls back; otherwise preserve existing; otherwise write-time.
  if (opts.validAt !== undefined) {
    const v = _toIso(opts.validAt);
    if (v) entry[FIELD_VALID] = v;
  }
  if (!entry[FIELD_VALID]) {
    entry[FIELD_VALID] = entry.updatedAt || entry.createdAt || new Date().toISOString();
  }

  if (opts.invalidAt !== undefined) {
    const inv = _toIso(opts.invalidAt);
    entry[FIELD_INVALID] = inv; // null = clear (fact re-validated)
  }

  if (opts.supersededBy !== undefined && opts.supersededBy !== null) {
    const k = String(opts.supersededBy).trim();
    if (k) entry[FIELD_SUPERSEDED_BY] = k;
  }

  return entry;
}

/**
 * Is this record currently valid at time `at`?
 * FAIL-OPEN: missing record, missing/garbage invalid_at ⇒ true.
 *
 * @param {object|null} entry — memory record
 * @param {string|Date} [at] — evaluation instant (default: now)
 * @returns {boolean}
 */
function isCurrentlyValid(entry, at = new Date()) {
  if (!temporalEnabled()) return true;
  if (!entry || typeof entry !== "object") return true;

  // snake_case is canonical (Zep-style); camelCase accepted as alias —
  // different write paths may stamp either spelling; fail-open if neither.
  const raw = entry[FIELD_INVALID] ?? entry.invalidAt;
  if (!raw) return true; // no expiry recorded ⇒ valid (additive compat)

  const inv = _toIso(raw);
  if (!inv) return true; // garbage stamp ⇒ fail-open

  const now = at instanceof Date ? at : _toIso(at) ? new Date(at) : new Date();
  if (isNaN(now.getTime())) return true;

  return now.getTime() < new Date(inv).getTime();
}

/**
 * Mark an old record as no-longer-valid (its fact was replaced).
 * Fail-soft: any error ⇒ returns false, never throws, never corrupts.
 *
 * @param {string} memDir — memories directory
 * @param {string} oldKey — record being superseded
 * @param {string} newKey — record that replaces it
 * @param {string|Date} [at] — when the old fact stopped being true (default now)
 * @returns {boolean} true if old record was stamped
 */
function supersede(memDir, oldKey, newKey, at = new Date()) {
  if (!temporalEnabled()) return false;
  try {
    if (!memDir || !oldKey || !newKey) return false;
    if (String(oldKey).trim() === String(newKey).trim()) return false; // self-update, not supersede

    const file = path.join(memDir, `${String(oldKey).trim()}.json`);
    if (!fs.existsSync(file)) return false;

    const raw = fs.readFileSync(file, "utf8");
    let rec;
    try {
      rec = JSON.parse(raw);
    } catch (_) {
      return false; // corrupt record — leave untouched (fail-soft)
    }

    stampValidity(rec, { invalidAt: at, supersededBy: String(newKey).trim() });

    writeFileAtomicSync(file, JSON.stringify(rec, null, 2));
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  FIELD_VALID,
  FIELD_INVALID,
  FIELD_SUPERSEDED_BY,
  temporalEnabled,
  stampValidity,
  isCurrentlyValid,
  supersede,
};
