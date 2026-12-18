#!/usr/bin/env node
/**
 * t2ah-multihop-probe.js — does a SECOND retrieval hop recover multi-hop evidence?
 *
 * WHY: cat-1 questions need 3.13 evidence turns on average (median 3), while cat-4
 * needs 1.07. Measured evidence-surfaced: cat-4 15/20 (75%), cat-1 1/20 (5%).
 * A single retrieval pass with a bounded top-K cannot structurally deliver 3 turns.
 *
 * WHAT THIS MEASURES (deterministic, no LLM, no API):
 *   baseline : rankFacts(question, limit=15)             -> evidence hit?
 *   hop-2    : hop1 UNION rankFacts(entities from hop1)  -> evidence hit?
 * Entity source is the hop-1 result set itself (speakers + distinctive tokens),
 * which is exactly what a sub-agent per hop would hand to the next hop.
 *
 * MEASUREMENT ONLY — no product code, no defaults changed.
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
      facts.push({
        subject: t.speaker || "",
        predicate: "said",
        object: String(t.text).trim(),
        category: "conversation",
        date: s.dateStr,
        dia_id: t.dia_id || null,
      });
    }
  }
  return facts;
}

function entitiesFrom(facts, question) {
  const seen = new Set();
  const out = [];
  const add = (w) => {
    const k = String(w).toLowerCase();
    if (k.length < 3 || STOP.has(k) || seen.has(k)) return;
    seen.add(k);
    out.push(String(w));
  };
  for (const f of facts) {
    if (f.subject) add(f.subject);
    for (const m of String(f.object).match(/\b[A-Z][a-z]{2,}\b/g) || []) add(m);
  }
  const qtoks = String(question).toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 3 && !STOP.has(w));
  return out.filter((e) => !qtoks.includes(e.toLowerCase())).slice(0, 6);
}

const LIMIT = 15;
let rows = [];
const cat1 = (samples.questions || []).filter((q) => String(q.category) === "1");

for (const q of cat1) {
  const conv = convs[q.conv ?? q.convIndex];
  if (!conv) continue;
  const facts = factsOf(conv);
  if (!facts.length) continue;
  const idf = buildIdf(facts);

  const gold = new Set((conv.qa?.[q.qi ?? q.qIndex]?.evidence) || []);
  const hit = (list) => {
    const got = new Set(list.map((f) => f.dia_id).filter(Boolean));
    let any = false;
    for (const g of gold) if (got.has(g)) { any = true; break; }
    let all = gold.size > 0;
    for (const g of gold) if (!got.has(g)) { all = false; break; }
    return { any, all };
  };

  // baseline: single pass
  const b1 = rankFacts(facts, q.question, { limit: LIMIT, idfModel: { ...idf, _rareThreshold: null } });
  const baseHit = hit(b1);

  // hop 2: entities from hop-1, then merge
  const ents = entitiesFrom(b1, q.question);
  const probe = [q.question, ...ents].join(" ");
  const b2 = rankFacts(facts, probe, { limit: LIMIT, idfModel: { ...idf, _rareThreshold: null } });
  const merged = new Map();
  for (const f of [...b1, ...b2]) if (f.dia_id && !merged.has(f.dia_id)) merged.set(f.dia_id, f);
  const hopHit = hit([...merged.values()]);

  // hop 3: entities from hop-2, accumulate
  const ents2 = entitiesFrom([...merged.values()], probe);
  const probe3 = [probe, ...ents2].join(" ");
  const b3 = rankFacts(facts, probe3, { limit: LIMIT, idfModel: { ...idf, _rareThreshold: null } });
  for (const f of b3) if (f.dia_id && !merged.has(f.dia_id)) merged.set(f.dia_id, f);
  const hop3Hit = hit([...merged.values()]);

  // arm 3: question-entity fan-out — one probe per entity NAMED IN THE QUESTION
  const qEnts = (String(q.question).match(/\b[A-Z][a-z]{2,}\b/g) || [])
    .filter((w) => !STOP.has(w.toLowerCase()))
    .filter((w, i, a) => a.indexOf(w) === i)
    .slice(0, 4);
  const fan = new Map();
  for (const f of b1) if (f.dia_id) fan.set(f.dia_id, f);
  for (const e of qEnts) {
    const fe = rankFacts(facts, e, { limit: 8, idfModel: { ...idf, _rareThreshold: null } });
    for (const f of fe) if (f.dia_id && !fan.has(f.dia_id)) fan.set(f.dia_id, f);
  }
  const fanHit = hit([...fan.values()]);

  rows.push({ id: q.id, gold: gold.size, ents: ents.length, qents: qEnts.length, baseAny: baseHit.any, hopAny: hopHit.any, hop3Any: hop3Hit.any, fanAny: fanHit.any, baseAll: baseHit.all, hopAll: hopHit.all, hop3All: hop3Hit.all, fanAll: fanHit.all });
}

const n = rows.length;
const sum = (k) => rows.filter((r) => r[k]).length;
const pct = (x) => `${x}/${n} (${(100 * x / Math.max(1, n)).toFixed(0)}%)`;

console.log(`cat-1 questions measured: ${n}   (gold evidence median ${rows.map(r=>r.gold).sort((a,b)=>a-b)[Math.floor(n/2)]})`);
console.log(`  ANY evidence surfaced   single-pass ${pct(sum("baseAny"))}  ->  2-hop ${pct(sum("hopAny"))}  ->  3-hop ${pct(sum("hop3Any"))}  ->  q-entity fan-out ${pct(sum("fanAny"))}`);
console.log(`  ALL evidence surfaced   single-pass ${pct(sum("baseAll"))}  ->  2-hop ${pct(sum("hopAll"))}  ->  3-hop ${pct(sum("hop3All"))}  ->  q-entity fan-out ${pct(sum("fanAll"))}`);
console.log(`  avg entities forwarded per question: ${(rows.reduce((a, r) => a + r.ents, 0) / Math.max(1, n)).toFixed(1)}`);
const flipped = rows.filter((r) => !r.baseAny && r.hopAny).length;
console.log(`  flipped by hop-2: ${flipped}   lost by hop-2: ${rows.filter((r) => r.baseAny && !r.hopAny).length}`);
