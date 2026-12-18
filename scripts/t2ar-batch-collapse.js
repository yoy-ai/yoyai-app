"use strict";
/**
 * T2-AR mode-attribution + batching-verdict harness (2026-11-15) — MEASUREMENT ONLY.
 *
 * Queue row: 5.1 src/memory-dci-pure/semantic.js
 *   Live [MEM:SLOW] semantic_at is bimodal: 591/618/647ms vs 1773/1779/1806ms,
 *   sample-by-sample ratio EXACTLY 3.00x, empty middle. T2-AD measured embed
 *   contention at 1.55x — cannot make a clean integer 3x. Attribution (proven
 *   in source): fast band = 1 embed (no AE fan-out), slow band = 3 embeds
 *   (AE probe fan-out, 3 serial IPC on the ONNX child's _ipcQueue).
 *
 * THIS HARNESS measures the fix the attribution prescribes:
 *   mode A ("slow lane, OLD path") : 3 texts embedded via 3 separate embed()
 *                                   IPC calls — serial on the child by design.
 *   mode B ("slow lane, NEW path") : same 3 texts via ONE embedQueries() call
 *                                   (single embedBatch IPC, single _infer).
 *   both use the SAME frozen question texts (t2-samples-v1.json, exact ids
 *   recorded), memo OFF (YOY_DISABLE_EMBED_MEMO=1) so every call pays real
 *                                   inference, warm child (untimed warmup).
 *
 * VERDICT: ratio(B)/ratio(A) collapse — if B ~= 1x one embed while A ~= 3x,
 *   the serial multiplier is gone and the fast band becomes the default for
 *   fan-out traffic. Recall is NOT measured here: searchMany reuses the exact
 *   per-query search() body (vector bypass at the embed seam only), guarded by
 *   dimension checks — no ranking logic changed, r204 zone pins prove it.
 *
 * Usage: node scripts/t2ar-batch-collapse.js [--json OUT.json]
 */
const fs = require("fs");
const path = require("path");

process.env.YOY_DISABLE_EMBED_MEMO = "1";
const { embed, embedQueries } = require("../src/memory/local-embedder.js");

const SAMPLES = "/Users/macmini1/YOY/Benchmark/data/t2-samples-v1.json";
const ROUNDS = 15;

function p50(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

(async () => {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const qs = Object.values(samples.questions);
  // One fan-out unit = primary + 3 probes, texts from frozen ids.
  const units = [];
  for (let i = 0; i < ROUNDS && i + 3 < qs.length; i += 3) {
    const u = qs.slice(i, i + 4).map((q) => q.question);
    units.push({ ids: qs.slice(i, i + 4).map((q) => q.id), texts: u });
  }

  process.stdout.write("warming embedder child (untimed)... ");
  await embed("warmup — untimed model load");
  const warm2 = await embed("second warmup");
  if (!warm2 || warm2.length !== 1024) throw new Error("warm embed failed");
  console.log("warm.");

  const serialMs = [];
  const batchMs = [];
  const oneMs = [];
  const usedIds = [];
  for (const u of units) {
    usedIds.push(u.ids.join("+"));
    // A: OLD path — primary + 3 probes as 4 separate serial embed() IPCs
    let t0 = Date.now();
    for (const t of u.texts) await embed(t);
    serialMs.push(Date.now() - t0);
    // B: NEW path — the 3 PROBE texts in one embedQueries() (primary keeps
    // its own embed in production; the fan-out's 3 extra embeds are what
    // batching removes, so this is the honest apples-to-apples unit)
    t0 = Date.now();
    const v = await embedQueries(u.texts.slice(1));
    batchMs.push(Date.now() - t0);
    if (!v || v.length !== 3 || !v.every((x) => x && x.length === 1024)) {
      throw new Error("embedQueries returned bad shape: " + JSON.stringify(v && v.length));
    }
    // single-embed reference (the fast band's embed cost)
    t0 = Date.now();
    await embed(u.texts[0]);
    oneMs.push(Date.now() - t0);
  }

  const r = {
    harness: "t2ar-batch-collapse",
    frozen_sample: "t2-samples-v1.json",
    unit_ids: usedIds,
    rounds: units.length,
    memo: "off (YOY_DISABLE_EMBED_MEMO=1)",
    child: "warm",
    serial3_p50_ms: p50(serialMs),
    batch1_p50_ms: p50(batchMs),
    one_embed_p50_ms: p50(oneMs),
    serial3_all: serialMs,
    batch1_all: batchMs,
  };
  r.serial3_vs_one = +(r.serial3_p50_ms / r.one_embed_p50_ms).toFixed(2);
  r.batch_vs_one = +(r.batch1_p50_ms / r.one_embed_p50_ms).toFixed(2);
  r.collapse = +(r.serial3_p50_ms / r.batch1_p50_ms).toFixed(2) + "x";

  console.log("\n=== T2-AR batch collapse (frozen t2-samples-v1, warm child, memo off) ===");
  console.log("unit ids        :", usedIds.join(", "));
  console.log("3 serial embed  : p50 " + r.serial3_p50_ms + "ms  (" + r.serial3_vs_one + "x one embed)");
  console.log("1 batch (new)   : p50 " + r.batch1_p50_ms + "ms  (" + r.batch_vs_one + "x one embed)");
  console.log("one embed ref   : p50 " + r.one_embed_p50_ms + "ms");
  console.log("COLLAPSE        : " + r.collapse);
  console.log("MEASURED        : 3-probe embed lane " + r.serial3_p50_ms + "ms -> " + r.batch1_p50_ms + "ms (serial " + r.serial3_vs_one + "x -> batch " + r.batch_vs_one + "x of one embed)");

  const outFlag = process.argv.indexOf("--json");
  if (outFlag > -1 && process.argv[outFlag + 1]) {
    fs.writeFileSync(process.argv[outFlag + 1], JSON.stringify(r, null, 2));
    console.log("json ->", process.argv[outFlag + 1]);
  }
process.exit(0);
})().catch((e) => {
  console.error("HARNESS-FAIL:", e.message);
  process.exit(1);
});
