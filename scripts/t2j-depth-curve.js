"use strict";
/**
 * T2-J retrieval-depth curve probe (2026-11-15, GraceRoy) — deterministic
 * measurement harness for queue item "T2-J retrieval-depth curve (4.7)".
 *
 * Queue contract: run the frozen sample (t2-samples-v1.json) at candidate
 * depths 20/50/100/200 and report, per depth: accuracy per category,
 * median+p95 search latency, and how many memories actually reach the
 * answerer. MEASUREMENT ONLY — this probe does NOT edit src/ and does NOT
 * change any default; the curve must be on the table first.
 *
 * DATA CONTRACT (frozen, exact ids — do NOT regenerate):
 *   ~/YOY/Benchmark/data/t2-samples-v1.json  (seed 20261115, per t2-cat3-probe)
 *   ~/YOY/Benchmark/data/locomo10.json       (corpus, dia_id preserved)
 * Override location with YOY_BENCHMARK_DATA (same convention as the sibling
 * t2 probes). If either file is absent this probe REFUSES TO RUN and prints
 * BLOCK lines — a curve computed on a recreated sample would not be
 * comparable across hosts and must never be reported.
 *
 * Determinism: ranker is pure; recency frozen via opts.now = 2026-11-15T00:00:00Z
 * so re-runs on the same machine reproduce bit-identical accuracy.
 *
 * Latency: process.hrtime.bigint() wall time around rankFacts() only
 * (excludes file IO and grading — the "search" leg of the pipeline).
 *
 * Answerer reach: every candidate depth feeds the answerer as top-N facts
 * (baseline pathology: top-1 extractive answer from the depth-N list, graded
 * by unique-content-token recall >= 0.5, proxy declared — no LLM judge),
 * plus verified reach = questions whose gold evidence ids appear in the
 * depth-N list (retrieval recall measured against gold EXACTLY).
 *
 * Usage: node scripts/t2j-depth-curve.js [--depths=20,50,100,200] [--cats=1,3,4]
 *   (space form "--depths 999" also accepted; both forms were silently
 *   ignored before 2026-11-15 — queue T2-J footgun fix)
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY", "Benchmark", "data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");
const FIXED_NOW = Date.parse("2026-11-15T00:00:00Z"); // frozen clock — determinism

const STOP = new Set(
  "what which who whom whose when where why how does do did is are was were the a an of in on at to for with and or but if about his her their its it he she they them i you we me my your as that this these those has have had not no yes from by there then than so very just also".split(
    /\s+/,
  ),
);

function contentTokens(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
}



function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function loadQuestions(samples, catsWanted) {
  const cats = samples.samples || samples.questions || {};
  const out = [];
  for (const catKey of catsWanted) {
    for (const q of cats[catKey] || []) {
      out.push({
        id: q.id,
        category: String(catKey),
        conv: q.conv !== undefined ? q.conv : q.convIndex,
        question: q.question,
        groundTruth: q.answer !== undefined ? q.answer : q.groundTruth,
        evidence: q.evidence || [],
      });
    }
  }
  return out;
}

function runDepth(depth, questions, loco, idfCache) {
  const byConv = new Map();
  for (const q of questions) {
    if (!byConv.has(q.conv)) byConv.set(q.conv, []);
    byConv.get(q.conv).push(q);
  }

  const perCat = new Map(); // cat -> {n, correct, recallSum, verified, reachSum}
  const latencies = [];
  let reachAny = 0; // questions where >=1 ranked fact reached the answerer
  let reachNonzero = 0;

  for (const [convIndex, qs] of byConv) {
    const facts = factsFromConv(loco[convIndex]);
    if (!facts.length) continue;
    // IDF per corpus (not per depth) so the ONLY delta across depths is N.
    const idf = idfCache.get(convIndex) || ranker.buildIdf(facts, { now: FIXED_NOW });
    idfCache.set(convIndex, idf);

    for (const q of qs) {
      const t0 = process.hrtime.bigint();
      const ranked = ranker.rankFacts(facts, q.question, { limit: depth, idfModel: idf, now: FIXED_NOW });
      const t1 = process.hrtime.bigint();
      latencies.push(Number(t1 - t0) / 1e6); // ms

      const got = ranked.length;
      if (got > 0) reachNonzero += 1;
      // Answerer sees the depth-N list; baseline answer = top-ranked fact text.
      const answer = got ? String(ranked[0].object || "") : "";
      const retrieved = new Set(ranked.map((f) => f.dia_id).filter(Boolean));
      const gold = q.evidence || [];
      const goldFound = gold.filter((d) => retrieved.has(d)).length;

      const gt = contentTokens(q.groundTruth);
      const ans = new Set(contentTokens(answer));
      let hit = 0;
      for (const t of gt) if (ans.has(t)) hit += 1;
      const recall = gt.length ? hit / gt.length : 0;
      const correct = recall >= 0.5;
      if (correct) reachAny += 1;

      const c = perCat.get(q.category) || { n: 0, correct: 0, recallSum: 0, verified: 0 };
      c.n += 1;
      c.correct += correct ? 1 : 0;
      c.recallSum += recall;
      if (gold.length && goldFound === gold.length) c.verified += 1;
      perCat.set(q.category, c);
    }
  }

  const sorted = latencies.slice().sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  return { depth, perCat, median, p95, reachAny, reachNonzero, total: latencies.length };
}

function main() {
  const argv = process.argv.slice(2);
  function readArg(flag, fallback) {
    const eq = argv.find((a) => a.startsWith(flag + "="));
    if (eq) return eq.split("=")[1];
    const i = argv.indexOf(flag);
    if (i !== -1 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) return argv[i + 1];
    return fallback;
  }
  const depths = readArg("--depths", "20,50,100,200")
    .split(",")
    .map((x) => parseInt(x, 10))
    .filter((x) => Number.isFinite(x) && x > 0);
  const catsWanted = readArg("--cats", "1,3,4")
    .split(",")
    .map((x) => String(x).trim());

  if (!fs.existsSync(SAMPLES) || !fs.existsSync(LOCOMO)) {
    // Honest refusal: frozen sample is a cross-host asset; recreating it here
    // would produce numbers no other host can reproduce.
    console.error("BLOCK: frozen measurement data not present on this host.");
    console.error(`BLOCK: expected sample : ${SAMPLES} (found=${fs.existsSync(SAMPLES)})`);
    console.error(`BLOCK: expected corpus : ${LOCOMO} (found=${fs.existsSync(LOCOMO)})`);
    console.error("BLOCK: t2-samples-v1.json is a FROZEN asset (seed 20261115) — do not regenerate.");
    console.error("BLOCK: sync ~/YOY/Benchmark/data/ from the host that owns it, or set YOY_BENCHMARK_DATA.");
    process.exit(2);
  }

  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const questions = loadQuestions(samples, catsWanted);
  if (!questions.length) {
    console.error("BLOCK: frozen sample loaded but yielded 0 questions for cats " + catsWanted.join(","));
    process.exit(2);
  }

  const idfCache = new Map();
  const catKeys = [...new Set(questions.map((q) => q.category))].sort();
  const runs = depths.map((d) => runDepth(d, questions, loco, idfCache));

  console.log("T2-J retrieval-depth curve — frozen sample, deterministic (now=2026-11-15T00:00:00Z, proxy grading declared)");
  console.log(`sample ids: ${SAMPLES}  corpus: ${LOCOMO}  questions: ${questions.length} (cats ${catKeys.join(",")})`);
  console.log("");
  console.log("depth | " + catKeys.map((c) => `cat${c} acc%`).join(" | ") + " | median_ms | p95_ms | reach(ans>=0.5) | reach(rank>0)");
  for (const r of runs) {
    const acc = catKeys
      .map((c) => {
        const cell = r.perCat.get(c);
        return cell ? ((cell.correct / cell.n) * 100).toFixed(1) : "n/a";
      })
      .join(" | ");
    console.log(
      `${String(r.depth).padStart(5)} | ${acc} | ${r.median.toFixed(2).padStart(9)} | ${r.p95.toFixed(2).padStart(6)} | ` +
        `${r.reachAny}/${r.total} | ${r.reachNonzero}/${r.total}`,
    );
  }
  console.log("");
  console.log("verified reach per depth (questions with ALL gold evidence ids inside the depth-N list):");
  for (const r of runs) {
    const parts = catKeys.map((c) => {
      const cell = r.perCat.get(c);
      return cell ? `cat${c} ${cell.verified}/${cell.n}` : `cat${c} n/a`;
    });
    console.log(`  depth=${r.depth}: ${parts.join("  ")}`);
  }
  console.log("");
  console.log("METADATA: proxy=content-token-recall>=0.5, top-1 extractive answer over depth-N list");
  console.log("METADATA: latency=rankFacts() wall time only (hrtime), IDF per corpus, clock frozen");
  console.log("METADATA: MEASUREMENT ONLY — no src/ default changed by this probe");
}

main();
