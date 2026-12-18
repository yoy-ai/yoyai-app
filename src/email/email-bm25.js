/**
 * YOY Email BM25 — multilingual lexical index
 * ─────────────────────────────────────────────────────────────────────────────
 * Why this exists:
 *   Vector search alone (BGE-M3 cosine) is strong on concepts but weak on exact
 *   tokens — names, invoice numbers, product codes. The old code compensated with
 *   a raw `hay.includes(query)` boost, which silently fails for CJK because
 *   Chinese/Japanese/Korean have no word boundaries: "發票" never appears as a
 *   whitespace-delimited token, so token-overlap scoring returned 0.
 *
 * This module gives the hybrid retriever a real lexical signal:
 *   - CJK runs  → unigrams + bigrams (bigram precision, unigram recall)
 *   - Latin/etc → diacritic-folded word tokens (cotización == cotizacion)
 *   - Field weights: subject 3 · sender/recipient 2.5 · attachments 2 · body 1
 *   - Standard BM25 (k1=1.2, b=0.75) with idf over the live archive
 *
 * Pure, dependency-free, zero network. Safe to call when the embedder is dead —
 * the lexical index is the fallback that keeps search working offline.
 */

const CJK_RUN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g;

const FIELD_WEIGHTS = {
  subject: 3,
  people: 2.5,
  attachments: 2,
  body: 1,
};

// High-frequency function words across the five benchmark languages.
// They carry no retrieval signal but dominate raw term frequency.
const STOPWORDS = new Set([
  // en
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "your",
  "yours",
  "with",
  "this",
  "that",
  "these",
  "those",
  "from",
  "have",
  "has",
  "had",
  "was",
  "were",
  "will",
  "would",
  "can",
  "could",
  "should",
  "all",
  "any",
  "our",
  "ours",
  "out",
  "who",
  "whom",
  "what",
  "when",
  "where",
  "how",
  "its",
  "it",
  "is",
  "be",
  "been",
  "being",
  "do",
  "does",
  "did",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "as",
  "or",
  "if",
  "so",
  "we",
  "us",
  "me",
  "my",
  "he",
  "she",
  "they",
  "them",
  "his",
  "her",
  "their",
  "there",
  "here",
  "than",
  "then",
  "also",
  "please",
  "thanks",
  "thank",
  "regards",
  "dear",
  "hi",
  "hello",
  "re",
  "fw",
  "fwd",
  // es
  "de",
  "la",
  "el",
  "los",
  "las",
  "un",
  "una",
  "unos",
  "unas",
  "y",
  "en",
  "por",
  "para",
  "con",
  "del",
  "al",
  "que",
  "se",
  "su",
  "sus",
  "es",
  "son",
  "no",
  "si",
  "como",
  "mas",
  "pero",
  "este",
  "esta",
  "estos",
  "estas",
  "muy",
  "sin",
  "le",
  "les",
  "lo",
  "ya",
  // fr / de / it (common in international mail)
  "der",
  "die",
  "das",
  "und",
  "ist",
  "zu",
  "den",
  "dem",
  "mit",
  "von",
  "auf",
  "fur",
  "nicht",
  "ein",
  "eine",
  "les",
  "des",
  "du",
  "et",
  "est",
  "pour",
  "dans",
  "sur",
  "avec",
  "pas",
  "aux",
  "il",
  "elle",
  "nous",
  "vous",
  "ils",
  "au",
  "ce",
  "cette",
  "sont",
  "che",
  "di",
  "del",
  "della",
  "per",
  "con",
  "non",
  "gli",
  "delle",
  "degli",
]);

/**
 * Porter-lite English stemmer.
 * Why: the BM25 tokenizer matched whole words only, so a query "cleaning" missed
 * every email that says "clean", and "signed" missed "sign". That is a recall
 * hole that no amount of fusion weight can patch — the right document simply is
 * not in the ranking. Deliberately conservative: only trims suffixes that are
 * almost never part of a root (ing/ed/ies/s/es/ly), and never touches tokens
 * shorter than 4 chars.
 */
function stem(word) {
  let w = word;
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";
  if (w.endsWith("sses")) return w.slice(0, -2);
  if (w.endsWith("ing") && w.length > 5) {
    w = w.slice(0, -3);
    return w;
  }
  if (w.endsWith("ed") && w.length > 4) {
    w = w.slice(0, -2);
    return w;
  }
  if (w.endsWith("ly") && w.length > 4) {
    w = w.slice(0, -2);
    return w;
  }
  if (w.endsWith("es") && w.length > 4) {
    w = w.slice(0, -2);
    return w;
  }
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) {
    w = w.slice(0, -1);
    return w;
  }
  return w;
}

/** Fold accents + case so cotización/CO TIZACION/cotizacion all match. */
function fold(text) {
  return String(text == null ? "" : text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Tokenize any UTF-8 text into index terms.
 * CJK → unigram (len 1 run) + bigrams; everything else → folded word tokens.
 * @returns {string[]} terms, prefixed ("c:" CJK char, "b:" CJK bigram, "w:" word)
 */
function tokenize(text) {
  const folded = fold(text);
  const terms = [];

  // 1. CJK: contiguous runs → bigrams (+ unigram for single-char runs)
  const runs = folded.match(CJK_RUN);
  if (runs) {
    for (const run of runs) {
      if (run.length === 1) {
        terms.push("c:" + run);
        continue;
      }
      for (let i = 0; i < run.length - 1; i++) terms.push("b:" + run.slice(i, i + 2));
      // Always emit unigrams too: a one-character query (稅) must still match a
      // document that only contains it inside a longer run (稅金). Bigrams keep
      // the precision; unigrams keep the recall.
      for (const ch of run) terms.push("c:" + ch);
    }
  }

  // 2. Non-CJK words
  const latin = folded.replace(CJK_RUN, " ");
  for (const raw of latin.split(/[^a-z0-9\u0400-\u04ff]+/)) {
    if (!raw) continue;
    if (raw.length < 2) continue;
    if (STOPWORDS.has(raw)) continue;
    if (raw.length > 40) continue; // pasted blobs / base64 noise
    terms.push("w:" + raw);
  }

  return terms;
}

/** Term frequency map for one document, applying field weights. */
function docTermCounts(fields) {
  const counts = new Map();
  const bump = (text, weight) => {
    if (!text) return;
    for (const t of tokenize(text)) counts.set(t, (counts.get(t) || 0) + weight);
  };
  bump(fields.subject, FIELD_WEIGHTS.subject);
  bump(fields.people, FIELD_WEIGHTS.people);
  bump(fields.attachments, FIELD_WEIGHTS.attachments);
  bump(fields.body, FIELD_WEIGHTS.body);
  return counts;
}

class BM25Index {
  constructor(opts = {}) {
    this.k1 = opts.k1 || 1.2;
    this.b = opts.b == null ? 0.75 : opts.b;
    this._postings = new Map(); // term -> Map(docId -> weighted tf)
    this._docLen = new Map(); // docId -> weighted token count
    this._docIds = [];
    this._avgdl = 0;
    this._built = false;
  }

  get size() {
    return this._docIds.length;
  }

  /** Add one document. No-op if the doc id already exists (idempotent). */
  add(id, fields = {}) {
    if (id == null || this._docLen.has(id)) return false;
    const counts = docTermCounts(fields);
    if (!counts.size) return false;
    let len = 0;
    for (const [term, tf] of counts) {
      let posting = this._postings.get(term);
      if (!posting) {
        posting = new Map();
        this._postings.set(term, posting);
      }
      posting.set(id, tf);
      len += tf;
    }
    this._docLen.set(id, len);
    this._docIds.push(id);
    this._built = false;
    return true;
  }

  build() {
    if (this._built) return this;
    let total = 0;
    for (const len of this._docLen.values()) total += len;
    this._avgdl = this._docLen.size ? total / this._docLen.size : 0;
    this._built = true;
    return this;
  }

  _idf(df) {
    const N = this._docIds.length || 1;
    return Math.log(1 + (N - df + 0.5) / (df + 0.5));
  }

  /**
   * Score documents against a query, with retrieval diagnostics.
   * The diagnostics are what let the fusion layer decide whether the lexical
   * leg is trustworthy for this query — a Chinese query against an English
   * mailbox produces high-DF noise, and fusing that in *hurts* ranking.
   *
   * @returns {{ranked: Array<{id,score,matched}>, terms: number, matchedTerms: number,
   *            matchedRatio: number, idfMass: number}}
   */
  searchDetailed(query, opts = {}) {
    this.build();
    const limit = opts.limit || 0;
    const queryTerms = tokenize(query);
    const empty = { ranked: [], terms: queryTerms.length, matchedTerms: 0, matchedRatio: 0, idfMass: 0 };
    if (!queryTerms.length || !this._docIds.length) return empty;

    const uniq = [...new Set(queryTerms)].slice(0, 64);
    const scores = new Map();
    const hits = new Map();
    let matchedTerms = 0;
    let idfMass = 0;
    let bestIdf = 0;

    for (const term of uniq) {
      const posting = this._postings.get(term);
      if (!posting) continue;
      matchedTerms++;
      const idf = this._idf(posting.size);
      idfMass += idf;
      if (idf > bestIdf) bestIdf = idf;
      const qtw = term.startsWith("b:") ? 1.15 : 1.0; // bigrams are more specific
      for (const [docId, tf] of posting) {
        const dl = this._docLen.get(docId) || 0;
        const norm = this.k1 * (1 - this.b + this.b * (this._avgdl ? dl / this._avgdl : 0));
        const sc = idf * ((tf * (this.k1 + 1)) / (tf + norm)) * qtw;
        scores.set(docId, (scores.get(docId) || 0) + sc);
        hits.set(docId, (hits.get(docId) || 0) + 1);
      }
    }

    const out = [];
    for (const [id, score] of scores) out.push({ id, score, matched: hits.get(id) || 0 });
    out.sort((a, b) => b.score - a.score || b.matched - a.matched);
    return {
      ranked: limit > 0 ? out.slice(0, limit) : out,
      terms: uniq.length,
      matchedTerms,
      matchedRatio: uniq.length ? matchedTerms / uniq.length : 0,
      idfMass,
      bestIdf,
    };
  }

  /**
   * Score documents against a query.
   * @returns {Array<{id: string, score: number, matched: number}>} sorted desc
   */
  search(query, opts = {}) {
    return this.searchDetailed(query, opts).ranked;
  }
}

/**
 * Reciprocal Rank Fusion — merge any number of ranked lists.
 * RRF is rank-based, so it needs no score normalisation between a cosine
 * similarity (0–1) and a BM25 score (unbounded). That is exactly why it is
 * the right fusion for this hybrid.
 *
 * @param {Array<{ranked: Array<{id:string}>, weight?: number}>} lists
 * @param {object} opts { k = 60 }
 * @returns {Array<{id: string, score: number, ranks: object}>} sorted desc
 */
function rrfFuse(lists, opts = {}) {
  const k = opts.k || 60;
  const fused = new Map();
  lists.forEach((list, idx) => {
    if (!list || !Array.isArray(list.ranked)) return;
    const w = list.weight == null ? 1 : list.weight;
    const label = list.label || "list" + idx;
    list.ranked.forEach((item, rank) => {
      if (!item || item.id == null) return;
      let entry = fused.get(item.id);
      if (!entry) {
        entry = { id: item.id, score: 0, ranks: {}, payload: item };
        fused.set(item.id, entry);
      }
      entry.score += w / (k + rank + 1);
      entry.ranks[label] = rank + 1;
      if (entry.payload == null || entry.payload.score == null) entry.payload = item;
    });
  });
  const out = [...fused.values()];
  out.sort((a, b) => b.score - a.score);
  return out;
}

module.exports = { BM25Index, tokenize, fold, stem, rrfFuse };
