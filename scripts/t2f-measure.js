"use strict";
/**
 * T2-F measurement harness (2026-11-15, DavidParker beat 10:28).
 *
 * Replaces the inline one-liners AND fixes two instrument defects in
 * scripts/t2-cat1-hop-probe.js:
 *   1. factsFromConv() hardcoded `for (s = 1; s <= 10; s++)`. locomo
 *      conversations carry up to 28 sessions and gold evidence references
 *      dia ids up to D31, so ~2/3 of the corpus was invisible to retrieval.
 *      Every earlier cat-1 number from that probe is therefore invalid.
 *   2. No coverage metric: it graded the answer but never measured how many
 *      ALREADY-RANKED facts the composite kept, so "the cap drops siblings"
 *      (the queue hypothesis) was untestable.
 *
 * Frozen sample: ~/YOY/Benchmark/data/t2-samples-v1.json (v1, seed 20261115).
 * "Do not edit. Any before/after claim must run these exact ids."
 * cat1 = 20q (target), cat4 = 20q (guard — must not move).
 *
 * Grading is a declared PROXY: unique content-token recall of the answer vs
 * ground truth, correct := recall >= 0.5. No LLM judge. It is used only for
 * relative before/after on a frozen sample, never as an absolute benchmark claim.
 *
 * Usage: node scripts/t2f-measure.js [--variants current,noGroupCap] [--coverage]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { resolveTurnId } = require("../src/memory-dci-pure/fact-provenance.js");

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

function paraDate(raw) {
  const m = String(raw || "").match(/(\d{1,2}\s+[A-Za-z]+,?\s+\d{4})/);
  if (!m) return null;
  const t = Date.parse(m[1].replace(/,/g, ""));
  return Number.isNaN(t) ? null : t;
}

/** FIX 1: enumerate EVERY session_N key present, not a hardcoded 1..10 window. */
function factsFromConv(conv) {
  const facts = [];
  const cv = conv.conversation || {};
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = cv[key];
    if (!Array.isArray(turns)) continue;
    const date = paraDate(cv[key + "_date_time"]);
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

const GROUP_KEY = (f) => String(f.subject || "").trim() + "|" + String(f.predicate || "").trim();

/** Variant A — reproduce production synthesizeAnswer semantics exactly. */
function synthCurrent(facts, query, opts) {
  const limit = opts.limit || 8;
  const ranked = ranker.rankFacts(facts, query, { limit });
  if (ranked.length === 0) return { text: "", ranked };
  const groups = new Map();
  for (const f of ranked) {
    const k = GROUP_KEY(f);
    if (!groups.has(k)) groups.set(k, []);
    const vals = groups.get(k);
    const obj = String(f.object || "").trim();
    if (obj && !vals.includes(obj) && vals.length < 6) vals.push(obj);
  }
  const lines = [];
  for (const [k, vals] of groups) {
    if (lines.length >= 4) break;
    const sep = k.indexOf("|");
    const subject = k.slice(0, sep);
    const predicate = k.slice(sep + 1);
    const valStr = vals.join("; ");
    lines.push(predicate ? subject + " — " + predicate + ": " + valStr : subject + ": " + valStr);
  }
  return { text: lines.join("\n"), ranked };
}

/**
 * Variant B — candidate fix: drop the redundant per-group value cap.
 * rankFacts() already bounds the list to `limit`. A second, unrelated bound
 * (6 values per group) can ONLY lose facts ranking already chose; it cannot
 * add signal. Each group is already bounded by `limit` upstream.
 */
function synthNoGroupCap(facts, query, opts) {
  const limit = opts.limit || 8;
  const ranked = ranker.rankFacts(facts, query, { limit });
  if (ranked.length === 0) return { text: "", ranked };
  const groups = new Map();
  for (const f of ranked) {
    const k = GROUP_KEY(f);
    if (!groups.has(k)) groups.set(k, []);
    const vals = groups.get(k);
    const obj = String(f.object || "").trim();
    if (obj && !vals.includes(obj)) vals.push(obj);
  }
  const lines = [];
  for (const [k, vals] of groups) {
    if (lines.length >= 4) break;
    const sep = k.indexOf("|");
    const subject = k.slice(0, sep);
    const predicate = k.slice(sep + 1);
    const valStr = vals.join("; ");
    lines.push(predicate ? subject + " — " + predicate + ": " + valStr : subject + ": " + valStr);
  }
  return { text: lines.join("\n"), ranked };
}

function evalVariant(name, fn, samples, loco, cats, wantCoverage) {
  const out = {};
  for (const cat of cats) {
    let n = 0;
    let ok = 0;
    let evSum = 0;
    let rankedTotal = 0;
    let keptTotal = 0;
    const drops = [];
    for (const q of samples.samples[cat] || []) {
      const facts = factsFromConv(loco[q.conv]);
      const { text, ranked } = fn(facts, q.question, { limit: 8 });
      const gt = contentTokens(q.answer);
      const ans = new Set(contentTokens(text));
      let hit = 0;
      for (const t of gt) if (ans.has(t)) hit += 1;
      const recall = gt.length ? hit / gt.length : 0;
      n += 1;
      if (recall >= 0.5) ok += 1;
      const got = new Set(ranked.map((f) => f.dia_id));
      const gold = q.evidence || [];
      evSum += gold.length ? gold.filter((d) => got.has(d)).length / gold.length : 0;
      if (wantCoverage) {
        let kept = 0;
        for (const f of ranked) if (text.includes(String(f.object).trim().slice(0, 60))) kept += 1;
        rankedTotal += ranked.length;
        keptTotal += kept;
        if (kept < ranked.length) drops.push({ id: q.id, ranked: ranked.length, kept });
      }
    }
    out[cat] = {
      ok,
      n,
      pct: n ? (ok / n) * 100 : 0,
      ev: n ? evSum / n : 0,
      coverage: rankedTotal ? (keptTotal / rankedTotal) * 100 : null,
      drops,
    };
  }
  return { name, out };
}

function main() {
  const args = process.argv.slice(2);
  const wantCoverage = args.includes("--coverage");
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const cats = ["1", "4"];

  console.log("frozen sample v" + samples.version + " frozen_at=" + samples.frozen_at + " seed=" + samples.seed);
  console.log("cat1 ids: " + samples.samples["1"].map((q) => q.id).join(","));
  console.log("cat4 ids: " + samples.samples["4"].map((q) => q.id).join(","));
  console.log("");

  // "production" calls the REAL module function, so the after-number is not a
  // replica of it. synthCurrent re-implements the deleted cap for the before-row.
  const results = [
    evalVariant("before", synthCurrent, samples, loco, cats, wantCoverage),
    evalVariant("production", (f, q, o) => {
      const ranked = ranker.rankFacts(f, q, { limit: o.limit || 8 });
      return { text: ranker.synthesizeAnswer(f, q, o), ranked };
    }, samples, loco, cats, wantCoverage),
  ];

  for (const r of results) {
    const c1 = r.out["1"];
    const c4 = r.out["4"];
    console.log(
      r.name.padEnd(12) +
        " cat1 " +
        c1.ok +
        "/" +
        c1.n +
        " (" +
        c1.pct.toFixed(1) +
        "%)  cat4 " +
        c4.ok +
        "/" +
        c4.n +
        " (" +
        c4.pct.toFixed(1) +
        "%)  " +
        "evR@8 cat1=" +
        c1.ev.toFixed(3) +
        " cat4=" +
        c4.ev.toFixed(3) +
        (wantCoverage && c1.coverage !== null
          ? "  keptRankedFacts cat1=" + c1.coverage.toFixed(1) + "%"
          : ""),
    );
  }

  const cur = results[0].out["1"];
  const next = results[1].out["1"];
  console.log("");
  console.log("DELTA cat1: " + cur.pct.toFixed(1) + "% -> " + next.pct.toFixed(1) + "%");
  console.log("DELTA cat4 (guard): " + results[0].out["4"].pct.toFixed(1) + "% -> " + results[1].out["4"].pct.toFixed(1) + "%");
  if (wantCoverage) {
    console.log("questions where current drops ranked facts: " + cur.drops.length + "/" + cur.n);
    console.log("questions where noGroupCap drops ranked facts: " + next.drops.length + "/" + next.n);
  }
}

main();
