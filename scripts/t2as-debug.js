#!/usr/bin/env node
/** Debug one cat-3 question: is the gold even in the pool, and where does it rank? */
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
    (byConv.get(m[1]) || byConv.set(m[1], []).get(m[1])).push(r);
  }
  console.log("conv keys:", [...byConv.keys()].sort((a, b) => a - b).join(","));
  console.log("pool sizes:", [...byConv.entries()].map(([k, v]) => `${k}:${v.length}`).join(" "));

  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = path.dirname(MODEL_DIR);
  const emb = await pipeline("feature-extraction", MODEL_DIR, { dtype: "q8" });

  const cat3 = samples.questions.filter((q) => String(q.category) === "3").slice(0, 3);
  for (const q of cat3) {
    const convIdx = q.conv ?? q.convIndex;
    const conv = convs[convIdx];
    const gold = conv.qa?.[q.qi ?? q.qIndex]?.evidence || [];
    const pool = byConv.get(String(convIdx)) || [];
    const goldInPool = gold.filter((g) => pool.some((r) => r.dia_id === g));
    const out = await emb(q.question, { pooling: "mean", normalize: true });
    const qv = Float32Array.from(out.data);
    out.dispose?.();
    const scored = pool.map((r) => ({ dia: r.dia_id, s: dot(qv, decode(r.vec)) })).sort((a, b) => b.s - a.s);
    const ranks = gold.map((g) => {
      const i = scored.findIndex((x) => x.dia === g);
      return i < 0 ? "ABSENT" : i + 1;
    });
    console.log(`\n${q.id} conv=${convIdx} ${q.question.slice(0, 60)}`);
    console.log(`  pool=${pool.length} gold=${gold.length} inPool=${goldInPool.length} ranks=${JSON.stringify(ranks)}`);
    console.log(`  top5: ${scored.slice(0, 5).map((x) => `${x.dia}@${x.s.toFixed(3)}`).join(" ")}`);
  }
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
