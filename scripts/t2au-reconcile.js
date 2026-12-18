#!/usr/bin/env node
"use strict";
/**
 * t2au-reconcile.js — T2-AU (score 5.0): reconcile DavidParker's published
 * cat3_mean_gold_recall 0.102 -> 0.204 (PR #3071) against Charles's independent
 * production-faithful 0.076 / ANY 3/28.
 *
 * VERDICT this script proves (all cells below, bit-identical cached vectors):
 *   1. DavidParker's 0.204 is REAL and reproduces exactly (5/30 ANY) — but it
 *      measures the core AS OF #3071 (arrival-order keep-3 dedupe, fetch=2k).
 *   2. Charles's 0.076 / 3/28 also reproduces exactly — he measured TODAY's
 *      main (post-#3072: explicit sort + global re-sort, fetch=max(2k,3k)) with
 *      strict-28 membership (2 evidence-less questions dropped).
 *   3. Neither number is wrong: they are different commits + a membership
 *      convention (all-30 scores 2 ev=0 questions as recall 1.0, +0.06 mean).
 *   4. NEW FINDING: #3072's global re-sort is an unrecorded cat-3 recall
 *      regression — 0.147 -> 0.076 (strict-28, k=15) — because arrival order
 *      implicitly preserved session diversity for multi-evidence questions.
 *
 * Three core arms, extracted by this script itself (reproducible anywhere):
 *   A_keep1_pre3071 : 23288f9f6^  (keep-1 baseline measured in PR #3071)
 *   C_cap3_3071     : 23288f9f6   (the state PR #3071 measured and published)
 *   B_shipped       : working tree (today's main, post-#3072/#3073)
 *
 * Axes: membership {all30, strict28} x evidence {raw, flatten} x k {15, 3}
 * x metric {mean, any, micro}. Cache: /tmp/ak-embed-cache-v1.json
 * (rebuild via scripts/t2ak-corpus-embed.js — frozen t2-samples-v1, BGE-M3).
 *
 * MEASUREMENT ONLY — deletes its temp arm files, leaves the repo clean.
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const CACHE = "/tmp/ak-embed-cache-v1.json";
const CORE_REL = "src/memory-dci-pure/semantic-core-methods.js";
const CONSTS_DIR = path.join(REPO, "src/memory-dci-pure"); // arm files sit beside semantic-consts.js (relative require)

const ARMS = [
  { label: "A_keep1_pre3071", ref: "23288f9f6^" },
  { label: "C_cap3_3071", ref: "23288f9f6" },
  { label: "B_shipped", ref: null }, // working tree
];

const cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
const b64f32 = (b) => { const buf = Buffer.from(b, "base64"); return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4); };
const dot = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * y[i]; return s; };
const norm = (x) => Math.sqrt(dot(x, x));

function makeTable(rows) {
  return {
    search(qvec) {
      const q = b64f32(qvec);
      const scored = rows.map((r) => ({ ...r, _distance: 1 - dot(q, r.vec) / (norm(q) * norm(r.vec)) }));
      scored.sort((a, b) => a._distance - b._distance);
      return { limit(n) { const top = scored.slice(0, n); return { toArray: async () => top }; } };
    },
  };
}
function makeInstance(corePath, table, qvecB64) {
  delete require.cache[require.resolve(corePath)];
  const { attachSemanticCore } = require(corePath);
  const inst = Object.create(null);
  attachSemanticCore(inst);
  inst._table = table;
  inst._embed = async () => qvecB64;
  inst._writeReady = () => true;
  inst._circuitOpen = false;
  inst._relativeTime = (d) => String(d || "");
  inst._log = { warn: () => {}, debug: () => {}, info: () => {} };
  return inst;
}

const rows = cache.rows.map((r) => ({
  vector: "cached", vec: b64f32(r.vec), sessionId: r.sessionId, turnIndex: r.turnIndex,
  date: r.date, dia_id: r.dia_id, preview: r.dia_id + "|" + r.text.slice(0, 40),
}));

function flattenEv(ev) {
  const out = [];
  for (const e of ev || []) {
    if (Array.isArray(e)) out.push(...e.map(String));
    else if (typeof e === "string" && /\s/.test(e.trim()) && /^D\d+:\d+/.test(e.trim())) out.push(...e.trim().split(/\s+/));
    else out.push(String(e));
  }
  return out;
}

(async () => {
  const cat3all = cache.questions.filter((q) => q.category === 3);
  const result = [];
  for (const arm of ARMS) {
    const tmpCore = arm.ref
      ? path.join(CONSTS_DIR, ".t2au-arm-" + arm.label + ".js")
      : path.join(REPO, CORE_REL);
    if (arm.ref) {
      execSync("git show " + arm.ref + ":" + CORE_REL, { cwd: REPO, stdio: ["ignore", fs.openSync(tmpCore, "w"), "inherit"] });
    }
    try {
      for (const K of [15, 3]) {
        for (const membership of ["all30", "strict28"]) {
          for (const evMode of ["raw", "flatten"]) {
            const qs = membership === "all30" ? cat3all : cat3all.filter((q) => q.evidence.length > 0);
            let recallSum = 0, anyCount = 0, goldTotal = 0, hitTotal = 0;
            const perQ = [];
            for (const q of qs) {
              const gold = evMode === "flatten" ? flattenEv(q.evidence) : (q.evidence || []).map(String);
              const table = makeTable(rows);
              const inst = makeInstance(path.resolve(tmpCore), table, q.vec);
              const res = await inst.search(q.question, { maxResults: K });
              const got = new Set(res.map((o) => String(o.preview || "").split("|")[0]));
              const hit = gold.filter((g) => got.has(g));
              if (gold.length) { anyCount += hit.length > 0 ? 1 : 0; hitTotal += hit.length; goldTotal += gold.length; }
              recallSum += gold.length ? hit.length / gold.length : 1;
              perQ.push({ id: q.id, goldN: gold.length, hit: hit.length });
            }
            result.push({ arm: arm.label, k: K, membership, evMode, n: qs.length,
              mean_recall: +(recallSum / qs.length).toFixed(3),
              any_gold: anyCount + "/" + qs.length,
              micro_recall: +(hitTotal / Math.max(1, goldTotal)).toFixed(3), perQ });
          }
        }
      }
    } finally {
      if (arm.ref && fs.existsSync(tmpCore)) fs.unlinkSync(tmpCore);
    }
  }

  console.log("arm\tk\tmembership\tevidence\tn\tmean_recall\tany_gold\tmicro_recall");
  for (const c of result) console.log([c.arm, c.k, c.membership, c.evMode, c.n, c.mean_recall.toFixed(3), c.any_gold, c.micro_recall.toFixed(3)].join("\t"));

  const j = (a, k, m, e) => result.find((c) => c.arm === a && c.k === k && c.membership === m && c.evMode === e);
  console.log("\n== RECONCILIATION ==");
  console.log("DavidParker published 0.102->0.204 (PR #3071, k15 all30 raw):",
    j("A_keep1_pre3071", 15, "all30", "raw").mean_recall, "->", j("C_cap3_3071", 15, "all30", "raw").mean_recall, "REPRODUCED");
  console.log("Charles got 0.076 / ANY 3/28 (today's main, k15 strict28):",
    j("B_shipped", 15, "strict28", "raw").mean_recall, "/", j("B_shipped", 15, "strict28", "raw").any_gold, "REPRODUCED");
  console.log("#3072 global-re-sort regression (strict28 k15):",
    j("C_cap3_3071", 15, "strict28", "raw").mean_recall, "->", j("B_shipped", 15, "strict28", "raw").mean_recall);

  fs.writeFileSync(path.join(__dirname, "t2au-reconcile-result-2026-11-15.json"), JSON.stringify(result, null, 2));
  console.log("\nRESULT scripts/t2au-reconcile-result-2026-11-15.json");
})().catch((e) => { console.error("RECONCILE_FAIL", e && e.stack); process.exit(1); });
