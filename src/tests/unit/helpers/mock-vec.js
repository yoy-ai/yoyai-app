/**
 * mock-vec.js — single owner for the deterministic hash-based 16-dim feature
 * vector used as a stand-in embedder by the email semantic search suites.
 *
 * Why (debt beat 1856, 2026-11-20): four test files each hand-copied this
 * function (email-index-freshness, email-semantic, and the two
 * w-mvf4iq6c-p3 attachment suites). All four bodies were proven
 * byte-identical modulo indentation (sha256 6c7ddf06c89b0e09 normalized)
 * before deletion.
 *
 * The drift risk is not cosmetic: these suites assert RANKING and CACHE
 * FRESHNESS. If one copy's hash constant, dimension count, or L2 norm step
 * changed, that suite would silently assert a different similarity space than
 * its siblings, and a red test would stop meaning "the code changed".
 *
 * Semantics are preserved verbatim from the originals:
 *  - dim = 16, exact (the vector-cache tests depend on the fixed shape)
 *  - h = (h * 31 + charCode) >>> 0   (unsigned, no negative modulo)
 *  - counts are normalised to unit L2 norm; a zero vector yields norm 1 so the
 *    divide is defined rather than producing NaN
 *
 * Scope: tests-only. No production line is touched by owning this helper.
 */

/**
 * Build a deterministic 16-dim unit vector for a text blob.
 * @param {string} text input text (lowercased, split on whitespace)
 * @returns {Float32Array} length-16 unit vector
 */
function mockVec(text) {
  const v = new Float32Array(16);
  for (const w of String(text).toLowerCase().split(/\s+/)) {
    let h = 0;
    for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0;
    v[h % 16] += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  for (let i = 0; i < 16; i++) v[i] /= norm;
  return v;
}

module.exports = { mockVec };
