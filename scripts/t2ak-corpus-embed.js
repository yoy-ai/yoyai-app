#!/usr/bin/env node
"use strict";
/**
 * T2-AK corpus embedder (2026-11-15, DavidParker beat 15:26) — ONE-TIME cache
 * builder for the semantic-lane per-session-cap measurement.
 *
 * Embeds every qualifying LoCoMo turn (text >= 5 chars, same rule as
 * semantic-core-methods.js rebuild()) plus every frozen cat-3/cat-4 question
 * with the REAL local BGE-M3 embedder, and caches the Float32 vectors as
 * base64 in /tmp/ak-embed-cache-v1.json so the before/after arms of
 * scripts/t2ak-measure.js share BIT-IDENTICAL vectors (deterministic A/B).
 *
 * MEASUREMENT ONLY — no product code touched. Corpus: 10 conversations,
 * 5879 turns. Gold evidence is preserved per turn as dia_id (exact frozen
 * ids; D<n>:<t> maps 1:1 onto session_n turn t, verified on all 10 convs).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = "/Users/andyliteco.com.au/YOY/source";
const BENCH = path.join(os.homedir(), "YOY/Benchmark/data");
const CACHE = process.argv[2] || "/tmp/ak-embed-cache-v1.json";
const MODELS = path.join(os.homedir(), "YOY/Benchmark/models");

function f32b64(arr) {
  return Buffer.from(new Float32Array(arr).buffer).toString("base64");
}

(async () => {
  const raw = JSON.parse(fs.readFileSync(path.join(BENCH, "locomo10.json"), "utf8"));
  const samples = JSON.parse(fs.readFileSync(path.join(BENCH, "t2-samples-v1.json"), "utf8"));
  const convs = Array.isArray(raw) ? raw : Object.values(raw);

  // Corpus rows: one per qualifying turn — same >=5-char rule as rebuild().
  const rows = [];
  for (let ci = 0; ci < convs.length; ci++) {
    const cv = convs[ci].conversation || convs[ci];
    for (const key of Object.keys(cv)) {
      if (!/^session_\d+$/.test(key)) continue;
      const turns = cv[key];
      if (!Array.isArray(turns)) continue;
      const n = Number(key.split("_")[1]);
      const date = String(cv[key + "_date_time"] || "").slice(0, 10) || "1970-01-01";
      for (let i = 0; i < turns.length; i++) {
        const t = turns[i];
        const text = t && t.text ? String(t.text).trim() : "";
        if (!text || text.length < 5) continue;
        rows.push({
          sessionId: "c" + ci + "_s" + n,
          turnIndex: i + 1, // dia D<n>:<t> turn numbers are 1-based
          dia_id: String(t.dia_id || ""),
          date,
          text,
        });
      }
    }
  }

  const qs = samples.questions.filter((q) => q.category === 3 || q.category === 4);
  console.log("TURNS", rows.length, "QUESTIONS", qs.length);

  const le = require(path.join(REPO, "src/memory/local-embedder.js"));
  await le.initialize(MODELS);
  const waitReady = async () => {
    for (let i = 0; i < 60; i++) {
      try {
        const v = await le.embed("warmup probe " + i);
        if (v && v.length) return v;
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("embedder never became ready");
  };
  await waitReady();

  const t0 = Date.now();
  const vecs = await le.embedBatch(
    rows.map((r) => r.text),
    (done, total) => {
      if (done % 500 === 0) console.log("PROGRESS", done + "/" + total, Math.round((Date.now() - t0) / 1000) + "s");
    },
  );
  console.log("CORPUS_EMBEDDED", vecs.length, Math.round((Date.now() - t0) / 1000) + "s");

  const qvecs = await le.embedBatch(qs.map((q) => q.question));
  console.log("QUESTIONS_EMBEDDED", qvecs.length);

  const out = {
    cache: "ak-embed-cache-v1",
    model: "bge-m3-local-1024d",
    frozen_sample: "t2-samples-v1.json (v1, seed 20261115, frozen_at 2026-11-15)",
    built_at: new Date().toISOString(),
    rows: rows.map((r, i) => ({ ...r, vec: f32b64(vecs[i]) })),
    questions: qs.map((q, i) => ({ id: q.id, category: q.category, question: q.question, evidence: q.evidence, conv: q.conv, vec: f32b64(qvecs[i]) })),
  };
  fs.writeFileSync(CACHE, JSON.stringify(out));
  console.log("CACHE_WRITTEN", CACHE, Math.round(fs.statSync(CACHE).size / 1e6) + "MB");
  try { await le.shutdown(); } catch (_) {}
  process.exit(0);
})().catch((e) => {
  console.log("EMBED_FAIL", e && e.stack);
  process.exit(1);
});
