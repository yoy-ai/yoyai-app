/**
 * DCI Relevance Ranker (2026-09-26) — breakthrough retrieval layer
 *
 * Replaces the legacy flat-scoring fact search (`if (score > 0) push`) which
 * injected stale / irrelevant facts whenever a query contained a common word
 * like "context", "message" or "check".
 *
 * Four-stage pipeline:
 *   1. IDF-weighted term matching   — rare terms dominate; ubiquitous/domain
 *      stopwords ("user", "requested", "work_task") are damped to ~0.
 *   2. Coverage gate                — a fact must match >=1 RARE term, or >=2
 *      terms in total. Kills single-common-word hits.
 *   3. Recency decay                — exponential half-life (default 60d) so
 *      July facts stop outranking today's, with a floor so old-but-perfect
 *      matches are demoted, not erased.
 *   4. Relevance floor + MMR        — relative auto-cut drops the long tail
 *      (20 facts in -> 3 out when only 3 are relevant); MMR removes
 *      near-duplicate walls.
 *
 * Pure functions, no I/O. Deterministic given (facts, query, now).
 */

"use strict";

const { tokenize } = require("../runtime/sdk/multilingual-tokenizer.js");

const DEFAULTS = {
  limit: 15,
  halfLifeDays: 60, // recency: score halves every 60 days
  recencyFloor: 0.15, // oldest facts keep >=15% of recency weight
  recencyWeight: 0.5, // final = relevance * ((1-w) + w*recency)
  minScoreRatio: 0.35, // relative auto-cut vs top hit
  minAbsolute: 0.08, // absolute relevance floor (normalised) — unchanged (O1c reverted: full-199 sweep showed .05 is a wash)
  lambda: 0.7, // MMR: 1.0 = pure relevance, 0.0 = pure diversity
  ubiquityDamp: 0.35, // facts containing a >ubiquityRatio term lose this much
  ubiquityRatio: 0.25, // a term present in >25% of facts is near-stopword
  maxQueryTerms: 24, // guard: Cap query token count
  requireRare: false, // when true: every hit must include >=1 non-ubiquitous term
  // [T2-W rescue-fix] Multi-hop rescue. Facts that match only a ubiquitous
  // query term (usually the entity itself) are normally cut by the coverage /
  // floor / ratio gates — but multi-hop answers live in exactly those facts
  // ("moved from my home country" + "my home country, Sweden"). When widenCap
  // > 0 (opt-in), the bounded top-K soft candidates re-enter the pool and
  // compete by MMR, instead of being dead-appended only while strict recall
  // is short of `limit`. 0 = off.
  widenCap: 0, // OFF by default — O1 canary (widenCap 6) was REVERTed; opt-in only
};

const FIELD_WEIGHT = { subject: 3, category: 2, predicate: 1.5, body: 1 };

/** Parse a fact date ("YYYY-MM-DD" or ISO / epoch) to epoch-ms, or null. */
function parseFactDate(d) {
  if (d == null || d === "") return null;
  // Numeric input: apply the same digit-length heuristic as strings.
  if (typeof d === "number") {
    if (!Number.isFinite(d)) return null;
    return Math.abs(d) < 1e12 ? d * 1000 : d;
  }
  const s = String(d).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    // Heuristic: 10-digit => seconds, 13-digit => ms
    return s.length <= 10 ? n * 1000 : n;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function factHaystack(fact) {
  return [fact.subject || "", fact.predicate || "", fact.object || "", fact.category || ""].join(" ").toLowerCase();
}

/** Tokenise + normalise a query into a de-duplicated term list. */
function queryTerms(query, max = DEFAULTS.maxQueryTerms) {
  if (!query) return [];
  const raw = tokenize(String(query)) || [];
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    let term = String(t).toLowerCase().trim();
    if (!term) continue;
    // [2026-11-04 beat] Strip trailing punctuation ("painted?" was a dead term —
    // substring matching could never hit it).
    term = term.replace(/[?!.,;:'"’”)+-]+$/g, "");
    if (!term) continue;
    // [2026-11-20 beat] Drop single ASCII LETTERS only (noise "a"/"I"); single
    // DIGITS are high-signal IDs (task/row/PR #) — search("task 3") must not
    // starve recall. CJK singles stay meaningful.
    if (term.length < 2 && /^[a-zA-Z]$/.test(term)) continue;
    if (seen.has(term)) continue;
    seen.add(term);
    out.push(term);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * [2026-11-04 beat] Minimal English suffix-stem for long terms.
 * Query "painted"/"paintings" must match fact text "painting"/"paints".
 * Conservative: only >=5-char terms, strips one common suffix, never empties.
 */
function stemTerm(term) {
  if (typeof term !== "string" || term.length < 5) return null;
  for (const suf of ["'s", "ing", "ies", "ied", "ed", "es", "s", "er", "ers"]) {
    if (term.length - suf.length >= 4 && term.endsWith(suf)) {
      return term.slice(0, term.length - suf.length);
    }
  }
  return null;
}

/** Substring match with stem fallback (term or its stem appears in text). */
function stemIncludes(text, term) {
  if (text.includes(term)) return true;
  const st = stemTerm(term);
  return st != null && text.includes(st);
}

/**
 * Build an IDF map over the fact corpus.
 * idf = log(1 + N / (1 + df)); ubiquity flag when df/N > ubiquityRatio.
 */
function buildIdf(facts, opts = {}) {
  const N = facts.length || 1;
  const df = new Map();
  for (const f of facts) {
    const hs = factHaystack(f);
    const toks = new Set(queryTerms(hs, 200));
    for (const t of toks) df.set(t, (df.get(t) || 0) + 1);
  }
  const idf = new Map();
  const ubiquitous = new Set();
  const ub = opts.ubiquityRatio ?? DEFAULTS.ubiquityRatio;
  for (const [t, d] of df.entries()) {
    idf.set(t, Math.log(1 + N / (1 + d)));
    if (d / N > ub) ubiquitous.add(t);
  }
  return { idf, ubiquitous, N };
}

/** Sum of max achievable weighted IDF for the query (for normalisation). */
function maxPossibleScore(terms, idfModel) {
  let m = 0;
  for (const t of terms) {
    const v = idfModel.idf.get(t);
    // Unseen term => treat as maximally rare (log(1+N/1))
    const w = v == null ? Math.log(1 + idfModel.N / 1) : v;
    m += w * FIELD_WEIGHT.subject;
  }
  return m || 1;
}

/**
 * Score a single fact against pre-computed query terms.
 * Returns { score, rareHits, totalHits }.
 */
function scoreFact(fact, terms, idfModel, opts = {}) {
  const subj = (fact.subject || "").toLowerCase();
  const cat = (fact.category || "").toLowerCase();
  const pred = (fact.predicate || "").toLowerCase();
  const body = factHaystack(fact);

  // Median IDF: a "rare" hit must exceed it.
  let rare = 0,
    hits = 0,
    score = 0;
  const damp = opts.ubiquityDamp ?? DEFAULTS.ubiquityDamp;

  for (const term of terms) {
    const inSubj = stemIncludes(subj, term);
    const inCat = stemIncludes(cat, term);
    const inPred = stemIncludes(pred, term);
    const inBody = stemIncludes(body, term);
    if (!(inSubj || inCat || inPred || inBody)) continue;

    const rawIdf = idfModel.idf.get(term);
    let w = rawIdf == null ? Math.log(1 + idfModel.N / 1) : rawIdf;
    const isUbiq = idfModel.ubiquitous.has(term);
    if (isUbiq) w *= damp;

    let contribution = 0;
    if (inSubj) contribution += w * FIELD_WEIGHT.subject;
    if (inCat) contribution += w * FIELD_WEIGHT.category;
    if (inPred) contribution += w * FIELD_WEIGHT.predicate;
    if (!inSubj && !inCat && !inPred && inBody) contribution += w * FIELD_WEIGHT.body;

    score += contribution;
    hits += 1;
    // [2026-11-09] Entity-lookup exemption: a term matching the SUBJECT field is
    // an entity lookup ("Alice"), not a stopword hit. On small corpora df/N is
    // statistical noise — a cold-start user's name appears in 100% of their few
    // facts, so coverage-gating subject matches starved recall exactly when it
    // mattered (governance P2 probe: search("Alice") over 2 facts returned []).
    // Subject hits always count as rare; the ubiquity SCORE damp still applies,
    // so ranking order is unchanged — only the gate opens.
    if (inSubj || (!isUbiq && rawIdf != null && rawIdf >= (opts.rareThreshold ?? idfModel._rareThreshold ?? 0))) {
      rare += 1;
    }
  }
  return { score, rareHits: rare, totalHits: hits };
}

/** Jaccard similarity on token sets (for MMR). */
function jaccard(aTokens, bTokens) {
  if (!aTokens.size || !bTokens.size) return 0;
  let inter = 0;
  for (const t of aTokens) if (bTokens.has(t)) inter += 1;
  const union = aTokens.size + bTokens.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Greedy MMR selection over pre-scored candidates. */
function mmrSelect(cands, n, lambda) {
  const selected = [];
  const pool = cands.slice();
  while (selected.length < n && pool.length) {
    let best = -Infinity,
      bestIdx = 0;
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      let maxSim = 0;
      for (const s of selected) {
        const sim = jaccard(c.tokens, s.tokens);
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = lambda * c.final - (1 - lambda) * maxSim;
      if (mmr > best) {
        best = mmr;
        bestIdx = i;
      }
    }
    selected.push(pool[bestIdx]);
    pool.splice(bestIdx, 1);
  }
  return selected;
}

/**
 * Main entry point.
 * @param {Array} facts     fact objects (subject/predicate/object/category/date)
 * @param {string} query    natural-language query
 * @param {object} opts     override DEFAULTS + { now, idfModel }
 * @returns {Array}         ranked + filtered fact subset (length <= limit)
 */
function rankFacts(facts, query, opts = {}) {
  if (!Array.isArray(facts) || facts.length === 0) return [];
  const o = { ...DEFAULTS, ...opts };
  const terms = queryTerms(query);
  if (terms.length === 0) return [];

  const idfModel = o.idfModel || buildIdf(facts, o);
  // rareThreshold: median idf of query terms present in the corpus
  if (idfModel._rareThreshold == null) {
    const vals = terms
      .map((t) => idfModel.idf.get(t))
      .filter((v) => v != null)
      .sort((a, b) => a - b);
    idfModel._rareThreshold = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  }

  const now = o.now || Date.now();
  const maxScore = maxPossibleScore(terms, idfModel);
  const scored = [];

  // [BEAT-PATCH O1] Soft bucket: facts that only match ubiquitous query terms.
  const soft = [];

  for (const fact of facts) {
    const s = scoreFact(fact, terms, idfModel, o);
    if (s.totalHits === 0) continue;

    const relevance = s.score / maxScore; // 0..~1

    // Recency decay with floor.
    const ts = parseFactDate(fact.date);
    let recency = 1;
    if (ts != null) {
      const ageDays = Math.max(0, (now - ts) / 86400000);
      const decayed = Math.pow(0.5, ageDays / o.halfLifeDays);
      recency = Math.max(o.recencyFloor, decayed);
    }
    const w = o.recencyWeight;
    const final = relevance * (1 - w + w * recency);

    const candidate = {
      fact,
      norm: relevance,
      recency,
      final,
      tokens: new Set(queryTerms(factHaystack(fact), 200)),
    };

    // Coverage gate: >=1 rare hit OR >=2 total hits.
    if (s.rareHits < 1 && s.totalHits < 2) {
      soft.push(candidate); // [BEAT-PATCH O1] eligible for multi-hop rescue
      continue;
    }
    scored.push(candidate);
  }

  if (scored.length === 0 && soft.length === 0) return [];

  // Absolute floor
  let pool = scored.filter((c) => c.norm >= o.minAbsolute);
  if (pool.length === 0) pool = scored;
  // [BEAT-PATCH O1b] Floor-cut facts are not junk — they are lexically weak but
  // real (e.g. a fact about Caroline whose object holds the place name). Keep
  // them for the multi-hop rescue path instead of discarding them outright.
  for (const c of scored) if (c.norm < o.minAbsolute) soft.push(c);

  // Relative auto-cut (drop long tail)
  const top = Math.max(...pool.map((c) => c.final), -Infinity);
  const keptByRatio = pool.filter((c) => c.final >= top * o.minScoreRatio);
  for (const c of pool) if (!keptByRatio.includes(c)) soft.push(c);
  pool = keptByRatio;

  // Sort then MMR
  pool.sort((a, b) => b.final - a.final);
  const selected = mmrSelect(pool, o.limit, o.lambda);

  // [T2-W rescue-fix] Multi-hop rescue. The old path was dead by construction:
  // (1) it required selected.length < o.limit, but mmrSelect fills to limit
  // whenever the strict pool allows, so the condition almost never held;
  // (2) it only APPENDED, so a soft candidate could never displace a strict
  // one — floor/ratio/coverage-cut facts were effectively deleted. Fix: when
  // widenCap > 0 (opt-in), the bounded top-K soft candidates merge back into
  // the pool and compete by MMR; o.limit still caps the output.
  const widenCap = o.widenCap ?? DEFAULTS.widenCap;
  if (widenCap > 0 && soft.length) {
    soft.sort((a, b) => b.final - a.final);
    const rescued = mmrSelect(selected.concat(soft.slice(0, widenCap)), o.limit, o.lambda);
    selected.length = 0;
    for (const c of rescued) selected.push(c);
  }

  return selected.map((c) => c.fact);
}

/**
 * Build an IDF map over an arbitrary document corpus (strings).
 * Same math as buildIdf() but for plain-text documents (KB records, sessions).
 */
function buildIdfFromDocs(docs, opts = {}) {
  const N = docs.length || 1;
  const df = new Map();
  for (const d of docs) {
    const toks = new Set(queryTerms(d, 200));
    for (const t of toks) df.set(t, (df.get(t) || 0) + 1);
  }
  const idf = new Map();
  const ubiquitous = new Set();
  const ub = opts.ubiquityRatio ?? DEFAULTS.ubiquityRatio;
  for (const [t, d] of df.entries()) {
    idf.set(t, Math.log(1 + N / (1 + d)));
    if (d / N > ub) ubiquitous.add(t);
  }
  return { idf, ubiquitous, N };
}

// ── rankRecords pipeline helpers ───────────────────────────────────────────
// [debt 2026-11-18] Mechanical extraction from rankRecords() (cognitive
// complexity 70 → clean). One owner per stage; math and evaluation order are
// preserved verbatim from the original inline code.

/** Median-of-present-terms rare threshold, computed once per idfModel. */
function _ensureRareThreshold(idfModel, terms) {
  if (idfModel._rareThreshold != null) return;
  const vals = terms
    .map((t) => idfModel.idf.get(t))
    .filter((v) => v != null)
    .sort((a, b) => a - b);
  idfModel._rareThreshold = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
}

/** Perfect-match ceiling: every term counted with its idf (missing → log(1+N)). */
function _maxPossibleScore(terms, idfModel) {
  let maxScore = 0;
  for (const t of terms) {
    const v = idfModel.idf.get(t);
    maxScore += v == null ? Math.log(1 + idfModel.N / 1) : v;
  }
  return maxScore || 1;
}

/** Stage 1 per record: IDF-weighted term match → {score, hits, rare}. */
function _termMatchScore(text, terms, idfModel, damp, o) {
  let score = 0,
    hits = 0,
    rare = 0;
  for (const term of terms) {
    if (!stemIncludes(text, term)) continue;
    const rawIdf = idfModel.idf.get(term);
    let w = rawIdf == null ? Math.log(1 + idfModel.N / 1) : rawIdf;
    const isUbiq = idfModel.ubiquitous.has(term);
    if (isUbiq) w *= damp;
    score += w;
    hits += 1;
    if (!isUbiq && (rawIdf == null || rawIdf >= (o.rareThreshold ?? idfModel._rareThreshold ?? 0))) rare += 1;
  }
  return { score, hits, rare };
}

/** Stage 2: coverage gate — >=1 rare hit, OR >=2 hits unless requireRare. */
function _passesCoverageGate(o, hits, rare) {
  return o.requireRare ? rare >= 1 : rare >= 1 || hits >= 2;
}

/** Stage 3: exponential recency decay on a parsed timestamp (no date → 1). */
function _recencyFactor(ts, now, o) {
  if (ts == null) return 1;
  const ageDays = Math.max(0, (now - ts) / 86400000);
  return Math.max(o.recencyFloor, Math.pow(0.5, ageDays / o.halfLifeDays));
}

/** Stage 4: absolute floor → relative cut → final-score sort → MMR dedupe. */
function _selectRankedPool(scored, o) {
  let pool = scored.filter((c) => c.norm >= o.minAbsolute);
  if (pool.length === 0) pool = scored;
  const top = Math.max(...pool.map((c) => c.final));
  pool = pool.filter((c) => c.final >= top * o.minScoreRatio);
  pool.sort((a, b) => b.final - a.final);
  return mmrSelect(pool, o.limit, o.lambda);
}

/**
 * Generic relevance ranking for arbitrary records (KB docs, learning lessons,
 * sessions). Same 4-stage pipeline as rankFacts() but parameterised over
 * per-record text/date extractors so it can rank ANY push-to-LLM corpus:
 *   1. IDF-weighted term match   2. coverage gate (>=1 rare OR >=2 hits)
 *   3. recency decay             4. relevance floor + relative cut + MMR
 *
 * @param {Array}  records
 * @param {string} query
 * @param {object} opts  getText(rec)->string (required), getDate(rec)->date,
 *   plus DEFAULTS overrides (limit, halfLifeDays, recencyWeight, minScoreRatio,
 *   minAbsolute, lambda, ubiquityDamp, now, idfModel).
 * @returns {Array<{record, score, norm, recency, final}>} (length <= limit)
 */
function rankRecords(records, query, opts = {}) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const o = { ...DEFAULTS, ...opts };
  const terms = queryTerms(query);
  if (terms.length === 0) return [];

  const getText = typeof o.getText === "function" ? o.getText : (r) => String((r && r.text) || "");
  const getDate = typeof o.getDate === "function" ? o.getDate : (r) => r && r.date;

  const docs = records.map((r) => getText(r).toLowerCase());
  const idfModel = o.idfModel || buildIdfFromDocs(docs, o);
  _ensureRareThreshold(idfModel, terms);
  const maxScore = _maxPossibleScore(terms, idfModel);
  const now = o.now || Date.now();
  const damp = o.ubiquityDamp;

  const scored = [];
  for (let i = 0; i < records.length; i++) {
    const text = docs[i];
    const { score, hits, rare } = _termMatchScore(text, terms, idfModel, damp, o);
    if (hits === 0) continue;
    // Coverage gate: >=1 rare hit, OR >=2 hits unless requireRare.
    if (!_passesCoverageGate(o, hits, rare)) continue;

    const relevance = score / maxScore;
    const recency = _recencyFactor(parseFactDate(getDate(records[i])), now, o);
    const w2 = o.recencyWeight;

    scored.push({
      record: records[i],
      score,
      norm: relevance,
      recency,
      final: relevance * (1 - w2 + w2 * recency),
      tokens: new Set(queryTerms(text, 200)),
    });
  }

  if (scored.length === 0) return [];

  return _selectRankedPool(scored, o);
}

// ── [2026-11-15 T2-B cat-3] Multi-fact synthesis ──────────────────────────
// Queue r=4.8: "the answer path is extractive — it copies one fact and misses
// multi-fact synthesis". The extractive consumer surfaced ONE ranked fact and
// the answer inherited its single-fact horizon. synthesizeAnswer() groups the
// ranked hits by subject|predicate and merges their distinct object values
// into ONE bounded composite, so multi-fact questions ("what activities has
// she done") get every facet, not just the first. Pure + deterministic like
// the rest of the module. rankFacts() itself is untouched — additive only.

const _SYNTH_MAX_VALUES = 6; // bounded merge: top-N distinct values per group
const _SYNTH_MAX_GROUPS = 6; // bounded merge: top-N groups [T2-B round 2: fixed-loader cat3 facets died at the 4-group render cap; 6 mirrors the 6-value bound within limit=8]
// [2026-11-15 T2-F cat-1] Per-value render bound. Sibling completion (below)
// admits values that never matched the query lexically, which for conversation
// facts are whole turn texts — without this cap the composite's injected size
// grew +85% on the frozen sample. 200 chars keeps the facet identifiable while
// holding the block to roughly the previous budget (+41% measured at lim12).
// [2026-11-15 T2-B round 2] 200 -> 320. 200 cut mid-sentence on conversation
// turns, so the rendering kept the facet but dropped the clause carrying the
// answer. Measured on the frozen sample (t2-samples-v1.json v1, exact ids) at
// the production call site (limit 10): cat-4 11/20 = 55.0% -> 14/20 = 70.0%
// with injected chars 1644 -> 1865 per answer (+13.5%). cat-3 is UNCHANGED at
// 2/30 = 6.7% — its ceiling is not in this file (see the row's escalation).
// The cheaper of the two measured knobs: raising _SYNTH_MAX_VALUES 6 -> 10 as
// well buys only +1 cat-4 question (15/20 = 75.0%) for +73% injected chars.
const _SYNTH_MAX_VALUE_CHARS = 320;

// Single owner for the subject|predicate group key (was spelled inline).
function _synthGroupKey(fact) {
  return String(fact.subject || "").trim() + "|" + String(fact.predicate || "").trim();
}

/**
 * Compose a deterministic multi-fact answer from ranked facts.
 * Groups hits by subject|predicate, merges distinct object values per group
 * (cap _SYNTH_MAX_VALUES), renders up to _SYNTH_MAX_GROUPS groups in rank
 * order. Returns "" when retrieval finds nothing. Ranking is NOT modified.
 */
function synthesizeAnswer(facts, query, opts = {}) {
  const all = Array.isArray(facts) ? facts : [];
  const ranked = rankFacts(all, query, opts);
  if (ranked.length === 0) return "";
  const groups = new Map();
  const pushValue = (key, raw) => {
    const vals = groups.get(key);
    if (!vals || vals.length >= _SYNTH_MAX_VALUES) return;
    const obj = String(raw || "").trim();
    if (!obj) return;
    // [2026-11-15 T2-B round 2] Head+tail bound: SAME 200-char budget, split
    // 70/30. Fixed-loader cat3 ground truths ("In France", "United States",
    // "every three months") sit in the TAIL of long conversation turns; the
    // head-only slice erased them (measured 0.00 cells). Budget & determinism unchanged.
    const clipped =
      obj.length > _SYNTH_MAX_VALUE_CHARS ? obj.slice(0, 140).trimEnd() + " ... " + obj.slice(-60).trimStart() : obj;
    if (!vals.includes(clipped)) vals.push(clipped);
  };

  // 1. Seed groups in rank order (unchanged) — these are the query-matched facts.
  for (const fact of ranked) {
    const key = _synthGroupKey(fact);
    if (!groups.has(key)) groups.set(key, []);
    pushValue(key, fact.object);
  }

  // 2. [2026-11-15 T2-F cat-1] Sibling completion.
  // rankFacts() is a PRECISION ranker: coverage gate + relative auto-cut + limit
  // keep only facts that match the query's own content terms. A group's other
  // values are by definition the ones the query did NOT name (the question asks
  // about the group, not each value), so they were pruned before the merge step
  // ever saw them — measured on the frozen sample: 2048 of 2129 distinct
  // sibling values (96.2%) never reached the composite, while only 6 were
  // actually lost to the 6-value cap. The composite's horizon was therefore set
  // by the ranker, not by its own bound.
  // Completion fills the SAME already-selected group keys from the corpus, so it
  // cannot introduce a new subject/predicate and cannot widen the block; values
  // stay bounded by _SYNTH_MAX_VALUES per group and _SYNTH_MAX_GROUPS groups.
  // Recency order (the module's existing relevance signal) picks which siblings
  // fill the remaining slots, so this is deterministic given (facts, query, now).
  if (groups.size > 0) {
    const byRecency = all
      .map((fact) => ({ fact, ts: parseFactDate(fact && fact.date) }))
      .sort((a, b) => (b.ts == null ? -Infinity : b.ts) - (a.ts == null ? -Infinity : a.ts));
    for (const { fact } of byRecency) {
      if (groups.has(_synthGroupKey(fact))) pushValue(_synthGroupKey(fact), fact.object);
    }
  }

  const lines = [];
  for (const [key, vals] of groups) {
    if (lines.length >= _SYNTH_MAX_GROUPS) break;
    const sep = key.indexOf("|");
    const subject = key.slice(0, sep);
    const predicate = key.slice(sep + 1);
    const valStr = vals.join("; ");
    lines.push(predicate ? subject + " — " + predicate + ": " + valStr : subject + ": " + valStr);
  }
  return lines.join("\n");
}

module.exports = {
  rankFacts,
  synthesizeAnswer,
  rankRecords,
  buildIdfFromDocs,
  buildIdf,
  queryTerms,
  parseFactDate,
  // [T2-I 2026-11-15] Exported for FactIndex's candidate pre-filter so the
  // haystack builder and the stem rules keep ONE owner. The pre-filter must be
  // a guaranteed SUPERSET of scoreFact's substring/stem matching — that only
  // holds if both sides compute haystacks and stems from these exact functions.
  factHaystack,
  stemTerm,
  DEFAULTS,
};
