#!/usr/bin/env node
/**
 * t2au-depth-curve.js — is cat-1 a RANKING problem (more depth fixes it) or a RETRIEVAL
 * problem (gold is simply unrankable)?
 *
 * T2-AJ classified cat-1's missing gold turns: 0% absent, 44% below the relevance floor,
 * 48% ranked 16-243. That 48% is the useful part — those turns ARE rankable, just deep. So
 * the untested dimension is DEPTH. Every arm so far was measured at k=15.
 *
 * Reports evidence surfaced for cat-1 (and cat-3 as control) at k = 15 / 30 / 60 / 120 / all,
 * using the same rankFacts the production grep lane uses, so the curve is directly
 * comparable with the arm numbers already published.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const { rankFacts, buildIdf } = require(path.join(REPO, "src/memory-dci-pure/relevance-ranker.js"));

const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");
const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
const convs = Array.isArray(raw) ? raw : Object.values(raw);

function factsOf(conv) {
  const facts = [];
  const cv = conv.conversation || {};
  for (const k of Object.keys(cv)) {
    if (!/^session_\d+$/.test(k) || !Array.isArray(cv[k])) continue;
    const dateStr = (cv[k + "_date_time"] || "").slice(0, 10) || null;
    for (const t of cv[k]) {
      if (!t || !t.text) continue;
      facts.push({
        subject: t.speaker || "",
        predicate: "said",
        object: String(t.text).trim(),
        category: "conversation",
        date: dateStr,
        dia_id: t.dia_id || null,
      });
    }
  }
  return facts;
}

const KS = [15, 30, 60, 120];

for (const cat of ["1", "3"]) {
  const qs = samples.questions.filter((q) => String(q.category) === cat);
  const stats = KS.map(() => ({ any: 0, all: 0, recall: 0, n: 0 }));

  for (const q of qs) {
    const conv = convs[q.conv ?? q.convIndex];
    if (!conv) continue;
    const gold = new Set((conv.qa?.[q.qi ?? q.qIndex]?.evidence) || []);
    if (!gold.size) continue;
    const facts = factsOf(conv);
    if (!facts.length) continue;
    const idf = buildIdf(facts);

    // rank ONCE at full depth, then slice — identical ordering for every k
    const ranked = rankFacts(facts, q.question, {
      limit: facts.length,
      idfModel: { ...idf, _rareThreshold: null },
    });

    KS.forEach((k, i) => {
      const got = new Set(ranked.slice(0, k).map((f) => f.dia_id).filter(Boolean));
      const hits = [...gold].filter((g) => got.has(g)).length;
      const s = stats[i];
      s.n++;
      s.recall += hits / gold.size;
      if (hits > 0) s.any++;
      if (hits === gold.size) s.all++;
    });
  }

  console.log(`\ncat-${cat} (n=${stats[0].n})`);
  console.log("  k      ANY            ALL            mean recall");
  KS.forEach((k, i) => {
    const s = stats[i];
    if (!s.n) return;
    const p = (x) => `${x}/${s.n}`.padEnd(6) + `(${((100 * x) / s.n).toFixed(0)}%)`.padEnd(7);
    console.log(`  ${String(k).padEnd(6)} ${p(s.any)} ${p(s.all)} ${(s.recall / s.n).toFixed(3)}`);
  });
}
