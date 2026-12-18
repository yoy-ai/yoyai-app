/**
 * email-semantic-scorers — pure scoring strategies for the hybrid email search.
 * Extracted 2026-11-17 (COMPLEXITY BATCH 2) from email-semantic.js search(),
 * which had grown to cognitive-complexity 134. Every function here is pure
 * over its arguments (no this, no module state beyond the env-tunable
 * constants it owns) so the strategies are testable and the orchestrator
 * stays readable. Formulas are byte-identical to the pre-split code — pinned
 * by a frozen-clock golden-envelope diff (source/rank/score equality) and the
 * existing w5 unit suite.
 */

const RECENCY_WEIGHT = parseFloat(process.env.YOY_EMAIL_RECENCY_W || "0.05");
const EXPANSION_MIN_SEED_COS = parseFloat(process.env.YOY_EMAIL_EXPAND_MIN_COS || "0.5");
const CJK_RUN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+/g;
// Boilerplate that must never drive query expansion.
const EXPANSION_STOPWORDS = new Set(
  (
    "the and for you your with that this from have has had was were will would can could should " +
    "all any our out who what when where how its been being been does did not are but his her their them they " +
    "please thanks thank regards dear hello best kind mail email sent wrote subject re fwd forwarded original message " +
    "http https www com net org html div span href gmail yoyai liteco"
  ).split(" "),
);

// Script-aware query classification: one Han/Kana/Hangul character is a
// complete word (稅, 保険, 집).
function isCJKQuery(q) {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(q);
}

// Fusion weights (tunable so the benchmark can fit them; defaults = the
// 2026-10-19 grid-fit values, bridge 1.3 = 2026-10-24 P5 live sweep winner).
function fusionWeights(overrides) {
  return Object.assign(
    {
      bm25: parseFloat(process.env.YOY_EMAIL_W_BM25 || "1.3"),
      semantic: parseFloat(process.env.YOY_EMAIL_W_SEM || "1.0"),
      literal: parseFloat(process.env.YOY_EMAIL_W_LITERAL || "0.5"),
      expanded: parseFloat(process.env.YOY_EMAIL_W_EXPANDED || "0.35"),
      bridge: parseFloat(process.env.YOY_EMAIL_W_BRIDGE || "1.3"),
    },
    overrides || {},
  );
}

// BM25 trust scaling: lexical overlap only helps when the query shares terms
// with the mailbox (a CJK query over a Latin archive scores 0 overlap and
// fusing it full-strength cost -5.9pt MRR). Continuous — the old 0.6 step
// function let a 2-of-3 match vote as loudly as an exact-token match.
function bm25TrustWeight(matchedRatio, hasVectors, W) {
  const trust = hasVectors ? matchedRatio : 1;
  return trust >= 0.34 ? W.bm25 * (0.4 + 0.6 * Math.min(1, trust)) : 0;
}

// Recency inside the semantic score (cosine spread across a mailbox is ~0.05,
// so this is a real ranking signal; must be applied BEFORE rank fusion).
function semanticScore(cos, m) {
  let sc = cos;
  const ts0 = Date.parse(m.date || 0);
  if (ts0 > 0) sc += RECENCY_WEIGHT * Math.exp(-((Date.now() - ts0) / 86400000) / 365);
  return sc;
}

// Post-fusion recency tiebreak — multiplicative, capped at +3%.
function applyRecencyTiebreak(fused, meta) {
  const now = Date.now();
  for (const f of fused) {
    const m = meta.get(f.id);
    const ts = m ? Date.parse(m.date || 0) : NaN;
    if (ts > 0) {
      const ageDays = (now - ts) / 86400000;
      f.score *= 1 + 0.03 * Math.exp(-ageDays / 365);
    }
  }
}

// Account gate (single owner — was hand-copied into 3 retrievers).
function inAccount(m, account) {
  return !account || !m || !m.account || m.account === account;
}

// Lexical overlap gate: literal and expansion legs only vote when the lexical
// leg is dead (literal correlates with BM25; double-counting cost -32pt MRR
// on "receipt"). Was duplicated as `lexicalDead` AND `crossLingual`.
function lexicalDead(bmStats) {
  return !bmStats || bmStats.matchedRatio < 0.34;
}

// Expansion seed quality guard (weak top-1 injects noise, measured -7pt).
function seedConfident(semRanked) {
  return !!(semRanked && semRanked[0] && (semRanked[0].cos || 0) >= EXPANSION_MIN_SEED_COS);
}

// Exact-phrase leg: subject/from/snippet/attachment haystack scan. Ordering
// inherits the semantic (or BM25) rank order — archive-file order let an
// arbitrary exact-phrase hit outrank semantic rank-1.
function rankLiteral(q, semRanked, bmStats, meta, account) {
  const ql = q.toLowerCase();
  const literalIds = new Set();
  for (const [id, m] of meta) {
    if (account && m.account && m.account !== account) continue;
    const hay = (
      (m.subject || "") +
      " " +
      (m.from || "") +
      " " +
      (m.snippet || "") +
      " " +
      (m.attachments || []).join(" ") +
      " " +
      (m.attachmentText || "")
    ).toLowerCase();
    if (hay.includes(ql)) literalIds.add(id);
  }
  const base = (semRanked || (bmStats ? bmStats.ranked : [])).map((r) => r.id);
  const ranked = base.filter((id) => literalIds.has(id));
  const seen = new Set(ranked);
  for (const id of literalIds) if (!seen.has(id)) ranked.push(id);
  return ranked;
}

// Cross-lingual expansion terms from the semantic top seeds: distinctive
// Latin words + CJK bigrams (a Latin-only split saw no terms in a CJK
// archive). Consensus = a term at least two seeds agree on; single-seed
// terms injected noise, which is why the old code needed a cosine guard.
function expandSeedTerms(seeds, query, meta) {
  const seedTerms = new Map();
  const queryTerms = new Set(String(query).toLowerCase().split(/\s+/).filter(Boolean));
  for (const seed of seeds) {
    const m = meta.get(seed.id);
    if (!m) continue;
    const seedText = ((m.subject || "") + " " + (m.excerpt || m.snippet || "")).toLowerCase();
    for (const tok of seedText.replace(CJK_RUN, " ").split(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff]+/)) {
      if (tok.length < 3 || tok.length > 24) continue;
      if (queryTerms.has(tok)) continue;
      if (EXPANSION_STOPWORDS.has(tok)) continue;
      seedTerms.set("w:" + tok, (seedTerms.get("w:" + tok) || 0) + 1);
    }
    for (const run of seedText.match(CJK_RUN) || []) {
      const chars = [...run];
      if (chars.length === 1) {
        seedTerms.set("u:" + chars[0], (seedTerms.get("u:" + chars[0]) || 0) + 1);
        continue;
      }
      for (let i = 0; i < chars.length - 1; i++) {
        const bg = chars[i] + chars[i + 1];
        if (queryTerms.has(bg)) continue;
        seedTerms.set("b:" + bg, (seedTerms.get("b:" + bg) || 0) + 1);
      }
    }
  }
  const consensus = [...seedTerms.entries()].filter(([, c]) => c >= 2);
  const pool = consensus.length >= 2 ? consensus : [];
  return pool
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([t]) => t);
}

module.exports = {
  isCJKQuery,
  fusionWeights,
  bm25TrustWeight,
  semanticScore,
  applyRecencyTiebreak,
  inAccount,
  lexicalDead,
  seedConfident,
  rankLiteral,
  expandSeedTerms,
};
