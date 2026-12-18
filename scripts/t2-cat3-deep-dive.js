"use strict";
/**
 * T2-S B-bucket dissection (2026-11-15, Fay) — VERBATIM-COPIED ranker internals
 * (measurement only, edits no src/). queryTerms/stemIncludes/buildIdf/scoreFact
 * are byte-for-byte copies from src/memory-dci-pure/relevance-ranker.js so the
 * coverage-gate verdicts are exact (scoreFact is not exported).
 *
 * Companion to scripts/t2-cat3-classify.js (t2m): the FROZEN B bucket (cat-3
 * ids absent from top-30, per t2-samples-v1.json) is dissected here at scoreFact level to find
 * WHERE the evidence turn dies: extraction (totalHits=0), the coverage gate
 * (ubiquitous-only -> soft), or the floor/ratio cut cascade.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { tokenize } = require("../src/runtime/sdk/multilingual-tokenizer.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

// ---- verbatim from relevance-ranker.js ----
const FIELD_WEIGHT = { subject: 3, category: 2, predicate: 1.5, body: 1 };
const DEFAULTS = { ubiquityRatio: 0.25, maxQueryTerms: 24 };
function factHaystack(fact) {
  return [fact.subject || "", fact.predicate || "", fact.object || "", fact.category || ""].join(" ").toLowerCase();
}
function queryTerms(query, max = DEFAULTS.maxQueryTerms) {
  if (!query) return [];
  const raw = tokenize(String(query)) || [];
  const seen = new Set();
  const out = [];
  for (const t of raw) {
    let term = String(t).toLowerCase().trim();
    if (!term) continue;
    term = term.replace(/[?!.,;:'"'")+-]+$/g, "");
    if (!term) continue;
    if (term.length < 2 && /^[\x00-\x7f]+$/.test(term)) continue;
    if (seen.has(term)) continue;
    seen.add(term);
    out.push(term);
    if (out.length >= max) break;
  }
  return out;
}
function stemTerm(term) {
  if (typeof term !== "string" || term.length < 5) return null;
  for (const suf of ["'s", "ing", "ies", "ied", "ed", "es", "s", "er", "ers"]) {
    if (term.length - suf.length >= 4 && term.endsWith(suf)) {
      return term.slice(0, term.length - suf.length);
    }
  }
  return null;
}
function stemIncludes(text, term) {
  if (text.includes(term)) return true;
  const st = stemTerm(term);
  return st != null && text.includes(st);
}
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
function scoreFact(fact, terms, idfModel, opts = {}) {
  const subj = (fact.subject || "").toLowerCase();
  const cat = (fact.category || "").toLowerCase();
  const pred = (fact.predicate || "").toLowerCase();
  const body = factHaystack(fact);
  let rare = 0, hits = 0, score = 0;
  const damp = opts.ubiquityDamp ?? 0.35;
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
    if (inSubj || (!isUbiq && rawIdf != null && rawIdf >= (opts.rareThreshold ?? idfModel._rareThreshold ?? 0))) {
      rare += 1;
    }
  }
  return { score, rareHits: rare, totalHits: hits };
}
// ---- end verbatim ----

// FROZEN SAMPLE LOADER — single owner scripts/lib/t2-samples.js (queue 5.4:
// hardcoded id lists banned; the frozen file is the contract). The B bucket
// is whatever the frozen cat-3 set says it is today — no script-side literal.
const { loadFrozenSamples, assertShape } = require("./lib/t2-samples.js");
const frozen = loadFrozenSamples(process.argv);
const DATA_PATH = frozen.dataPath;
const loco = JSON.parse(fs.readFileSync(path.join(path.dirname(DATA_PATH), "locomo10.json"), "utf8"));
assertShape(Array.isArray(loco) && loco.length > 0, "locomo corpus must be a non-empty array next to the frozen samples file");
const cat3 = frozen.questions.filter((q) => String(q.category) === "3");
assertShape(cat3.length > 0, "no questions with category === '3' in frozen samples — wrong file?");

let zeroHit = 0, softGated = 0, hardLow = 0;
const lines = [];
for (const q of cat3) {
  assertShape(
    Number.isInteger(q.convIndex) && q.convIndex >= 0 && q.convIndex < loco.length,
    `question ${q.id}: convIndex=${JSON.stringify(q.convIndex)} out of range (loco convs=${loco.length})`,
  );
  const conv = loco[q.convIndex];
  const facts = factsFromConv(conv);
  const srcQa = (conv.qa || [])[q.qIndex] || {};
  const idToFact = new Map(facts.filter((f) => f.dia_id).map((f) => [f.dia_id, f]));
  const terms = queryTerms(q.question);
  const idfModel = buildIdf(facts, {});
  const vals = terms.map((t) => idfModel.idf.get(t)).filter((v) => v != null).sort((a, b) => a - b);
  idfModel._rareThreshold = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  const modes = [];
  for (const eid of srcQa.evidence || []) {
    const f = idToFact.get(eid);
    if (!f) { modes.push(`${eid}:UNRESOLVABLE`); continue; }
    const s = scoreFact(f, terms, idfModel, {});
    const m = s.totalHits === 0 ? "ZERO-HIT" : (s.rareHits >= 1 || s.totalHits >= 2 ? "hard" : "SOFT");
    modes.push(`${eid}:${m}(h${s.totalHits}/r${s.rareHits})`);
    if (s.totalHits === 0) zeroHit += 1;
    else if (m === "SOFT") softGated += 1;
    else hardLow += 1;
  }
  lines.push(`${q.id}\tn=${facts.length}\t${modes.join(" ")}`);
}
console.log(`data: ${DATA_PATH}  (frozen t2-samples-v1, cat-3 n=${cat3.length})`);
console.log(lines.join("\n"));
console.log(`\nSUB-MODES over cat-3 evidence turns: ZERO-HIT(totalHits=0 lexical gap)=${zeroHit}  SOFT-GATED(ubiquitous-only, dead rescue)=${softGated}  hard-scored-but-low=${hardLow}`);
