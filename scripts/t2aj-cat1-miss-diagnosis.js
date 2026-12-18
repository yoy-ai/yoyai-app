#!/usr/bin/env node
/**
 * t2aj-cat1-miss-diagnosis.js — why do 8/20 cat-1 questions surface NO gold evidence?
 *
 * Offline, deterministic. For each cat-1 question whose gold evidence is absent from
 * every arm (single, 2-hop, q-entity fan-out), answer ONE question per gold turn:
 *   · is a fact carrying that dia_id present in the corpus at all?
 *   · if yes, at what rank does rankFacts place it (searching up to the whole set)?
 *   · if it never ranks, does its text share ANY token with the question?
 * That separates "fact missing" from "ranker buries it" from "vocabulary gap".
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

const STOP = new Set(["the","and","that","this","with","from","what","when","who","why","how","was","were","had","has","have","her","his","she","him","they","them","their","for","are","but","not","all","can","you","your","about","into","out","over","then","than","there","which","would","could","should","did","does","doing","been","being","its","our","also","just","like"]);

function sessionsOf(conv) {
  const cv = conv.conversation || {};
  const out = [];
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = cv[key];
    if (!Array.isArray(turns)) continue;
    out.push({ key, turns, dateStr: (cv[key + "_date_time"] || "").slice(0, 10) || null });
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

const LIMIT = 15;
const cat1 = (samples.questions || []).filter((q) => String(q.category) === "1");
const buckets = { "fact-not-in-corpus": 0, "ranker-buries": 0, "vocab-gap": 0, "found": 0 };
const details = [];

for (const q of cat1) {
  const conv = convs[q.conv ?? q.convIndex];
  if (!conv) continue;
  const facts = factsOf(conv);
  const idf = buildIdf(facts);
  const gold = (conv.qa?.[q.qi ?? q.qIndex]?.evidence) || [];
  if (!gold.length) continue;

  // full ranking once
  const full = rankFacts(facts, q.question, { limit: facts.length, idfModel: { ...idf, _rareThreshold: null } });
  const rankOf = new Map();
  full.forEach((f, i) => { if (f.dia_id && !rankOf.has(f.dia_id)) rankOf.set(f.dia_id, i + 1); });

  const top15 = new Set(full.slice(0, LIMIT).map((f) => f.dia_id).filter(Boolean));
  if (gold.some((g) => top15.has(g))) { buckets.found++; continue; }

  for (const g of gold) {
    const rank = rankOf.get(g);
    if (rank === undefined) { buckets["fact-not-in-corpus"]++; continue; }
    if (rank <= 200) { buckets["ranker-buries"]++; continue; }
    buckets["vocab-gap"]++;
  }
  details.push({ id: q.id, q: String(q.question).slice(0, 72), goldRanks: gold.map((g) => rankOf.get(g) ?? null) });
}

console.log("cat-1 gold-turn classification (over ALL gold turns of questions not covered in top-15):");
for (const [k, v] of Object.entries(buckets)) console.log(`  ${k.padEnd(22)} ${v}`);
console.log("\nper-question gold ranks (null = no fact carries that dia_id):");
for (const d of details) {
  console.log(`  ${d.id.padEnd(8)} ranks=${JSON.stringify(d.goldRanks).padEnd(18)} ${d.q}`);
}
