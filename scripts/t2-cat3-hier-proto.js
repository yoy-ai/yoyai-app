"use strict";
/**
 * T2-S hierarchical-retrieval prototype (2026-11-15, Fay) — MEASUREMENT ONLY.
 * Tests the granularity hypothesis for the B bucket: does two-stage retrieval
 * (rankRecords over whole-session documents, then rankFacts/synthesizeAnswer
 * inside the top-3 sessions) bridge the gap the flat per-turn ranker cannot?
 * v2 measures stage-2 synth window @8 vs @30 (conversion = flat-fail -> hier30-pass).
 *
 * [queue 5.4 fix 2026-11-15] ids resolved from FROZEN t2-samples-v1.json via the
 * single owner scripts/lib/t2-samples.js — hardcoded B_IDS deleted; recall ground
 * truth reads the frozen contract field `answer` (was `groundTruth`, which does
 * not exist in the frozen file).
 */
const fs = require("fs");
const path = require("path");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

// FROZEN SAMPLE LOADER — single owner scripts/lib/t2-samples.js (queue 5.4:
// hardcoded B_IDS banned; the frozen file is the contract).
const { loadFrozenSamples, assertShape } = require("./lib/t2-samples.js");
const frozen = loadFrozenSamples(process.argv);
const loco = JSON.parse(fs.readFileSync(path.join(path.dirname(frozen.dataPath), "locomo10.json"), "utf8"));
assertShape(Array.isArray(loco) && loco.length > 0, "locomo corpus must be a non-empty array next to the frozen samples file");
const cat3 = frozen.questions.filter((q) => String(q.category) === "3");
assertShape(cat3.length > 0, "no questions with category === '3' in frozen samples — wrong file?");

const STOP = new Set(
  "what which who whom whose when where why how does do did is are was were the a an of in on at to for with and or but if about his her their its it he she they them i you we me my your as that this these those has have had not no yes from by there then than so very just also".split(/\s+/),
);
function contentTokens(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((t) => (t.length > 2 || /^\d+$/.test(t)) && !STOP.has(t));
}
function recall(answer, groundTruth) {
  const gt = contentTokens(groundTruth);
  if (!gt.length) return 0;
  const ans = new Set(contentTokens(answer));
  let hit = 0;
  for (const t of gt) if (ans.has(t)) hit += 1;
  return hit / gt.length;
}
function sessionsOf(conv) {
  const conversation = conv.conversation || {};
  const keys = Object.keys(conversation).filter((k) => /^session_\d+$/.test(k))
    .sort((a, b) => Number(a.split("_")[1]) - Number(b.split("_")[1]));
  return keys.map((sk) => {
    const turns = (conversation[sk] || []).filter((t) => t && t.text);
    return {
      key: sk,
      text: turns.map((t) => String(t.text).trim()).join(" ").toLowerCase(),
      facts: turns.map((t) => ({ subject: t.speaker || "", predicate: "said", object: String(t.text).trim(), category: "conversation", dia_id: t.dia_id || null })),
    };
  });
}

let flatOK = 0, hier8OK = 0, hier30OK = 0, bConv = 0, bTotal = 0;
const rows = [];
for (const q of cat3) {
  assertShape(
    Number.isInteger(q.convIndex) && q.convIndex >= 0 && q.convIndex < loco.length,
    `question ${q.id}: convIndex=${JSON.stringify(q.convIndex)} out of range (loco convs=${loco.length})`,
  );
  const conv = loco[q.convIndex];
  const facts = factsFromConv(conv);
  const flatSynth = String(ranker.synthesizeAnswer(facts, q.question, { limit: 8 }) || "");
  const flatR = recall(flatSynth, q.answer);
  if (flatR >= 0.5) flatOK += 1;

  const sessions = sessionsOf(conv);
  const topSessions = ranker.rankRecords(sessions, q.question, { limit: 3, getText: (s) => s.text, getDate: () => null });
  const subset = topSessions.flatMap((r) => r.record.facts);
  const h8 = recall(String(ranker.synthesizeAnswer(subset, q.question, { limit: 8 }) || ""), q.answer);
  const h30 = recall(String(ranker.synthesizeAnswer(subset, q.question, { limit: 30 }) || ""), q.answer);
  if (h8 >= 0.5) hier8OK += 1;
  if (h30 >= 0.5) hier30OK += 1;
  // B bucket (queue 5.4): the FROZEN cat-3 flat-fail set — flat recall < 0.5.
  // (was: a hardcoded 17-id member test, 65% absent from the frozen file; the
  // frozen file is the contract, no script-side list.)
  if (flatR < 0.5) {
    bTotal += 1;
    const converted = h30 >= 0.5;
    if (converted) bConv += 1;
    rows.push(`${q.id}\tflat=${flatR.toFixed(2)}\thier8=${h8.toFixed(2)}\thier30=${h30.toFixed(2)}${converted ? "\t<-- CONVERTED" : ""}`);
  }
}
console.log(rows.join("\n"));
console.log(`\nHEADLINE all cat3: flat@8 OK=${flatOK}/30  hier@8 OK=${hier8OK}/30  hier@30 OK=${hier30OK}/30`);
console.log(`FROZEN B bucket (cat-3 flat-fail set): flat-fail -> hier30-pass conversions = ${bConv}/${bTotal}`);
