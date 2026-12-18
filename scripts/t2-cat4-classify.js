"use strict";
/**
 * T2-H cat-4 failure classifier v2 (2026-11-15, Fay) — MEASUREMENT ONLY, edits no src/.
 * Queue spec: classify each failing cat-4 question (frozen t2-samples-v1.json, cat4=20)
 *   A = fact missing (evidence turn absent from the full-session corpus)
 *   B = wrong fact retrieved (evidence in corpus but NOT in top-8 ranked list)
 *   C = right fact but model answered wrong (evidence in top-8, answer recall < 0.5)
 * v2 FIX over v1 + sibling scripts/t2-cat3-probe.js: corpus now covers ALL session_*
 * keys (v1 capped s<=10 but LoCoMo convs have 19-32 sessions — evidence D11..D32
 * was invisible, misclassifying 13/20 as A; found via dia_id probe D23:1).
 * Harness = deterministic proxy: relevance-ranker over per-turn facts; SYNTH answer
 * (synthesizeAnswer, limit 8); recall >= 0.5 = correct. evRank shows rank in top-30
 * so near-misses (rank 9-30) are visible. No LLM, no src edits.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require(path.join(__dirname, "..", "src", "memory-dci-pure", "relevance-ranker.js"));
const { resolveTurnId } = require("../src/memory-dci-pure/fact-provenance.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY/Benchmark/data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");

const STOP = new Set(
  "what which who whom whose when where why how does do did is are was were the a an of in on at to for with and or but if about his her their its it he she they them i you we me my your as that this these those has have had not no yes from by there then than so very just also".split(/\s+/),
);

function contentTokens(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => (t.length > 2 || /^\d+$/.test(t)) && !STOP.has(t));
}

function recall(answer, groundTruth) {
  const gt = contentTokens(groundTruth);
  if (!gt.length) return 0;
  const ans = new Set(contentTokens(answer));
  let hit = 0;
  for (const t of gt) if (ans.has(t)) hit += 1;
  return hit / gt.length;
}

function factsFromConv(conv) {
  const facts = [];
  const conversation = conv.conversation || {};
  // v2: ALL session_* keys — no artificial cap (convs have up to 32 sessions)
  const sessionKeys = Object.keys(conversation)
    .filter((k) => /^session_\d+$/.test(k))
    .sort((a, b) => Number(a.split("_")[1]) - Number(b.split("_")[1]));
  for (const sk of sessionKeys) {
    const turns = conversation[sk];
    if (!Array.isArray(turns)) continue;
    const dtRaw = String(conversation[`${sk}_date_time`] || "");
    const m = dtRaw.match(/(\d{1,2}\s+[A-Za-z]+,?\s+\d{4})/);
    let date = null;
    if (m) {
      const t = Date.parse(m[1].replace(/,/g, ""));
      if (!Number.isNaN(t)) date = t;
    }
    for (const turn of turns) {
      if (!turn || !turn.text) continue;
      facts.push({
        subject: turn.speaker || "",
        predicate: "said",
        object: String(turn.text).trim(),
        category: "conversation",
        date,
        dia_id: resolveTurnId(turn),
      });
    }
  }
  return facts;
}

function main() {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const cat4 = samples.questions.filter((q) => String(q.category) === "4");

  const rows = [];
  const buckets = { A: [], B: [], C: [], OK: [] };
  for (const q of cat4) {
    const conv = loco[q.convIndex];
    const facts = factsFromConv(conv);
    const srcQa = (conv.qa || [])[q.qIndex] || {};
    const evIds = srcQa.evidence || [];
    const idToText = new Map(facts.filter((f) => f.dia_id).map((f) => [f.dia_id, f.object]));
    const evTexts = evIds.map((id) => idToText.get(id)).filter(Boolean);
    const factMissing = evTexts.length === 0;

    const ranked30 = ranker.rankFacts(facts, q.question, { limit: 30 });
    const rankedObjects = ranked30.map((f) => String(f.object || ""));
    let bestRank = Infinity;
    for (const et of evTexts) {
      const idx = rankedObjects.findIndex((ro) => ro === et || ro.includes(String(et).slice(0, 60)));
      if (idx >= 0 && idx + 1 < bestRank) bestRank = idx + 1;
    }
    const synthAns = typeof ranker.synthesizeAnswer === "function"
      ? String(ranker.synthesizeAnswer(facts, q.question, { limit: 8 }) || "")
      : "";
    const synth30 = typeof ranker.synthesizeAnswer === "function"
      ? String(ranker.synthesizeAnswer(facts, q.question, { limit: 30 }) || "")
      : "";
    const r = recall(synthAns, q.groundTruth);
    const r30 = recall(synth30, q.groundTruth);

    let bucket;
    if (factMissing) bucket = "A";
    else if (bestRank === Infinity) bucket = "B";
    else if (bestRank <= 8 && r >= 0.5) bucket = "OK";
    else bucket = "C";
    buckets[bucket].push(q.id);

    rows.push({
      id: q.id, bucket, evRank: bestRank === Infinity ? "-" : String(bestRank),
      recall: r.toFixed(2), recall30: r30.toFixed(2), nFacts: facts.length,
      question: String(q.question).slice(0, 90),
      gt: String(q.groundTruth).slice(0, 40),
      synth: synthAns.slice(0, 60).replace(/\s+/g, " "),
    });
  }

  console.log("=== T2-H cat-4 failure classification v2 (FULL-session corpus, SYNTH proxy) ===");
  for (const row of rows) {
    console.log(
      `${row.id}\t${row.bucket}\tevRank=${row.evRank}\tr=${row.recall}\tr30=${row.recall30}\tn=${row.nFacts}\t${row.question}\t| GT: ${row.gt}\t| ANS: ${row.synth}`,
    );
  }
  console.log(
    `TOTALS: A(fact missing)=${buckets.A.length}  B(wrong fact retrieved)=${buckets.B.length}  C(right fact,answer wrong)=${buckets.C.length}  OK(correct)=${buckets.OK.length}`,
  );
  console.log("A_ids:", buckets.A.join(",") || "-");
  console.log("B_ids:", buckets.B.join(",") || "-");
  console.log("C_ids:", buckets.C.join(",") || "-");
  console.log("OK_ids:", buckets.OK.join(",") || "-");
}

main();
