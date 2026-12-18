"use strict";
/**
 * T2-B cat-3 probe (2026-11-15, Fay) — deterministic measurement harness for
 * queue item "T2-B cat-3 open-ended inference (4/53 = 7.5%)".
 *
 * Frozen ids: /Users/macmini1/YOY/Benchmark/data/t2-samples-v1.json (seed 20261115).
 * Corpus: locomo10.json — one fact per conversation turn (subject=speaker,
 * object=turn text, date=session date). Same corpus for before AND after, so
 * the only delta is the ranker/synthesis layer under test.
 *
 * Extractive answer simulation: baseline = copy top-1 ranked fact verbatim
 * (the exact pathology the queue line describes). --synth = composite from
 * synthesizeAnswer() (multi-fact merge).
 *
 * Grading (proxy, declared): unique-content-token recall of the simulated
 * answer vs groundTruth; correct := recall >= 0.5. No LLM judge — proxy only.
 *
 * Usage: node scripts/t2-cat3-probe.js [--synth] [--cats 3,4]
 */
const fs = require("fs");
const path = require("path");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(require("os").homedir(), "YOY/Benchmark/data");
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
    .filter((t) => t.length > 2 && !STOP.has(t));
}


function main() {
  const synth = process.argv.includes("--synth");
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const byConv = new Map();
  // frozen schema: { samples: { "<cat>": [ {id,conv,qi,category,question,answer,evidence} ] } }
  const flat = Object.values(samples.samples || samples.questions || {}).flat();
  for (const q of flat) {
    const mapped = {
      convIndex: q.conv !== undefined ? q.conv : q.convIndex,
      category: q.category,
      question: q.question,
      groundTruth: q.answer !== undefined ? q.answer : q.groundTruth,
    };
    if (!byConv.has(mapped.convIndex)) byConv.set(mapped.convIndex, []);
    byConv.get(mapped.convIndex).push(mapped);
  }
  const corpora = new Map();
  for (const idx of byConv.keys()) corpora.set(idx, factsFromConv(loco[idx]));

  const perCat = new Map();
  for (const [convIndex, questions] of byConv) {
    const facts = corpora.get(convIndex);
    for (const q of questions) {
      let answer = "";
      if (synth && typeof ranker.synthesizeAnswer === "function") {
        answer = ranker.synthesizeAnswer(facts, q.question, { limit: 8 });
      } else {
        const ranked = ranker.rankFacts(facts, q.question, { limit: 8 });
        answer = ranked.length > 0 ? String(ranked[0].object || "") : "";
      }
      const gt = contentTokens(q.groundTruth);
      const ans = new Set(contentTokens(answer));
      let hit = 0;
      for (const t of gt) if (ans.has(t)) hit += 1;
      const recall = gt.length ? hit / gt.length : 0;
      const cat = perCat.get(q.category) || { n: 0, correct: 0, recallSum: 0 };
      cat.n += 1;
      cat.correct += recall >= 0.5 ? 1 : 0;
      cat.recallSum += recall;
      perCat.set(q.category, cat);
    }
  }
  const mode = synth ? "SYNTH" : "BASELINE";
  for (const cat of [...perCat.keys()].sort((a, b) => a - b)) {
    const c = perCat.get(cat);
    console.log(
      `cat${cat}: correct ${c.correct}/${c.n} (${((c.correct / c.n) * 100).toFixed(1)}%)  meanRecall ${(c.recallSum / c.n).toFixed(3)}`,
    );
  }
  console.log(`mode=${mode}`);
}

main();
