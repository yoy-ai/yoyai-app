/**
 * memory-tokenizer.js — Multilingual tokenizer for procedural-memory matching
 * =============================================================================
 * W0/W2 implementation (2026-10-22), born from AME R1–R6 research.
 *
 * WHY THIS EXISTS
 *   Before this module, playbook matching tokenized with
 *       String(x).toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/)
 *   i.e. ONLY latin letters, digits and Han characters survived. Japanese kana,
 *   Korean hangul, Thai, Arabic, Cyrillic, Devanagari were silently DELETED →
 *   the token set became empty → similarity 0 → playbook hit rate permanently
 *   0% for those languages. That is a structural defect, not a tuning issue.
 *   The stored side had a second defect: `.split(/\s+/)` on a Chinese digest
 *   (no spaces) produced ONE giant token, so Chinese playbooks could never
 *   match either — even though Han characters were "supported".
 *
 * DESIGN
 *   - Segments text into script runs (Han / Kana / Hangul / Thai / Latin+other).
 *   - For space-less scripts (Han, Kana, Hangul, Thai) emits BIGRAMS — the
 *     standard cheap segmentation for languages without whitespace. No
 *     dictionary needed, no new dependency, deterministic.
 *   - For alphabetic scripts emits word tokens (len >= 2, lowercased).
 *   - Pure function. No I/O. Never throws. Deterministic output order.
 *
 * CONTRACT
 *   tokenize(text, {maxTokens}) -> string[]   (deduped, insertion-ordered)
 *   tokenizeSet(text, {maxTokens}) -> Set
 *   jaccard(aSet, bSet) -> 0..1
 *   SCRIPT_SUPPORT -> string[] (for tests / reporting)
 */

const MIN_LATIN_TOKEN = 2;
const BIGRAM_SCRIPTS = new Set(["han", "kana", "hangul", "thai"]);

// Ordered matchers — first match wins. Deliberately explicit ranges so the
// behaviour is stable across Node versions (no \p{Script=} surprises).
const SCRIPT_MATCHERS = [
  { name: "han", re: /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/ },
  { name: "kana", re: /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF]/ },
  { name: "hangul", re: /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/ },
  { name: "thai", re: /[\u0E00-\u0E7F]/ },
  { name: "arabic", re: /[\u0600-\u06FF\u0750-\u077F]/ },
  { name: "cyrillic", re: /[\u0400-\u04FF]/ },
  { name: "latin", re: /[0-9a-zA-Z\u00C0-\u024F]/ },
];

/** NFKC + lowercase, falling back gracefully on engines without normalize(). */
function normalizeText(text) {
  try {
    return text.normalize("NFKC").toLowerCase();
  } catch {
    return text.toLowerCase();
  }
}

function scriptOf(ch) {
  for (const m of SCRIPT_MATCHERS) if (m.re.test(ch)) return m.name;
  return null;
}

function pushBigrams(run, out) {
  const chars = Array.from(run);
  if (chars.length === 1) {
    out.push(chars[0]);
    return;
  }
  for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
}

/**
 * @param {string} text
 * @param {{maxTokens?: number}} [opts]
 * @returns {string[]} deduped tokens, insertion order preserved
 */
function tokenize(text, opts = {}) {
  const maxTokens = Number.isFinite(opts.maxTokens) ? opts.maxTokens : 256;
  const out = [];
  const seen = new Set();
  if (typeof text !== "string" || !text) return out;

  const normalized = normalizeText(text);

  const add = (tok) => {
    if (!tok || seen.has(tok)) return;
    seen.add(tok);
    out.push(tok);
  };

  let run = "";
  let runScript = null;

  const flush = () => {
    if (!run || !runScript) {
      run = "";
      runScript = null;
      return;
    }
    if (BIGRAM_SCRIPTS.has(runScript)) {
      const buf = [];
      pushBigrams(run, buf);
      for (const t of buf) add(t);
    } else {
      // Alphabetic / space-separated scripts: keep the word when long enough.
      for (const w of run.split(/[^0-9a-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF]+/)) {
        if (w.length >= MIN_LATIN_TOKEN) add(w);
      }
    }
    run = "";
    runScript = null;
  };

  for (const ch of normalized) {
    const sc = scriptOf(ch);
    if (!sc) {
      flush();
      continue;
    }
    if (sc !== runScript) {
      flush();
      runScript = sc;
    }
    run += ch;
    if (out.length >= maxTokens) break;
  }
  flush();

  return out.length > maxTokens ? out.slice(0, maxTokens) : out;
}

/** Convenience: tokenize straight into a Set (what the matchers want). */
function tokenizeSet(text, opts = {}) {
  return new Set(tokenize(text, opts));
}

/** Jaccard similarity over two token sets. 0 when either side is empty. */
function jaccard(a, b) {
  const A = a instanceof Set ? a : new Set(a || []);
  const B = b instanceof Set ? b : new Set(b || []);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  const [small, large] = A.size <= B.size ? [A, B] : [B, A];
  for (const x of small) if (large.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Character-level set for space-less scripts (Han / Kana / Hangul / Thai).
 *
 * WHY: bigrams are ADJACENCY-sensitive. The same task rephrased —
 *   stored "建立一個客戶的官網並部署上線"  vs  query "建立客戶官網部署上線"
 * — keeps only 6 of 13 bigrams and scores 0.52, i.e. BELOW the 0.55 threshold:
 * a silent miss on an identical task. Character overlap is order-insensitive
 * and closes that gap without a dictionary.
 *
 * Only characters from BIGRAM_SCRIPTS are kept, so English/Russian word
 * matching is untouched (their set is empty).
 */
function charSet(text) {
  const out = new Set();
  const s = normalizeText(String(text == null ? "" : text));
  for (const ch of s) {
    const sc = scriptOf(ch);
    if (sc && BIGRAM_SCRIPTS.has(sc)) out.add(ch);
  }
  return out;
}

/** Languages/scripts this tokenizer is guaranteed to preserve. */
const SCRIPT_SUPPORT = ["latin", "han", "kana", "hangul", "thai", "arabic", "cyrillic"];

module.exports = { tokenize, tokenizeSet, jaccard, charSet };
