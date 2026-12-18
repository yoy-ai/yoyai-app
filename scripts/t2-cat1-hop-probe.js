"use strict";
/**
 * T2-F cat-1 multi-hop probe (2026-11-15, DavidParker) — deterministic harness
 * for queue item "cat-1 multi-hop (LoCoMo 42.4%, weakest non-abstention cat)".
 *
 * Frozen ids: ~/YOY/Benchmark/data/t2-samples-v1.json (cat1=20q, cat4=20q regression).
 * Corpus: locomo10.json — one fact per conversation turn, dia_id preserved so
 * retrieval recall is measured against the gold evidence ids EXACTLY (not a proxy).
 *
 * MODES
 *   --mode=top1     baseline pathology: copy the single top-ranked fact verbatim
 *   --mode=concat8  assemble the answer from the top-8 ranked facts
 *   --mode=hop2     concat8 + second-hop bridge expansion (the queue hypothesis)
 *
 * --diagnose prints WHY questions fail, testing the queue's hypothesis:
 *   "multi-hop questions need facts from TWO hops and the second hop is never
 *    searched, because the query only mentions the first entity."
 *   For every failing question we ask: does the missing gold evidence share a
 *   bridge entity (a named entity) with any fact we DID retrieve? If yes, the
 *   hypothesis predicts a second hop would find it. If no, the hypothesis fails
 *   and we report what the failing questions actually have in common.
 *
 * Grading (proxy, declared): unique-content-token recall of the assembled answer
 * vs groundTruth; correct := recall >= 0.5. No LLM judge — proxy only.
 *
 * Usage: node scripts/t2-cat1-hop-probe.js [--mode=top1|concat8|hop2] [--cats 1,4] [--diagnose]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY/Benchmark/data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");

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



/** Bridge entities: capitalised / proper-noun tokens in a fact that the query omits. */
function bridgeEntities(facts, queryLower, cap) {
  const seen = new Set();
  const out = [];
  for (const f of facts) {
    const words = String(f.object || "").match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
    for (const w of words) {
      const lw = w.toLowerCase();
      if (queryLower.includes(lw)) continue;
      if (STOP.has(lw)) continue;
      if (seen.has(lw)) continue;
      seen.add(lw);
      out.push(w);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

function assemble(ranked, mode) {
  if (mode === "top1") return ranked.length ? String(ranked[0].object || "") : "";
  return ranked.map((f) => String(f.object || "")).join(" ");
}

function run(opts) {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const cats = samples.samples || samples.questions || {};
  const wanted = (opts.cats || "1,4").split(",").map((x) => String(x).trim());
  const K = 8;

  const byConv = new Map();
  for (const catKey of wanted) {
    for (const q of cats[catKey] || []) {
      const convIndex = q.conv !== undefined ? q.conv : q.convIndex;
      if (!byConv.has(convIndex)) byConv.set(convIndex, []);
      byConv.get(convIndex).push({
        id: q.id,
        category: catKey,
        question: q.question,
        groundTruth: q.answer !== undefined ? q.answer : q.groundTruth,
        evidence: q.evidence || [],
      });
    }
  }

  const stats = new Map();
  const fails = [];

  for (const [convIndex, questions] of byConv) {
    const facts = factsFromConv(loco[convIndex]);
    const byDia = new Map(facts.map((f) => [f.dia_id, f]));

    for (const q of questions) {
      let ranked = ranker.rankFacts(facts, q.question, { limit: K });
      let hopAdded = 0;

      if (opts.mode === "hop2") {
        // Second hop: query again using only the bridge entities surfaced by pass 1.
        const bridges = bridgeEntities(ranked.slice(0, 3), q.question.toLowerCase(), 6);
        if (bridges.length) {
          const hopQuery = bridges.join(" ");
          const hopRanked = ranker.rankFacts(facts, hopQuery, { limit: K });
          const have = new Set(ranked.map((f) => f.dia_id));
          for (const h of hopRanked) {
            if (!h.dia_id || have.has(h.dia_id)) continue;
            have.add(h.dia_id);
            ranked.push(h);
            hopAdded += 1;
            if (hopAdded >= 4) break;
          }
        }
      }

      const answer = assemble(ranked, opts.mode === "top1" ? "top1" : "concat");
      const gt = contentTokens(q.groundTruth);
      const ans = new Set(contentTokens(answer));
      let hit = 0;
      for (const t of gt) if (ans.has(t)) hit += 1;
      const recall = gt.length ? hit / gt.length : 0;
      const correct = recall >= 0.5;

      const retrieved = new Set(ranked.map((f) => f.dia_id));
      const gold = q.evidence || [];
      const goldFound = gold.filter((d) => retrieved.has(d)).length;
      const evRecall = gold.length ? goldFound / gold.length : 0;

      const cat = stats.get(q.category) || { n: 0, correct: 0, recallSum: 0, evSum: 0, hopAdded: 0 };
      cat.n += 1;
      cat.correct += correct ? 1 : 0;
      cat.recallSum += recall;
      cat.evSum += evRecall;
      cat.hopAdded += hopAdded;
      stats.set(q.category, cat);

      if (!correct) {
        // Diagnostic: is the missing gold evidence reachable via a bridge entity?
        const missing = gold.filter((d) => !retrieved.has(d));
        const topText = ranked
          .slice(0, 3)
          .map((f) => String(f.object || ""))
          .join(" ")
          .toLowerCase();
        let bridged = 0;
        const missingText = missing
          .map((d) => (byDia.get(d) ? String(byDia.get(d).object || "") : ""))
          .join(" ");
        const missWords = new Set((missingText.match(/\b[A-Z][a-zA-Z]{2,}\b/g) || []).map((w) => w.toLowerCase()));
        for (const w of missWords) if (topText.includes(w)) bridged += 1;

        fails.push({
          id: q.id,
          cat: q.category,
          q: q.question,
          gt: q.groundTruth,
          recall: Number(recall.toFixed(2)),
          goldN: gold.length,
          goldFound,
          missingN: missing.length,
          bridgedEntities: bridged,
          gtItemCount: String(q.groundTruth).split(/[,;]/).filter((x) => x.trim()).length,
        });
      }
    }
  }

  const label = opts.mode || "concat8";
  for (const cat of [...stats.keys()].sort()) {
    const c = stats.get(cat);
    console.log(
      `cat${cat}: correct ${c.correct}/${c.n} (${((c.correct / c.n) * 100).toFixed(1)}%)  ` +
        `meanRecall ${(c.recallSum / c.n).toFixed(3)}  evidenceRecall@${K} ${(c.evSum / c.n).toFixed(3)}` +
        (c.hopAdded ? `  hop2Added ${c.hopAdded}` : ""),
    );
  }
  console.log(`mode=${label.toUpperCase()}`);

  if (opts.diagnose) {
    console.log(`\n--- FAILURES (${fails.length}) ---`);
    for (const f of fails) {
      console.log(
        `[${f.id} cat${f.cat}] recall=${f.recall} gold=${f.goldFound}/${f.goldN} missing=${f.missingN} ` +
          `bridgedEntities=${f.bridgedEntities} gtItems=${f.gtItemCount}`,
      );
      console.log(`    Q: ${f.q}`);
      console.log(`    A: ${JSON.stringify(f.gt)}`);
    }
    const n = fails.length || 1;
    const withBridge = fails.filter((f) => f.bridgedEntities > 0).length;
    const multiItem = fails.filter((f) => f.gtItemCount > 1).length;
    const goldMulti = fails.filter((f) => f.goldN > 1).length;
    const noGold = fails.filter((f) => f.goldN === 0).length;
    console.log(`\n--- HYPOTHESIS TEST ---`);
    console.log(`failures=${fails.length} of which share a bridge entity with retrieved facts: ${withBridge} (${((withBridge / n) * 100).toFixed(0)}%)`);
    console.log(`failures whose ground truth is a MULTI-ITEM list: ${multiItem} (${((multiItem / n) * 100).toFixed(0)}%)`);
    console.log(`failures whose gold evidence spans >1 turn: ${goldMulti} (${((goldMulti / n) * 100).toFixed(0)}%)`);
    console.log(`failures with no gold evidence ids at all: ${noGold}`);
  }
}

/**
 * --ksweep — is the loss a K CEILING (capacity) or a RANKING-QUALITY problem?
 * If evidenceRecall is flat from small K to large K, raising the result cap
 * (SEMANTIC_MAX_RESULTS) cannot help: the gold turn never ranks at any depth.
 * This is the check that retires the "just return more results" theory.
 */
function ksweep(catsWanted, KS) {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const cats = samples.samples || samples.questions || {};
  for (const catKey of catsWanted) {
    const qs = cats[catKey] || [];
    const cache = new Map();
    const sum = Object.fromEntries(KS.map((k) => [k, 0]));
    for (const q of qs) {
      const convIndex = q.conv !== undefined ? q.conv : q.convIndex;
      if (!cache.has(convIndex)) cache.set(convIndex, factsFromConv(loco[convIndex]));
      const ranked = ranker.rankFacts(cache.get(convIndex), q.question, { limit: Math.max(...KS) });
      for (const k of KS) {
        const set = new Set(ranked.slice(0, k).map((f) => f.dia_id));
        const gold = q.evidence || [];
        sum[k] += gold.length ? gold.filter((d) => set.has(d)).length / gold.length : 0;
      }
    }
    console.log(
      `cat${catKey} evidenceRecall by K: ` +
        KS.map((k) => `K=${k}:${(sum[k] / qs.length).toFixed(3)}`).join("  "),
    );
  }
  console.log("READ: flat curve across K => capacity cap cannot help; the gold turn never ranks.");
}

/**
 * --gap — WHAT THE FAILURES ACTUALLY HAVE IN COMMON.
 * cat-1 questions ask for a CATEGORY ("what items ... for her dogs") while the
 * evidence turns name INSTANCES ("got dog tags for Buddy"). If lexical overlap
 * is near zero, no amount of re-ranking, extra hops, or larger K can retrieve
 * them: the query key and the evidence key share no tokens.
 */
function gap(catsWanted) {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const cats = samples.samples || samples.questions || {};
  for (const catKey of catsWanted) {
    const qs = cats[catKey] || [];
    const cache = new Map();
    let qTerms = 0;
    let qTermsInGold = 0;
    let goldCovered = 0;
    let zero = 0;
    for (const q of qs) {
      const convIndex = q.conv !== undefined ? q.conv : q.convIndex;
      if (!cache.has(convIndex)) {
        const dm = new Map();
        for (const f of factsFromConv(loco[convIndex])) dm.set(f.dia_id, String(f.object || ""));
        cache.set(convIndex, dm);
      }
      const dm = cache.get(convIndex);
      const goldText = (q.evidence || []).map((d) => dm.get(d) || "").join(" ");
      const qt = new Set(contentTokens(q.question));
      const gt = new Set(contentTokens(goldText));
      let hit = 0;
      for (const t of qt) if (gt.has(t)) hit += 1;
      qTerms += qt.size;
      qTermsInGold += hit;
      goldCovered += gt.size ? hit / gt.size : 0;
      if (hit === 0) zero += 1;
    }
    console.log(
      `cat${catKey}: mean(query terms found in gold evidence)=${(qTermsInGold / qTerms).toFixed(3)}  ` +
        `questions with ZERO query/gold term overlap: ${zero}/${qs.length} (${((zero / qs.length) * 100).toFixed(0)}%)`,
    );
  }
}

const argv = process.argv.slice(2);
const opts = {
  mode: (argv.find((a) => a.startsWith("--mode=")) || "--mode=concat8").split("=")[1],
  cats: (argv.find((a) => a.startsWith("--cats=")) || "--cats=1,4").split("=")[1],
  diagnose: argv.includes("--diagnose"),
};

if (argv.includes("--all")) {
  const catsWanted = opts.cats.split(",").map((x) => String(x).trim());
  for (const m of ["top1", "concat8", "hop2"]) {
    run({ ...opts, mode: m });
    console.log("");
  }
  for (const m of ["concat8", "hop2"]) {
    run({ ...opts, mode: m, diagnose: true });
    console.log("");
  }
  ksweep(catsWanted, [1, 3, 5, 8, 15]);
  gap(catsWanted);
} else {
  run(opts);
  if (argv.includes("--ksweep")) ksweep(opts.cats.split(",").map((x) => String(x).trim()), [1, 3, 5, 8, 15]);
  if (argv.includes("--gap")) gap(opts.cats.split(",").map((x) => String(x).trim()));
}
