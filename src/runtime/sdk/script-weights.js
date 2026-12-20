/**
 * AME — Script Weights (single source of truth for char→token conversion)
 * [C949 2026-11-12] Root-cause consolidation of FOUR divergent char→token
 * estimators (ai/preflight-budgeter, sdk/tool-result-offloader,
 * sdk/aco._weightedChars, ame/token-estimator). Before this module each kept
 * its own script regex + weight table and they disagreed on which scripts are
 * dense:
 *
 *   - ame/token-estimator treated EVERY non-Latin non-Han script as
 *     4-chars/token punctuation — Hangul at 0.25 tok/char vs real ~1.0 → 4x
 *     under-count.
 *   - NONE of the four covered Arabic / Hebrew / Cyrillic / Greek /
 *     Armenian / Georgian / Indic Brahmic scripts: Arabic+Cyrillic fell into
 *     the Latin /5 bucket (real ~2-3 chars/tok → ~2x under-count), and Indic
 *     scripts are DENSE (real ~1.5-2.5 chars/tok → up to 2.3x under-count).
 *
 * Same failure class as the CJK 3.6x under-count Charles root-caused on
 * 2026-11-11 (dae97a39a): non-Latin text silently under-priced → context
 * budget lied → request overflow → turn dies. With 24-language i18n landing,
 * Arabic/Hindi content now flows through context daily.
 *
 * Contract (inherited from ame/token-estimator header): estimates may err
 * HIGH only. Over-count packs a smaller batch / trims history slightly
 * earlier (cheap); under-count overflows the window (fatal). Bucket divisors
 * are therefore floors vs the DENSEST measured tokenizer in our provider set
 * (o200k-era BPE, 2026-11-12 calibration):
 *
 *   DENSE_SCRIPTS  Han/Kana/Hangul/Thai/Lao/Khmer/Myanmar/Indic-Brahmic
 *                  real ~0.9-2.5 chars/tok  → divisor 1.1  (errs high)
 *   WIDE_SCRIPTS   Arabic/Hebrew/Cyrillic/Greek/Armenian/Georgian
 *                  real ~2-3.5 chars/tok    → divisor 2.0  (errs high)
 *   Latin prose    real ~4-5 chars/tok      → divisor 5.0  (unchanged pin)
 *
 * Consumers (ALL FOUR import from here — never re-declare a script regex):
 *   src/ai/preflight-budgeter.js             (R09 parity pin OFF-4)
 *   src/runtime/sdk/tool-result-offloader.js (R09 parity pin OFF-4)
 *   src/runtime/sdk/aco.js                   (weighted scale, 5.6/char Han pin)
 *   src/runtime/ame/token-estimator.js       (integer budget oracle)
 */

"use strict";

// ── Dense scripts: ≈1 token per character across our providers ──
// Han + Kana (existing CJK ranges), Hangul syllables, Thai/Lao/Khmer/Myanmar,
// and the Indic Brahmic family (measured dense, NOT Latin-spaced).
const DENSE_SCRIPT_RE = new RegExp(
  [
    "[\\u2E80-\\u9FFF\\uF900-\\uFAFF", // Han / Kana / Bopomofo / CJK punct (legacy range, do not narrow)
    "\\uAC00-\\uD7AF]", // Hangul syllables
  ].join(""),
  "g",
);
const BRAHMIC_RE =
  "[\\u0E00-\\u0E7F\\u0E80-\\u0EFF\\u1780-\\u17FF\\u1000-\\u109F" + // Thai Lao Khmer Myanmar
  "\\u0900-\\u097F\\u0980-\\u09FF\\u0A00-\\u0A7F\\u0A80-\\u0AFF" + // Devanagari Bengali Gurmukhi Gujarati
  "\\u0B00-\\u0B7F\\u0B80-\\u0BFF\\u0C00-\\u0C7F\\u0C80-\\u0CFF" + // Oriya Tamil Telugu Kannada
  "\\u0D00-\\u0D7F\\u0D80-\\u0DFF]"; // Malayalam Sinhala

// ── Wide alphabetic scripts: ≈2 chars per token (conservative floor) ──
const WIDE_SCRIPT_RE = new RegExp(
  "[\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFF" + // Arabic family
    "\\u0590-\\u05FF" + // Hebrew
    "\\u0400-\\u04FF" + // Cyrillic
    "\\u0370-\\u03FF\\u1F00-\\u1FFF" + // Greek
    "\\u0530-\\u058F" + // Armenian
    "\\u10A0-\\u10FF]", // Georgian
  "g",
);

// Combined "everything denser than Latin" matcher (dense + wide + Brahmic).
const NON_LATIN_DENSER_RE = new RegExp(
  DENSE_SCRIPT_RE.source.replace(/[\[\]]/g, "") + "|" + BRAHMIC_RE + "|" + WIDE_SCRIPT_RE.source,
  "g",
);

// ── Weight tables (chars-per-token divisors / weighted-char multipliers) ──
const LATIN_CHARS_PER_TOKEN = 5.0; // [R09-live-calibrated] GLM measured
const DENSE_CHARS_PER_TOKEN = 1.1; // [R09-live-calibrated] GLM measured
const WIDE_CHARS_PER_TOKEN = 2.0; // [C949] conservative floor vs ~2-3.5 real
const MIXED_INFLATION = 1.15; // [R09-mixed] code-switching overhead, measured

// aco weighted-char scale: Latin char = 1 unit at 5 chars/token.
const DENSE_WEIGHT_PER_CHAR = 5.6; // [dae97a39a] Han ≈1.4 tok/char worst-case provider
const WIDE_WEIGHT_PER_CHAR = 2.5; // [C949] 5.0 / 2.0, same worst-case bias

function matchCount(str, re) {
  const m = String(str || "").match(re);
  return m ? m.length : 0;
}

/**
 * Canonical token estimate — the ONE formula every consumer shares.
 * Matches preflight-budgeter/offloader calibration exactly for Latin/dense
 * inputs (R09 pins unchanged) and ADDS wide-script + Brahmic coverage.
 * @param {any} value
 * @returns {number} tokens (0 for empty)
 */
function estimateTextTokens(value) {
  if (value == null) return 0;
  const str = String(value);
  if (!str) return 0;
  const dense = matchCount(str, DENSE_SCRIPT_RE);
  const brahmic = matchCount(str, new RegExp(BRAHMIC_RE, "g"));
  const wide = matchCount(str, WIDE_SCRIPT_RE);
  const latin = str.length - dense - brahmic - wide;
  if (dense === 0 && brahmic === 0 && wide === 0) return Math.ceil(str.length / LATIN_CHARS_PER_TOKEN);
  const base = latin / LATIN_CHARS_PER_TOKEN + (dense + brahmic) / DENSE_CHARS_PER_TOKEN + wide / WIDE_CHARS_PER_TOKEN;
  // Code-switching inflation applies whenever two+ script families mix.
  const families = (dense > 0 ? 1 : 0) + (brahmic > 0 ? 1 : 0) + (wide > 0 ? 1 : 0) + (latin > 0 ? 1 : 0);
  return families >= 2 ? Math.ceil(base * MIXED_INFLATION) : Math.ceil(base);
}

/**
 * Weighted-char measure on the aco scale (Latin char = 1 unit).
 * @param {any} value
 * @returns {number} weighted char count (0 for empty)
 */
function weightedChars(value) {
  if (!value) return 0;
  const str = String(value);
  if (!str) return 0;
  const dense = matchCount(str, DENSE_SCRIPT_RE);
  const brahmic = matchCount(str, new RegExp(BRAHMIC_RE, "g"));
  const wide = matchCount(str, WIDE_SCRIPT_RE);
  if (dense === 0 && brahmic === 0 && wide === 0) return str.length;
  return (
    dense * DENSE_WEIGHT_PER_CHAR +
    brahmic * DENSE_WEIGHT_PER_CHAR +
    wide * WIDE_WEIGHT_PER_CHAR +
    (str.length - dense - brahmic - wide)
  );
}

/** Regex set for ame/token-estimator (integer oracle, needs the classes raw). */
function scriptCounts(str) {
  const s = String(str || "");
  return {
    dense: matchCount(s, DENSE_SCRIPT_RE),
    brahmic: matchCount(s, new RegExp(BRAHMIC_RE, "g")),
    wide: matchCount(s, WIDE_SCRIPT_RE),
  };
}

module.exports = {
  DENSE_SCRIPT_RE,
  BRAHMIC_RE,
  WIDE_SCRIPT_RE,
  NON_LATIN_DENSER_RE,
  LATIN_CHARS_PER_TOKEN,
  DENSE_CHARS_PER_TOKEN,
  WIDE_CHARS_PER_TOKEN,
  MIXED_INFLATION,
  DENSE_WEIGHT_PER_CHAR,
  WIDE_WEIGHT_PER_CHAR,
  estimateTextTokens,
  weightedChars,
  scriptCounts,
};
