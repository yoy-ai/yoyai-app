"use strict";
/**
 * T2-S cat-3 failure classifier v2 (2026-11-15, Fay) — MEASUREMENT ONLY, edits no src/.
 * Hardened per debt-queue line 31 (score 3.8): v1 crashed off-machine with
 * `TypeError: Cannot read properties of undefined (reading 'qa')` at the conv lookup —
 * the script assumed a dataset shape/count it never verified. v2:
 *   (1) dataset resolved via explicit --data flag with a documented default, then
 *       ASSERT conversation count and qa shape before looping;
 *   (2) unresolved conv/question ids fail with a clear fatal message, not a TypeError;
 *   (3) header prints dataset path + conv count + question count so every run is
 *       self-describing and the B/C/A split is reproducible from the PR alone.
 * Buckets unchanged from v1:
 *   A = fact never extracted/ingested (evidence dia_id absent from the full-session corpus)
 *   B = extracted but retrieval misses it (evidence in corpus, NOT in rankFacts top-30)
 *   C = needs cross-session synthesis the ranker/synth can't see (evidence in top-30,
 *       answer recall < 0.5)
 *   OK = evidence in top-8 AND answer recall >= 0.5
 * Method mirrors the proven T2-H cat-4 classifier v2: ALL session_* keys (no 1..10
 * window — LoCoMo convs carry 19-32 sessions), digit-exempt grading, same
 * evidence-text matcher (`===` or prefix-60 includes), evRank checked at top-60.
 * Harness = deterministic proxy: relevance-ranker + synthesizeAnswer; recall >= 0.5
 * = correct. No LLM.
 * Usage: node scripts/t2-cat3-classify.js [--data /path/to/t2-samples-v1.json]
 *
 * [queue 5.4 fix 2026-11-15] recall ground truth now reads the frozen contract
 * field `answer` (v2 read `groundTruth`, which does not exist in
 * t2-samples-v1.json -> recall was computed against "undefined": r=0.00, OK=0);
 * data loading delegated to the single owner scripts/lib/t2-samples.js.
 */
const fs = require("fs");
const path = require("path");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

function fatal(msg) {
  console.error("FATAL: " + msg);
  process.exit(1);
}

// queue 5.4: data loading/shape validation delegated to the single owner
// scripts/lib/t2-samples.js (was a local re-implementation).
const { loadFrozenSamples, assertShape } = require("./lib/t2-samples.js");
const frozen = loadFrozenSamples(process.argv);
const DATA = frozen.dataPath;
const LOCOMO = path.join(path.dirname(DATA), "locomo10.json");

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

function main() {
  if (!fs.existsSync(LOCOMO)) fatal(`locomo corpus not found next to samples: ${LOCOMO} (override with --data <path>)`);
  let loco;
  try {
    loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  } catch (e) {
    fatal(`locomo file is not valid JSON: ${LOCOMO} (${e.message})`);
  }
  assertShape(loco && Array.isArray(loco), "locomo corpus must be a non-empty array of conversations");

  const cat3 = frozen.questions.filter((q) => String(q.category) === "3");
  assertShape(cat3.length > 0, "no questions with category === '3' in frozen samples — wrong file?");

  const resolved = cat3.filter((q) => Number.isInteger(q.convIndex) && loco[q.convIndex]);
  assertShape(
    resolved.length === cat3.length,
    `${cat3.length - resolved.length}/${cat3.length} cat-3 questions have an out-of-range convIndex (dataset conv count=${loco.length}); check the --data file against the frozen t2-samples-v1.json`,
  );
  const badConv = cat3.find((q) => !Number.isInteger(q.convIndex) || !loco[q.convIndex]);
  if (badConv) fatal(`question ${badConv.id}: convIndex=${JSON.stringify(badConv.convIndex)} does not resolve in the dataset`);

  const convsMissingQa = loco
    .map((c, i) => ({ i, ok: !!(c && Array.isArray(c.qa) && c.qa.length > 0) }))
    .filter((x) => !x.ok)
    .map((x) => x.i);
  assertShape(convsMissingQa.length === 0, `locomo conversations with no qa array: [${convsMissingQa.join(", ")}]`);

  console.log("=== T2-S cat-3 failure classification v2 (FULL-session corpus, SYNTH proxy) ===");
  console.log(`data: ${DATA}`);
  console.log(`locomo: ${LOCOMO}`);
  console.log(`dataset: convs=${loco.length} questions=${frozen.questions.length} cat3=${cat3.length}`);

  const rows = [];
  const buckets = { A: [], B: [], C: [], OK: [] };
  let reach8 = 0, reach30 = 0, reach60 = 0;
  for (const q of cat3) {
    const conv = loco[q.convIndex]; // shape asserted above — safe
    const facts = factsFromConv(conv);
    const srcQa = (conv.qa || [])[q.qIndex] || {};
    if (!srcQa || typeof srcQa !== "object") fatal(`question ${q.id}: qIndex=${JSON.stringify(q.qIndex)} does not resolve in conv ${q.convIndex} (qa len=${conv.qa.length})`);
    const evIds = srcQa.evidence || [];
    const idToText = new Map(facts.filter((f) => f.dia_id).map((f) => [f.dia_id, f.object]));
    const evTexts = evIds.map((id) => idToText.get(id)).filter(Boolean);
    const factMissing = evTexts.length === 0;

    const ranked60 = ranker.rankFacts(facts, q.question, { limit: 60 });
    const rankedObjects = ranked60.map((f) => String(f.object || ""));
    let bestRank = Infinity;
    for (const et of evTexts) {
      const idx = rankedObjects.findIndex((ro) => ro === et || ro.includes(String(et).slice(0, 60)));
      if (idx >= 0 && idx + 1 < bestRank) bestRank = idx + 1;
    }
    if (bestRank <= 8) reach8 += 1;
    if (bestRank <= 30) reach30 += 1;
    if (bestRank <= 60) reach60 += 1;

    const synth8 = typeof ranker.synthesizeAnswer === "function"
      ? String(ranker.synthesizeAnswer(facts, q.question, { limit: 8 }) || "")
      : "";
    const synth30 = typeof ranker.synthesizeAnswer === "function"
      ? String(ranker.synthesizeAnswer(facts, q.question, { limit: 30 }) || "")
      : "";
    const r = recall(synth8, q.answer);
    const r30 = recall(synth30, q.answer);

    let bucket;
    if (factMissing) bucket = "A";
    else if (bestRank === Infinity) bucket = "B";
    else if (bestRank <= 8 && r >= 0.5) bucket = "OK";
    else bucket = "C";
    buckets[bucket].push(q.id);

    rows.push({
      id: q.id, bucket, evRank: bestRank === Infinity ? "-" : String(bestRank),
      nEv: String(evTexts.length), recall: r.toFixed(2), recall30: r30.toFixed(2),
      nFacts: facts.length,
      question: String(q.question).slice(0, 90),
      gt: String(q.answer == null ? "" : q.answer).slice(0, 40),
      synth: synth8.slice(0, 60).replace(/\s+/g, " "),
    });
  }

  for (const row of rows) {
    console.log(
      `${row.id}\t${row.bucket}\tevRank=${row.evRank}\tnEv=${row.nEv}\tr=${row.recall}\tr30=${row.recall30}\tn=${row.nFacts}\t${row.question}\t| GT: ${row.gt}\t| ANS: ${row.synth}`,
    );
  }
  console.log(
    `TOTALS: A(fact missing)=${buckets.A.length}  B(wrong fact retrieved)=${buckets.B.length}  C(right fact,synth wrong)=${buckets.C.length}  OK(correct)=${buckets.OK.length}`,
  );
  console.log("evRank reach: <=8:", reach8, " <=30:", reach30, " <=60:", reach60, " of", cat3.length);
  console.log("A_ids:", buckets.A.join(",") || "-");
  console.log("B_ids:", buckets.B.join(",") || "-");
  console.log("C_ids:", buckets.C.join(",") || "-");
  console.log("OK_ids:", buckets.OK.join(",") || "-");
}

main();
