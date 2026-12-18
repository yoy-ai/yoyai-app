#!/usr/bin/env node
/**
 * t2as-cat1-semantic-recall.js — does SEMANTIC retrieval cross the vocabulary gap?
 *
 * The lexical story is settled: four deterministic arms cap at 40-60% ANY / 10-15% ALL
 * because 64.2% of cat-1 gold turns share ZERO content tokens with the question (cat-3:
 * 46.8%). The semantic lane was never measured on cat-1, which is the one category where
 * it is the only possible path.
 *
 * This embeds each question with the SAME pipeline the app uses (bge-m3, mean pooling,
 * normalize) and scores it against the frozen turn cache David built for T2-AK
 * (/tmp/ak-embed-cache-v1.json, 5879 turns, bge-m3-local-1024d), then reports
 * evidence-surfaced at maxResults=15 with the production per-session cap of 3.
 *
 * Uses the frozen sample + frozen vectors only — no new embedding of the corpus, so the
 * number is comparable with the lexical arms and with T2-AK (0.102 -> 0.204 on cat-3).
 */
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");

const CACHE = "/tmp/ak-embed-cache-v1.json";
const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");
const MODEL_DIR = path.join(os.homedir(), "YOY/DavidParker/models/Xenova/bge-m3");
const MAX_RESULTS = 15;
const PER_SESSION_CAP = 3;

// cache vectors are base64 float32
function decodeVec(b64) {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

async function main() {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = path.dirname(MODEL_DIR);
  env.backends.onnx.wasm.numThreads = 1;

  console.log("loading bge-m3 …");
  const embedder = await pipeline("feature-extraction", MODEL_DIR, { dtype: "q8" });
  const embed = async (text) => {
    const t = text.length > 512 ? text.substring(0, 512) : text;
    const out = await embedder(t, { pooling: "mean", normalize: true });
    const v = Float32Array.from(out.data);
    out.dispose?.();
    return v;
  };

  const cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const rows = cache.rows.map((r) => ({
    sessionId: r.sessionId,
    dia_id: r.dia_id,
    vec: decodeVec(r.vec),
  }));
  console.log(`cache rows: ${rows.length}`);

  const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
  const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
  const convs = Array.isArray(raw) ? raw : Object.values(raw);

  // group rows by conversation: sessionId looks like "c0_s12"
  const byConv = new Map();
  for (const r of rows) {
    const m = /^c(\d+)_s\d+$/.exec(r.sessionId);
    if (!m) continue;
    const ci = m[1];
    if (!byConv.has(ci)) byConv.set(ci, []);
    byConv.get(ci).push(r);
  }

  for (const cat of ["1", "3"]) {
    const qs = (samples.questions || []).filter((q) => String(q.category) === cat);
    let anyHits = 0, allHits = 0, recallSum = 0, n = 0;
    for (const q of qs) {
      const conv = convs[q.conv ?? q.convIndex];
      if (!conv) continue;
      const gold = new Set((conv.qa?.[q.qi ?? q.qIndex]?.evidence) || []);
      if (!gold.size) continue;
      const pool = byConv.get(String(q.conv ?? q.convIndex)) || [];
      if (!pool.length) continue;

      const qv = await embed(q.question);
      const scored = pool
        .map((r) => ({ r, s: dot(qv, r.vec) }))
        .sort((a, b) => b.s - a.s);

      // PRODUCTION FIDELITY: search() fetches only max(maxResults*2, maxResults*CAP)
      // candidates from LanceDB and applies the per-session cap to THAT window. Scoring
      // the whole pool first (as I did initially) lets one session eat 3 of 15 slots and
      // pushes distinct sessions out — a different algorithm, not the one we shipped.
      const fetchLimit = Math.max(MAX_RESULTS * 2, MAX_RESULTS * PER_SESSION_CAP);
      const window = scored.slice(0, fetchLimit);

      // production dedupe: keep at most PER_SESSION_CAP per session, then take top N
      const perSession = new Map();
      for (const { r, s } of window) {
        const list = perSession.get(r.sessionId) || [];
        if (list.length < PER_SESSION_CAP) {
          list.push({ r, s });
          perSession.set(r.sessionId, list);
        }
      }
      const top = [...perSession.values()].flat().sort((a, b) => b.s - a.s).slice(0, MAX_RESULTS);
      const got = new Set(top.map((x) => x.r.dia_id).filter(Boolean));

      const hitCount = [...gold].filter((g) => got.has(g)).length;
      n++;
      recallSum += hitCount / gold.size;
      if (hitCount > 0) anyHits++;
      if (hitCount === gold.size) allHits++;
    }
    if (!n) continue;
    console.log(
      `cat-${cat}: n=${n}  ANY ${anyHits}/${n} (${((100 * anyHits) / n).toFixed(0)}%)  ` +
        `ALL ${allHits}/${n} (${((100 * allHits) / n).toFixed(0)}%)  mean recall ${(recallSum / n).toFixed(3)}`,
    );
  }
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
