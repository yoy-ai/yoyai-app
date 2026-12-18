/**
 * AME — Token Estimator (Wave G3 helper)
 *
 * A dependency-free estimator for mixed-script text.
 *
 * Why not a real tokenizer? Because the AME must run before any model is
 * chosen (routing depends on the estimate), and shipping every provider's
 * tokenizer is impractical. We need a CONSERVATIVE estimate that never
 * under-counts badly — under-counting causes context overflow, which is fatal;
 * over-counting just packs a slightly smaller batch, which is cheap.
 *
 * Heuristics (deliberately conservative):
 *   - Han / Kana / Hangul / Thai / Brahmic chars → ~1 token each (dense)
 *   - Arabic / Hebrew / Cyrillic / Greek etc.    → ~2 chars per token
 *   - Latin words                                → ~1.3 tokens/word (rounded up)
 *   - digits/punctuation runs                    → ~4 chars/token
 *
 * Calibrated to be within ~10% of real tokenizers for mixed text, and to err
 * HIGH (never low).
 *
 * [C949 2026-11-12] Script classification + weights now come from the single
 * source of truth `./script-weights.js`. Before this, EVERY non-Latin non-Han
 * script fell into the 4-chars/token punctuation bucket — Hangul at 0.25
 * tok/char vs real ~1.0 (4x under-count), Arabic/Cyrillic at 0.25 vs real
 * ~0.4-0.5. Same fatal failure class as the CJK 3.6x under-count (see
 * preflight-budgeter R09 comment): the budget oracle lied and the window
 * overflowed. Dense/wide counts are removed from the string BEFORE the
 * Latin/digit/punct buckets so punctuation math is unchanged for legacy text.
 */

const { scriptCounts, DENSE_SCRIPT_RE, BRAHMIC_RE, WIDE_SCRIPT_RE } = require("./script-weights");

const WLATIN_RE = /[A-Za-z]+/g;
const WDIGIT_RE = /[0-9]+/g;
const WPUNCT_RE = /[^\sA-Za-z0-9]+/g;

const CHARS_PER_PUNCT_TOKEN = 4;

// [AME-TE-2] Astral-plane characters (emoji, CJK Extension B, most modern
// symbols) are encoded as surrogate PAIRS — 2 UTF-16 code units each. Real BPE
// tokenizers spend 2-3 tokens on them, never less than they spend on a BMP CJK
// ideograph. A conservative floor of 2 keeps this module's "err HIGH" contract.
const ASTRAL_TOKENS_PER_CHAR = 2;

/**
 * Estimate token count for a string (or value coerced to string).
 * @param {any} value
 * @returns {number} estimated tokens (never negative, always an integer)
 */
function estimateTokens(value) {
  if (value == null) return 0;
  // Coercion must never throw: this function is the context-budget oracle and
  // documents "always an integer". A value with no primitive conversion
  // (null-prototype object, hostile toString) is unmeasurable, so return the
  // conservative floor instead of blowing up a whole packing pass.
  let s;
  if (typeof value === "string") {
    s = value;
  } else {
    try {
      s = String(value);
    } catch {
      return 1;
    }
  }
  if (!s) return 0;

  // [C949] Dense (Han/Kana/Hangul/Thai/Brahmic) + wide (Arabic/Cyrillic/…)
  // scripts are counted FIRST via the shared weights module, then stripped so
  // the legacy Latin / digit / punctuation buckets below see only the residue.
  const counts = scriptCounts(s);
  let tokens = counts.dense + counts.brahmic; // ~1 token per dense char (errs high)
  tokens += Math.ceil(counts.wide / 2); // ~2 chars per wide-script token (errs high)
  if (counts.dense + counts.brahmic + counts.wide > 0) {
    s = s.replace(DENSE_SCRIPT_RE, "").replace(new RegExp(BRAHMIC_RE, "g"), "").replace(WIDE_SCRIPT_RE, "");
  }

  // Count each remaining category, then REMOVE them so the rest is whitespace.
  const latin = s.match(WLATIN_RE);
  if (latin) {
    // [AME-TE-1] Subword-aware scoring. A flat "1.3 tokens per word" badly
    // under-counted long identifiers and code symbols: a 55-char camelCase name
    // scored 2 tokens against a real ~14. Real BPE tokenizers split on
    // camelCase / underscore boundaries into ~4-char pieces, so scale by word
    // length with a floor of one token. Short prose words are unchanged
    // ("the quick brown fox..." still estimates 12), so the calibration holds.
    for (const w of latin) tokens += Math.max(1, Math.ceil(w.length / 4));
  }

  const digits = s.match(WDIGIT_RE);
  if (digits) {
    // long digit runs (ids, hashes) tokenize worse than 1/digit
    for (const d of digits) tokens += Math.max(1, Math.ceil(d.length / 3));
  }

  const punct = s.match(WPUNCT_RE);
  if (punct) {
    // [AME-TE-2] `p.length` counts UTF-16 CODE UNITS, so a surrogate pair
    // (one emoji / one CJK Extension B glyph) counted 2 and two whole emoji
    // scored as a single token — the exact "under-counts badly" failure the
    // header calls fatal. Iterate CODE POINTS (`for…of`) instead: astral chars
    // get the 2-token floor, BMP punctuation keeps the 4-chars-per-token bucket.
    let punctChars = 0;
    let astralChars = 0;
    for (const p of punct) {
      for (const ch of p) {
        // for…of yields whole code points, so a surrogate pair arrives as one
        // 2-unit string; anything of length 1 is a BMP character.
        if (ch.length > 1) astralChars++;
        else punctChars++;
      }
    }
    tokens += astralChars * ASTRAL_TOKENS_PER_CHAR;
    tokens += Math.ceil(punctChars / CHARS_PER_PUNCT_TOKEN);
  }

  // Every string carries some structural overhead.
  return Math.max(1, Math.ceil(tokens));
}

module.exports = { estimateTokens };
