#!/usr/bin/env node
/**
 * Sanity check for t2as: does MY embedding pipeline reproduce the cached vectors?
 *
 * David measured cat-3 mean gold recall 0.204 on /tmp/ak-embed-cache-v1.json. My script
 * produced 0.076 on the same cache, which means my query vectors are not in the same
 * space as the cached ones — so the measurement is invalid until this check passes.
 *
 * Test: re-embed a cached turn's own text and compare against its cached vector.
 * cosine should be ~1.0. Anything else means dtype/pooling/normalisation mismatch.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");

const CACHE = "/tmp/ak-embed-cache-v1.json";
const MODEL_DIR = path.join(os.homedir(), "YOY/DavidParker/models/Xenova/bge-m3");

function decodeVec(b64) {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}
function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
function norm(a) {
  return Math.sqrt(dot(a, a));
}

async function main() {
  const cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  const sampleRows = cache.rows.slice(0, 3);
  console.log("cached vector norm (sample):", norm(decodeVec(sampleRows[0].vec)).toFixed(4));
  console.log("cached vec dim:", decodeVec(sampleRows[0].vec).length);

  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = path.dirname(MODEL_DIR);

  for (const dtype of ["q8", "fp32"]) {
    let embedder;
    try {
      embedder = await pipeline("feature-extraction", MODEL_DIR, { dtype });
    } catch (e) {
      console.log(`dtype=${dtype}: pipeline failed — ${e.message.slice(0, 80)}`);
      continue;
    }
    const sims = [];
    for (const row of sampleRows) {
      const t = row.text.length > 512 ? row.text.substring(0, 512) : row.text;
      const out = await embedder(t, { pooling: "mean", normalize: true });
      const v = Float32Array.from(out.data);
      out.dispose?.();
      const cached = decodeVec(row.vec);
      sims.push(dot(v, cached) / (norm(v) * norm(cached)));
    }
    console.log(`dtype=${dtype}: cosine vs cache = ${sims.map((s) => s.toFixed(4)).join(", ")}`);
  }
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
