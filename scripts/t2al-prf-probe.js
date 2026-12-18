#!/usr/bin/env node
/**
 * t2al-prf-probe.js — corpus-derived query expansion (pseudo-relevance feedback).
 *
 * WHY: cat-1's gold turns share ZERO content tokens with the question 64.2% of the
 * time (cat-3: 46.8%). Lexical retrieval cannot bridge that, and the existing AE
 * expansion costs an LLM call + 3 full pipelines (~2.1-2.6s) while adding 0 facts in
 * 117/117 observed production fires.
 *
 * THIS APPROACH (deterministic, zero LLM, zero network):
 *   1. rank once with the question
 *   2. from the top-K results, collect content tokens NOT already in the question,
 *      keeping only those that recur across >= 2 results (co-occurrence, not noise)
 *   3. re-rank with question + those tokens, merge by dia_id
 * It is the cheapest possible form of "the corpus knows what the query means".
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { rankFacts, buildIdf, queryTerms } = require(path.join(REPO, "src/memory-dci-pure/relevance-ranker.js"));

const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");
const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
const convs = Array.isArray(raw) ? raw : Object.values(raw);

function sessionsOf(conv) {
  const cv = conv.conversation || {};
  const out = [];
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key) || !Array.isArray(cv[key])) continue;
    out.push({ turns: cv[key], dateStr: (cv[key + "_date_time"] || "").slice(0, 10) || null });
  }
  return out;
}
function factsOf(conv) {
  const facts = [];
  for (const s of sessionsOf(conv)) {
    for (const t of s.turns) {
      if (!t || !t.text) continue;
      facts.push({ subject: t.speaker || "", predicate: "said", object: String(t.text).trim(),
        category: "conversation", date: s.dateStr, dia_id: t.dia_id || null });
    }
  }
  return facts;
}

const KI = 15;
const TOPK_FEEDBACK = 10;
const MAX_EXPAND = 5;

function run(cat) {
  const qs = (samples.questions || []).filter((q) => String(q.category) === String(cat));
  const acc = { baseAny: 0, baseAll: 0, prfAny: 0, prfAll: 0, n: 0 };
  for (const q of qs) {
    const conv = convs[q.conv ?? q.convIndex];
    if (!conv) continue;
    const facts = factsOf(conv);
    if (!facts.length) continue;
    const idf = buildIdf(facts);
    const gold = new Set((conv.qa?.[q.qi ?? q.qIndex]?.evidence) || []);
    if (!gold.size) continue;
    const judge = (list) => {
      const got = new Set(list.map((f) => f.dia_id).filter(Boolean));
      return { any: [...gold].some((g) => got.has(g)), all: [...gold].every((g) => got.has(g)) };
    };

    const b = rankFacts(facts, q.question, { limit: KI, idfModel: { ...idf, _rareThreshold: null } });
    const jb = judge(b);

    // pseudo-relevance feedback: tokens recurring across the top results
    const qSet = new Set(queryTerms(q.question, 40).map((t) => t.toLowerCase()));
    const freq = new Map();
    for (const f of b.slice(0, TOPK_FEEDBACK)) {
      for (const t of new Set(queryTerms(`${f.subject} ${f.object}`, 200).map((x) => x.toLowerCase()))) {
        if (t.length < 4 || qSet.has(t)) continue;
        freq.set(t, (freq.get(t) || 0) + 1);
      }
    }
    const expand = [...freq.entries()].filter(([, n]) => n >= 2).sort((a, b2) => b2[1] - a[1]).slice(0, MAX_EXPAND).map(([t]) => t);

    const merged = new Map();
    for (const f of b) if (f.dia_id) merged.set(f.dia_id, f);
    if (expand.length) {
      const p = rankFacts(facts, q.question + " " + expand.join(" "), { limit: KI, idfModel: { ...idf, _rareThreshold: null } });
      for (const f of p) if (f.dia_id && !merged.has(f.dia_id)) merged.set(f.dia_id, f);
    }
    const jp = judge([...merged.values()]);

    acc.n++;
    acc.baseAny += jb.any ? 1 : 0; acc.baseAll += jb.all ? 1 : 0;
    acc.prfAny += jp.any ? 1 : 0; acc.prfAll += jp.all ? 1 : 0;
  }
  const pc = (x) => `${x}/${acc.n} (${(100 * x / Math.max(1, acc.n)).toFixed(0)}%)`;
  console.log(`cat-${cat}: n=${acc.n}`);
  console.log(`  ANY  single ${pc(acc.baseAny)}  ->  +PRF ${pc(acc.prfAny)}`);
  console.log(`  ALL  single ${pc(acc.baseAll)}  ->  +PRF ${pc(acc.prfAll)}`);
}

for (const c of [1, 3]) run(c);
