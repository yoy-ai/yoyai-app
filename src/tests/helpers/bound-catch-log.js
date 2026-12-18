/**
 * Single owner for bounded catch-side logging in TESTS — the test-side twin of
 * _boundCatchLog (src/tool-handlers/executor-files-memory-family.js, PR #3731).
 *
 * Why this exists: PR #3733 converted 3 empty catches into bounded logs but
 * hand-wrote a private console.warn at each site — 3 drifted copies of the
 * #3731 mechanism (two payloads as `_err && _err.code ? _err.code : _err && _err.message`,
 * one as `_err && _err.message`, none sliced, each with its own tag-splicing).
 * A fix to the payload rule in one could never reach the other two.
 *
 * Contract: ONE payload rule — err.code || err.message || String(err), sliced
 * to 120 chars (bounded, like the production owner's 80) — prefixed by [tag],
 * followed by any per-site context. Log lines only; no behaviour depends on
 * them (verified 2026-11-18: nothing pins these strings).
 */
export function boundCatchLog(tag, err, ...context) {
  const payload = ((err && (err.code || err.message)) || String(err)).slice(0, 120);
  console.warn(`[${tag}]`, ...context, payload);
}
