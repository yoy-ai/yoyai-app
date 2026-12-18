"use strict";
/**
 * T2-L re-measurement harness (2026-11-15, Fay beat 10:48) — MEASUREMENT ONLY.
 *
 * Queue: "RE-MEASURE EVERY PRIOR CLAIM WITH THE FIXED HARNESS". The T2-H
 * finding (#3027) proved the probe family hardcoded sessions 1..10 while
 * LoCoMo conversations carry 19-32 sessions, faking "fact missing" 13/20.
 * That invalidates the baselines behind T2-B (cat3) and T2-F (cat1).
 *
 * This script runs the SAME frozen ids (t2-samples-v1.json, seed 20261115:
 * cat1=20, cat2=20, cat3=30, cat4=20, cat5=60) under BOTH corpus loaders
 * and the three answer modes the prior claims were made with:
 *   loaders:  broken = hardcoded session_1..session_10 window (the defect)
 *             fixed  = every session_* key present (PR3028 factsFromConv)
 *   answers:  top1    = copy top-1 ranked fact verbatim (T2-B baseline family)
 *             concat8 = assemble from top-8 ranked facts   (T2-F probe family)
 *             synth8  = production synthesizeAnswer(limit:8)
 *   grading:  digit-safe content-token recall >= 0.5 (identical to #3027
 *             classifier), so the fixed-loader cat-4 cells can be cross-checked
 *             against #3027. Known divergence: synth8 calls the REAL module,
 *             whose merge budget #3026 raised 8 -> 10, so its cell may exceed
 *             the #3027 replica-by-construction number; --detail prints the
 *             per-question diff for reconciliation.
 *
 * cat5 (abstention, GT empty) is structural: the probe family never exercises
 * the refusal contract (ranker always returns facts), so it is reported as a
 * note, not a pass/fail row. No product code is changed in this row.
 *
 * Usage: node scripts/t2-remeasure-fixed-harness.js [--md] [--detail]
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

/** digit-safe grading — byte-identical to scripts/t2-cat4-classify.js (#3027) */
function contentTokens(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => (t.length > 2 || /^\d+$/.test(t)) && !STOP.has(t));
}

function paraDate(raw) {
  const m = String(raw || "").match(/(\d{1,2}\s+[A-Za-z]+,?\s+\d{4})/);
  if (!m) return null;
  const t = Date.parse(m[1].replace(/,/g, ""));
  return Number.isNaN(t) ? null : t;
}

/** DEFECT REPRODUCTION: hardcoded session_1..session_10 (verbatim from the
 * pre-#3028 probe family). Kept byte-faithful so "before" cells are real. */
function factsFromConvBroken(conv) {
  const facts = [];
  const conversation = conv.conversation || {};
  for (let s = 1; s <= 10; s++) {
    const turns = conversation[`session_${s}`];
    if (!Array.isArray(turns)) continue;
    const date = paraDate(conversation[`session_${s}_date_time`]);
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

/** FIX: enumerate EVERY session_* key present (PR3028 semantics). */
function factsFromConvFixed(conv) {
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

const ANSWERS = {
  top1(facts, q) {
    const ranked = ranker.rankFacts(facts, q, { limit: 8 });
    return ranked.length > 0 ? String(ranked[0].object || "") : "";
  },
  concat8(facts, q) {
    const ranked = ranker.rankFacts(facts, q, { limit: 8 });
    return ranked.map((f) => String(f.object || "")).join(" ");
  },
  synth8(facts, q) {
    return ranker.synthesizeAnswer(facts, q, { limit: 8 });
  },
};

function recall(answer, groundTruth) {
  const gt = contentTokens(groundTruth);
  if (!gt.length) return 0;
  const ans = new Set(contentTokens(answer));
  let hit = 0;
  for (const t of gt) if (ans.has(t)) hit += 1;
  return hit / gt.length;
}

function main() {
  const wantMd = process.argv.includes("--md");
  const wantDetail = process.argv.includes("--detail");
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const meta = samples.meta || samples;
  const flat = Array.isArray(samples.questions)
    ? samples.questions
    : Object.values(samples.samples || {}).flat();

  const byConv = new Map();
  for (const q of flat) {
    const mapped = {
      id: q.id,
      convIndex: q.convIndex !== undefined ? q.convIndex : q.conv,
      category: q.category,
      question: q.question,
      groundTruth: q.groundTruth !== undefined ? q.groundTruth : q.answer,
    };
    if (!byConv.has(mapped.convIndex)) byConv.set(mapped.convIndex, []);
    byConv.get(mapped.convIndex).push(mapped);
  }

  const cells = {}; // `${loader}|${answer}|${cat}` -> {ok, n, recallSum}
  const perQ = {}; // id -> { `${loader}|${answer}` -> recall }
  const loaders = { broken: factsFromConvBroken, fixed: factsFromConvFixed };

  for (const [convIndex, questions] of byConv) {
    for (const [lname, lfn] of Object.entries(loaders)) {
      const facts = lfn(loco[convIndex]);
      for (const [aname, afn] of Object.entries(ANSWERS)) {
        for (const q of questions) {
          const answer = afn(facts, q.question);
          const r = recall(answer, q.groundTruth);
          const cat = q.category === 5 ? 5 : q.category;
          const key = lname + "|" + aname + "|" + cat;
          if (!cells[key]) cells[key] = { ok: 0, n: 0, recallSum: 0 };
          cells[key].n += 1;
          cells[key].recallSum += r;
          if (r >= 0.5) cells[key].ok += 1;
          if (!perQ[q.id]) perQ[q.id] = {};
          perQ[q.id][lname + "|" + aname] = r;
        }
      }
    }
  }

  const cell = (l, a, c) => cells[l + "|" + a + "|" + c] || { ok: 0, n: 0, recallSum: 0 };
  const fmt = (c) => (c.n ? `${c.ok}/${c.n}` : "—");

  console.log(
    "frozen sample " + meta.name + " seed=" + meta.seed + " total=" + flat.length,
  );
  console.log("");
  for (const c of [1, 2, 3, 4]) {
    console.log(
      `cat${c}: top1 ${fmt(cell("broken", "top1", c))}->${fmt(cell("fixed", "top1", c))}  concat8 ${fmt(cell("broken", "concat8", c))}->${fmt(cell("fixed", "concat8", c))}  synth8 ${fmt(cell("broken", "synth8", c))}->${fmt(cell("fixed", "synth8", c))}`,
    );
  }

  console.log("");
  console.log("CLAIM VERDICTS (same frozen ids, broken vs fixed corpus):");
  console.log(
    `T2-B baseline (cat3 top1): ${fmt(cell("broken", "top1", 3))} (${pct(cell("broken", "top1", 3))}%) -> ${fmt(cell("fixed", "top1", 3))} (${pct(cell("fixed", "top1", 3))}%)`,
  );
  console.log(
    `T2-B synth  (cat3 synth8): ${fmt(cell("broken", "synth8", 3))} (${pct(cell("broken", "synth8", 3))}%) -> ${fmt(cell("fixed", "synth8", 3))} (${pct(cell("fixed", "synth8", 3))}%)`,
  );
  console.log(
    `T2-F concat8 (cat1): ${fmt(cell("broken", "concat8", 1))} (${pct(cell("broken", "concat8", 1))}%) -> ${fmt(cell("fixed", "concat8", 1))} (${pct(cell("fixed", "concat8", 1))}%)`,
  );
  console.log(
    `T2-F cap-fix (cat1 synth8): ${fmt(cell("broken", "synth8", 1))} (${pct(cell("broken", "synth8", 1))}%) -> ${fmt(cell("fixed", "synth8", 1))} (${pct(cell("fixed", "synth8", 1))}%)`,
  );
  console.log(
    `T2-H baseline (cat4 synth8): ${fmt(cell("broken", "synth8", 4))} -> ${fmt(cell("fixed", "synth8", 4))} (cross-check vs #3027's 12/20; synth8 = real module, budget 10 per #3026)`,
  );
  console.log("");
  const c5 = cell("fixed", "top1", 5);
  console.log(
    `cat5 (60q, GT empty — abstention): ${c5.ok}/60 pass under EVERY loader x answer cell — the probe family cannot exercise the refusal contract at all (rankFacts always returns facts, never abstains). T2-A's own contract probe (evals/t2a-cat5-contract-probe.js) enumerates ALL session keys itself, so the 0/60->60/60 claim is corpus-independent: SURVIVES structurally, untested by this family.`,
  );

  if (wantDetail) {
    console.log("");
    console.log("PER-QUESTION (fixed loader): id  top1  concat8  synth8  | GT");
    for (const [convIndex, questions] of byConv) {
      for (const q of questions) {
        const p = perQ[q.id] || {};
        const show = (v) => (v === undefined ? "—" : v.toFixed(2));
        const interesting =
          q.category === 4 || q.category === 1 ||
          ["fixed|top1", "fixed|concat8", "fixed|synth8"].some(
            (k) => (p[k] || 0) < 0.5 && q.category === 3,
          );
        if (interesting) {
          console.log(
            `${q.id}  concat8 B:${show(p["broken|concat8"])}->F:${show(p["fixed|concat8"])}  synth8 B:${show(p["broken|synth8"])}->F:${show(p["fixed|synth8"])}  | cat${q.category} GT: ${String(q.groundTruth).slice(0, 60)}`,
          );
        }
      }
    }
  }
}

function pct(c) {
  return c.n ? ((c.ok / c.n) * 100).toFixed(1) : "0.0";
}

main();
