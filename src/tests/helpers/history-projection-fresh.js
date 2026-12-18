/**
 * Single owner for history-projection test plumbing — the MOD path constant,
 * the cache-busting fresh require, and the deterministic prose filler.
 *
 * Why this exists: those three bodies were hand-copied across the v6/laneB
 * history-projection suites (dup_name class, the copy-paste-drift family
 * debt-scan.py flags). As of 2026-11-20 three files carried byte-identical
 * `prose` bodies and three carried byte-identical MOD+`freshRequire` pairs —
 * a fix to the module path or the filler rule in one could never reach the
 * others.
 *
 * Contract: identical semantics to the copies it replaces —
 *   - MOD resolves from process.cwd(), exactly as every copy did
 *   - freshHistoryProjection() busts require.cache then requires MOD, for
 *     suites that flip YOY_HISTORY_PROJECTION between cases
 *   - prose(lead, len) always starts with `lead` and is exactly `len` chars
 *
 * Consumers alias at import (`freshHistoryProjection as freshRequire`) so the
 * transform stays one line per site (bound-catch-log.js precedent, PR #3731).
 * The drifted `makeMsgs` copies are NOT folded: their bodies differ on purpose
 * (text vs content field, 60s vs 1s cadence) — different fixtures, not copies.
 */
import path from "path";

const MOD = path.join(process.cwd(), "src/runtime/sdk/history-projection.js");

export function freshHistoryProjection() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

export function prose(lead, len) {
  let s = lead;
  let k = 0;
  while (s.length < len) s += "word" + k++ + " ";
  return s.slice(0, len);
}
