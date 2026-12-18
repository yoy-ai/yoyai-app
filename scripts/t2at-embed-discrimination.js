#!/usr/bin/env node
/**
 * Are turn-level BGE-M3 similarities discriminative at all?
 *
 * Motivating observation: for c0q2 the gold turns ranked 117 and 142 out of 419, while the
 * top five scored 0.846 / 0.831 / 0.827 / 0.824 / 0.818. If the whole pool sits inside a
 * narrow band, ranking is noise and no amount of ranking work can fix it.
 *
 * Reports, per question, the spread of cosine scores over the candidate pool: min, max,
 * stdev, and the gap between rank-1 and rank-45 (the production fetch window). A usable
 * embedding should put real matches clearly above the background.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");

const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");
const MODEL_DIR = path.join(os.homedir(), "YOY/DavidParker/models/Xenova/bge-m3");
const decode = (b64) => {
  const b = Buffer.from(b64, "base64");
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

(async () => {
  const cache = JSON.parse(fs.readFileSync("/tmp/ak-embed-cache-v1.json", "utf8"));
  const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
  const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
  const convs = Array.isArray(raw) ? raw : Object.values(raw);

  const byConv = new Map();
  for (const r of cache.rows) {
    const m = /^c(\d+)_s\d+$/.exec(r.sessionId);
    if (!m) continue;
    if (!byConv.has(m[1])) byConv.set(m[1], []);
    byConv.get(m[1]).push(r);
  }

  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = path.dirname(MODEL_DIR);
  const emb = await pipeline("feature-extraction", MODEL_DIR, { dtype: "q8" });

  const rows = [];
  for (const q of samples.questions.filter((x) => String(x.category) === "1")) {
    const ci = q.conv ?? q.convIndex;
    const pool = byConv.get(String(ci)) || [];
    if (!pool.length) continue;
    const out = await emb(q.question, { pooling: "mean", normalize: true });
    const qv = Float32Array.from(out.data);
    out.dispose?.();
    const s = pool.map((r) => dot(qv, decode(r.vec))).sort((a, b) => b - a);
    const mean = s.reduce((a, b) => a + b, 0) / s.length;
    const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
    rows.push({
      id: q.id,
      n: s.length,
      max: s[0],
      min: s[s.length - 1],
      sd,
      gap1_45: s[0] - s[Math.min(44, s.length - 1)],
      z_top: (s[0] - mean) / sd,
    });
  }

  const avg = (k) => rows.reduce((a, r) => a + r[k], 0) / rows.length;
  console.log(`cat-1 questions: ${rows.length}`);
  console.log(`  mean pool size      : ${avg("n").toFixed(0)} turns`);
  console.log(`  mean top similarity : ${avg("max").toFixed(4)}`);
  console.log(`  mean lowest         : ${avg("min").toFixed(4)}`);
  console.log(`  mean stdev          : ${avg("sd").toFixed(4)}`);
  console.log(`  mean gap rank1-rank45: ${avg("gap1_45").toFixed(4)}`);
  console.log(`  mean z-score of top : ${avg("z_top").toFixed(2)} sd`);
  console.log("\ninterpretation:");
  console.log("  gap rank1..rank45 < 0.02 means the 45 candidates the production search");
  console.log("  actually fetches are nearly tied -> the ranker picks among noise.");
  for (const r of rows.slice(0, 5)) {
    console.log(`  ${r.id}: top=${r.max.toFixed(3)} gap(1..45)=${r.gap1_45.toFixed(4)} sd=${r.sd.toFixed(4)}`);
  }
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
