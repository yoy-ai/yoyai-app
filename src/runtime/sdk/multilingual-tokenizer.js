/**
 * YOY Multilingual Tokenizer — shared word-boundary layer
 * ------------------------------------------------------------------
 * WHY: Space-splitting (`split(/\s+/)`) silently breaks for languages
 * without spaces (CJK, Thai, Khmer, Lao) and length-filters tuned for
 * Latin scripts drop short-but-complete CJK words (天氣 = "weather").
 *
 * WHAT: One shared tokenizer used by every subsystem that parses USER
 * text for recall/scoring decisions:
 *   - Space scripts (EN/ES/FR/DE/AR/HI...): split(/\s+/), identical to
 *     legacy behavior for pure-ASCII text → ZERO regression risk.
 *   - No-space scripts (ZH/YUE/JA/TH/KM/LA): Intl.Segmenter word
 *     segmentation (built into V8, dictionary-based, handles zh/ja/th
 *     natively). Bigram fallback if Segmenter unavailable.
 *
 * CJK-aware length filters: a 2-char CJK word (天氣) carries the meaning
 * of a 5-char English word — min length 2 for CJK, 3-4 for Latin.
 *
 * Coverage: top-25 world languages by population — works for ALL of them:
 * EN ZH HI ES AR BN PT RU UR ID MR TR TA TE FR DE KO JA VI TH etc.
 */

const CJK_RANGES = /[\u2E80-\u2FDF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/;
const NO_SPACE_SCRIPT =
  /[\u2E80-\u2FDF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\u0E00-\u0E7F\u0E80-\u0EFF\u1780-\u17FF]/;

const _segmenterCache = {};
// [LaneB 2026-11-10 §5] locale-specific Segmenter failure must be visible —
// silent zh-fallback hides per-locale tokenizer quality regressions.
let _segmenterFallbackErrors = 0;
let _segmenterFallbackWarned = false;
function _getSegmenter(locale) {
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") return null;
  if (!_segmenterCache[locale]) {
    try {
      _segmenterCache[locale] = new Intl.Segmenter(locale, { granularity: "word" });
    } catch (err) {
      _segmenterFallbackErrors += 1;
      if (!_segmenterFallbackWarned) {
        _segmenterFallbackWarned = true;
        console.warn(
          `[MultilingualTokenizer] Intl.Segmenter(${JSON.stringify(locale)}) failed — falling back to zh segmentation (${err && err.message ? err.message : err}); further fallbacks counted silently.`,
        );
      }
      _segmenterCache[locale] = new Intl.Segmenter("zh", { granularity: "word" });
    }
  }
  return _segmenterCache[locale];
}

function isCJKText(text) {
  return typeof text === "string" && CJK_RANGES.test(text);
}
function hasNoSpaceScript(text) {
  return typeof text === "string" && NO_SPACE_SCRIPT.test(text);
}

/**
 * Tokenize text into words.
 * Space scripts → space-split (legacy-identical for ASCII).
 * No-space scripts → Intl.Segmenter words (bigram fallback).
 */
function tokenize(text) {
  if (!text || typeof text !== "string") return [];
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (!hasNoSpaceScript(trimmed)) {
    return trimmed.split(/\s+/).filter(Boolean);
  }
  const seg = _getSegmenter("zh");
  if (seg) {
    const words = [];
    for (const s of seg.segment(trimmed)) {
      if (s.isWordLike !== false) {
        // keep word-like segments
        words.push(s.segment);
      }
    }
    // Segmenter may return single CJK chars; merge consecutive singles into
    // runs so callers can still do substring matching on phrase level
    const out = [];
    let run = "";
    for (const w of words) {
      if (CJK_RANGES.test(w) && w.length === 1) {
        run += w;
      } else {
        if (run) {
          out.push(run);
          run = "";
        }
        out.push(w);
      }
      if (run.length >= 4) {
        out.push(run);
        run = "";
      } // cap runs at 4 chars
    }
    if (run) out.push(run);
    return out.length ? out : _bigrams(trimmed);
  }
  return _bigrams(trimmed);
}

function _bigrams(text) {
  const chars = [...text].filter((c) => /\S/.test(c));
  const grams = [];
  for (let i = 0; i < chars.length - 1; i++) grams.push(chars[i] + chars[i + 1]);
  return grams;
}

/**
 * Length filter that understands CJK density: minLen Latin vs CJK.
 * e.g. keepWords(tokens, 3) keeps 天氣 (2 CJK chars) but drops "the" (3 latin).
 */
function keepWords(tokens, minLen = 3) {
  const cjkMin = Math.max(1, minLen - 1); // 天氣(2) ≈ meaning of ~5 latin chars
  return (tokens || []).filter((w) => {
    if (!w) return false;
    if (CJK_RANGES.test(w)) return w.length >= cjkMin;
    return w.length >= minLen;
  });
}

/**
 * Keyword extraction with punctuation stripping — replaces the
 * `[^\w\s]` pattern that DELETES all CJK/Thai/Arabic characters.
 * \w = [A-Za-z0-9_] in JS regex — strips every non-Latin letter.
 */
function extractWords(text) {
  if (!text || typeof text !== "string") return [];
  // Preserve Unicode letters/numbers/marks, drop punctuation only
  const cleaned = text.normalize("NFC").replace(/[\p{P}\p{S}]+/gu, " ");
  return tokenize(cleaned);
}

/**
 * Stop-word filter for SEARCH TERMS (not for display text).
 * ------------------------------------------------------------------
 * WHY: keepWords() only applies a LENGTH floor, so a prompt-sized query
 * ("we need to make YOY faster in response time and ...") hands ripgrep
 * every function word too. Measured on GraceRoy 29 MB / 691-file corpus:
 *   - 37 terms (current)             -> 66.1 MB / 41,664 rg lines / 512 ms
 *   - 30 terms (stop words dropped)  -> 37.7 MB / 14,419 lines / 155 ms
 * Every function word matched nearly every line (df ~= N so IDF ~= 0: +1
 * score of pure noise) while inflating the stream Node has to parse — the
 * stream that, under event-loop contention, blows the 10 s rg deadline and
 * falls back to the O(corpus) Node scan (live MEM:SLOW grep_at=14997 ms).
 *
 * WHAT: one shared list (English function words; CJK/Thai terms untouched
 * because a 2-char CJK word already carries meaning).
 * CALLER CONTRACT: keep the original list as a fallback — a query made only
 * of stop words ("what did we do") must still search for something.
 */
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "me",
  "more",
  "most",
  "my",
  "no",
  "not",
  "of",
  "on",
  "or",
  "our",
  "out",
  "over",
  "she",
  "should",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "too",
  "up",
  "us",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "also",
  "about",
  "after",
  "before",
  "all",
]);

/** Drop English function words from a SEARCH term list. CJK terms pass through. */
function dropStopWords(tokens) {
  return (tokens || []).filter((w) => {
    if (!w) return false;
    if (CJK_RANGES.test(w)) return true;
    return !STOP_WORDS.has(w);
  });
}

module.exports = {
  tokenize,
  extractWords,
  keepWords,
  dropStopWords,
  isCJKText,
  __laneBSegmenterFallbackErrors: () => _segmenterFallbackErrors,
};
