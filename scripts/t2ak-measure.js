#!/usr/bin/env node
"use strict";
/**
 * T2-AK measurement harness (2026-11-15, DavidParker beat 15:26) — per-session
 * cap on the semantic lane's bySession dedupe.
 *
 * Runs the REAL SemanticCoreMethods.search() (attached via attachSemanticCore
 * onto a fake instance whose _table/_embed are fed BIT-IDENTICAL cached BGE-M3
 * vectors from /tmp/ak-embed-cache-v1.json) so before/after arms differ ONLY
 * in the dedupe code under test. Deterministic: no network, no child process,
 * cosine distance == LanceDB's metric (1 - cos sim), same ordering rule.
 *
 * WHAT IT MEASURES (per queue row T2-AK, frozen ids only):
 *   1. cat-3 evidence-surfaced: all-gold-turns-present and mean gold recall
 *      on the returned set (cap targets the ~44% structural ceiling of
 *      keep-1-per-session for multi-evidence questions)
 *   2. results count <= maxResults (cost bound holds)
 *   3. cat-4 single-hop no-regression (baseline 75% per t2ah probe header)
 *
 * Usage: node scripts/t2ak-measure.js --core <semantic-core-methods.js> \
 *          --arm before|after [--maxresults 15] [--maxresults 50]
 * MEASUREMENT ONLY — edits no product code.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const CORE = path.resolve(arg("core", "src/memory-dci-pure/semantic-core-methods.js"));
const ARM = arg("arm", "?");
const CACHE = arg("cache", "/tmp/ak-embed-cache-v1.json");
const MR_LIST = process.argv.includes("--maxresults")
  ? [Number(arg("maxresults", 15))]
  : [15, 50];

const cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
const b64f32 = (b) => new Float32Array(Buffer.from(b, "base64").buffer, 0, Buffer.from(b, "base64").length / 4);

// ---- fake LanceDB table: cosine distance, ascending, limit->toArray ----
const dot = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * y[i]; return s; };
const norm = (x) => Math.sqrt(dot(x, x));
function makeTable(rows) {
  return {
    search(qvec) {
      const q = b64f32(qvec);
      const scored = rows.map((r) => ({ ...r, _distance: 1 - dot(q, r.vec) / (norm(q) * norm(r.vec)) }));
      scored.sort((a, b) => a._distance - b._distance);
      return {
        limit(n) {
          const top = scored.slice(0, n);
          return { toArray: async () => top };
        },
      };
    },
  };
}

// ---- fake instance carrying the REAL core methods ----
function makeInstance(corePath, table, qvecB64) {
  const { attachSemanticCore } = require(corePath);
  const inst = Object.create(null);
  attachSemanticCore(inst);
  inst._table = table;
  inst._embed = async () => qvecB64;
  inst._writeReady = () => true;
  inst._circuitOpen = false;
  inst._relativeTime = (d) => String(d || "");
  inst._log = { warn: (m) => console.error("  [warn]", m), debug: () => {}, info: () => {} };
  return inst;
}

// preview carries "dia|text" so the returned set can be matched to gold ids exactly
const rows = cache.rows.map((r) => ({
  vector: "cached",
  vec: b64f32(r.vec),
  sessionId: r.sessionId,
  turnIndex: r.turnIndex,
  date: r.date,
  dia_id: r.dia_id,
  preview: r.dia_id + "|" + r.text.slice(0, 40),
}));

(async () => {
  const cat3 = cache.questions.filter((q) => q.category === 3);
  const cat4 = cache.questions.filter((q) => q.category === 4);
  const multi = cat3.filter((q) => q.evidence.length >= 2);
  console.log("ARM", ARM, "CORE", CORE, "rows", rows.length, "cat3", cat3.length, "cat3-multi", multi.length, "cat4", cat4.length);

  for (const MR of MR_LIST) {
    let c3All = 0, c3AllMulti = 0, c4All = 0, c3RecallSum = 0, c4RecallSum = 0, lenSum = 0, capViolations = 0;
    const perSessionMaxSeen = new Map();
    const detail = [];
    for (const q of cat3.concat(cat4)) {
      const table = makeTable(rows);
      const inst = makeInstance(CORE, table, q.vec);
      const out = await inst.search(q.question, { maxResults: MR });
      lenSum += out.length;
      if (out.length > MR) capViolations++;
      const gotIds = new Set(out.map((o) => String(o.preview || "").split("|")[0]));
      const gold = (q.evidence || []).map(String);
      const hit = gold.filter((g) => gotIds.has(g));
      const recall = gold.length ? hit.length / gold.length : 1;
      const all = gold.length === 0 || hit.length === gold.length;
      const perSess = {};
      for (const o of out) {
        const sid = String(o.session_id);
        perSess[sid] = (perSess[sid] || 0) + 1;
      }
      const maxPer = Math.max(0, ...Object.values(perSess));
      for (const [sid, n] of Object.entries(perSess)) perSessionMaxSeen.set(sid, Math.max(perSessionMaxSeen.get(sid) || 0, n));
      if (q.category === 3) {
        c3RecallSum += recall;
        if (all && gold.length) c3All++;
        if (q.evidence.length >= 2 && all) c3AllMulti++;
        if (detail.length < 8 && q.evidence.length >= 2) detail.push({ id: q.id, gold: gold.join(","), hit: hit.length + "/" + gold.length, maxPerSess: maxPer, len: out.length });
      } else {
        c4RecallSum += recall;
        if (all && gold.length) c4All++;
      }
    }
    const maxPerSessionOverall = Math.max(0, ...perSessionMaxSeen.values());
    console.log("MAXRESULTS", MR);
    console.log("  cat3_allgold", c3All + "/" + cat3.filter((q) => q.evidence.length).length, "(" + ((100 * c3All) / Math.max(1, cat3.filter((q) => q.evidence.length).length)).toFixed(1) + "%)");
    console.log("  cat3_multi_allgold", c3AllMulti + "/" + multi.length, "(" + ((100 * c3AllMulti) / Math.max(1, multi.length)).toFixed(1) + "%)");
    console.log("  cat3_mean_gold_recall", (c3RecallSum / cat3.length).toFixed(3));
    console.log("  cat4_allgold", c4All + "/" + cat4.filter((q) => q.evidence.length).length, "(" + ((100 * c4All) / Math.max(1, cat4.filter((q) => q.evidence.length).length)).toFixed(1) + "%)");
    console.log("  cat4_mean_gold_recall", (c4RecallSum / cat4.length).toFixed(3));
    console.log("  mean_result_len", (lenSum / (cat3.length + cat4.length)).toFixed(1), "cap_violations", capViolations, "max_per_session_overall", maxPerSessionOverall);
    if (MR === MR_LIST[0]) console.log("  sample_multi", JSON.stringify(detail.slice(0, 5)));
  }
  console.log("ARM_DONE", ARM);
})().catch((e) => {
  console.log("MEASURE_FAIL", e && e.stack);
  process.exit(1);
});
