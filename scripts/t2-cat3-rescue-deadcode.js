"use strict";
/**
 * T2-S rescue-path liveness probe (2026-11-15, Fay) — MEASUREMENT ONLY.
 * The ranker's soft-bucket rescue only fires when selected.length < limit
 * ("demoted, not erased"). On LoCoMo-sized corpora (400-700 turns) the strict
 * pool always fills the window, so rescue is dead code; widenCap (opt-in,
 * default 0 per O1 revert) is the only alternate path. This probe measures:
 * does ANY widenCap in {8,16,32} surface the FROZEN B-bucket evidence turns,
 * and at what rank?
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

// FROZEN SAMPLE LOADER — single owner scripts/lib/t2-samples.js (queue 5.4:
// hardcoded B_IDS banned; the frozen file is the contract).
const { loadFrozenSamples, assertShape } = require("./lib/t2-samples.js");
const frozen = loadFrozenSamples(process.argv);
const DATA_PATH = frozen.dataPath;
const loco = JSON.parse(fs.readFileSync(path.join(path.dirname(DATA_PATH), "locomo10.json"), "utf8"));
assertShape(Array.isArray(loco) && loco.length > 0, "locomo corpus must be a non-empty array next to the frozen samples file");
const cat3 = frozen.questions.filter((q) => String(q.category) === "3");
assertShape(cat3.length > 0, "no questions with category === '3' in frozen samples — wrong file?");

let surfaced = 0, total = 0;
for (const q of cat3) {
  assertShape(
    Number.isInteger(q.convIndex) && q.convIndex >= 0 && q.convIndex < loco.length,
    `question ${q.id}: convIndex=${JSON.stringify(q.convIndex)} out of range (loco convs=${loco.length})`,
  );
  const conv = loco[q.convIndex];
  const facts = factsFromConv(conv);
  const srcQa = (conv.qa || [])[q.qIndex] || {};
  const idToFact = new Map(facts.filter((f) => f.dia_id).map((f) => [f.dia_id, f]));
  const out = [];
  for (const cap of [8, 16, 32]) {
    const ranked = ranker.rankFacts(facts, q.question, { limit: 30, widenCap: cap });
    const objs = ranked.map((f) => String(f.object || ""));
    let best = Infinity;
    for (const eid of srcQa.evidence || []) {
      const f = idToFact.get(eid);
      if (!f) continue;
      const idx = objs.findIndex((o) => o === String(f.object) || o.includes(String(f.object).slice(0, 60)));
      if (idx >= 0 && idx + 1 < best) best = idx + 1;
    }
    if (best !== Infinity) surfaced += 1;
    total += 1;
    out.push(`cap${cap}=${best === Infinity ? "-" : best}`);
  }
  console.log(`${q.id}\t${out.join(" ")}`);
}
console.log(`\nFROZEN cat-3 questions with evidence surfaced at ANY widenCap: ${surfaced}/${total}`);
