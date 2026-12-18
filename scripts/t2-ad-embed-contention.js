"use strict";
/**
 * T2-AD embed contention harness (2026-11-15, beat 14:55) — MEASUREMENT ONLY.
 *
 * Queue row: 4.6 src/memory/local-embedder.js
 *   "T2-AD explain the semantic lane's bimodality. Production (David, 41
 *   samples) clusters at 583-595ms (17x) and 1743-1767ms (22x) — the slow
 *   cluster is almost exactly 3x the fast one, AND in those same rows grep_at
 *   is also elevated. Two independent lanes slowing together points at CPU
 *   contention rather than an embedding code path. Test it: measure embed
 *   latency alone while the machine is otherwise idle vs while a vitest suite
 *   runs, and report the ratio."
 *
 * DESIGN — the ratio claim needs a PAIRED experiment plus an independent
 * witness lane, otherwise "the machine was busy for other reasons" explains
 * anything:
 *
 *   workload   : the 40 frozen questions (20 cat-1 + 20 cat-4) from
 *                t2-samples-v1.json — exact ids recorded in the output, the
 *                same instrument the fleet T2 rows already report against.
 *   phase A    : "quiet" — no vitest spawned by us; ambient loadavg sampled
 *                per embed so the claim "otherwise idle" is auditable.
 *   phase B    : "vitest" — a real `vitest run` suite (the competing workload
 *                named by the queue row) looping in the background until the
 *                phase finishes.
 *   witness    : a pure-CPU sha256 lane (hash a fixed buffer a fixed number
 *                of rounds) measured in BOTH phases. If contention is real,
 *                the witness slows by roughly the same factor as embed — two
 *                independent lanes slowing together, exactly David's signal.
 *                If embed slows but the witness does not, the embed code path
 *                itself is implicated and the queue row's hypothesis fails.
 *   memo OFF   : YOY_DISABLE_EMBED_MEMO=1 is set before require() so every
 *                call pays real inference; a memo hit would fake sub-ms noise.
 *   warmup     : first embed() (cold child spawn + ONNX model load can take
 *                minutes) is awaited untimed so both phases measure WARM
 *                IPC + inference, matching the fleet's 38-66ms wake / ~600ms
 *                embed shape.
 *   cluster    : per-phase histogram splits the samples around 1000ms so the
 *                production bimodality (fast ~590ms vs slow ~1750ms) can be
 *                compared against which phase produces the slow cluster.
 *
 * VERDICT (mechanical, printed at the end):
 *   contention     — both lanes slow >=1.3x in phase B and their ratios are
 *                    within 2x of each other -> schedule perf measurement and
 *                    test runs apart; do NOT optimise embed code for this.
 *   embed-specific — embed slows >=1.3x, witness does not -> the embed path
 *                    deserves a code look after all.
 *   inconclusive  — neither slows; ambient machine was already saturated
 *                    (reported, not hidden).
 *
 * Usage: node scripts/t2-ad-embed-contention.js [--json OUT.json]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const crypto = require("crypto");

process.env.YOY_DISABLE_EMBED_MEMO = "1";
const { embed } = require("../src/memory/local-embedder.js");
const { loadFrozenSamples } = require("./lib/t2-samples.js");

const ROOT = path.join(__dirname, "..");
const N_ROUNDS_SHA = 120000; // tuned so one witness sample is ~30-80ms warm (400 was <0.5ms -> invisible)
const SLOW_SPLIT_MS = 1000; // fast cluster < 1s < slow cluster (prod: ~590 vs ~1750)

function hrms(t0) {
  const t = process.hrtime.bigint();
  return Number(t - t0) / 1e6;
}

/** Pure-CPU witness lane: fixed work, no IPC, no model. */
function witnessLane() {
  const buf = crypto.createHash("sha256").update("t2-ad fixed workload v1").digest();
  const t0 = process.hrtime.bigint();
  let h = buf;
  for (let i = 0; i < N_ROUNDS_SHA; i++) {
    h = crypto.createHash("sha256").update(h).digest();
  }
  return { ms: hrms(t0), sink: h.length };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.round((p / 100) * (s.length - 1)))];
}
function fmt(n) {
  return Math.round(n) + "ms";
}

/** Build the paired workload: every cat-1 and cat-4 question, exact ids. */
function workload() {
  const s = loadFrozenSamples();
  const qs = s.questions.filter((q) => q.category === 1 || q.category === 4);
  if (qs.length !== 40) {
    console.error(`FATAL: expected 40 frozen questions (cat1+cat4), got ${qs.length}`);
    process.exit(2);
  }
  return qs.map((q) => ({ id: q.id, category: q.category, text: q.question }));
}

/** Loop vitest suites in the background until stop() is called.
 *  v1 spawned `node node_modules/.bin/vitest` which silently never started
 *  (stdio ignore swallowed it; loadavg never moved, phases were twins).
 *  v2 spawns the real JS entry node_modules/vitest/vitest.mjs, ~30 unit
 *  files per run, TWO concurrent loops — enough to keep 10 cores busy. */
function startVitestLoop() {
  let running = true;
  let procs = [];
  const all = fs
    .readdirSync(path.join(ROOT, "src/tests/unit"))
    .filter((f) => f.endsWith(".test.js"))
    .sort()
    .slice(0, 30)
    .map((f) => path.join("src/tests/unit", f));
  const half = [all.slice(0, 15), all.slice(15, 30)];
  function launch(files) {
    if (!running) return;
    const p = spawn(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--reporter=dot", "--no-color", ...files],
      { cwd: ROOT, stdio: "ignore", detached: false },
    );
    procs.push(p);
    p.on("exit", () => {
      if (running) setTimeout(() => launch(files), 50); // keep the CPU busy until phase ends
    });
  }
  for (const files of half) launch(files);
  return {
    stop() {
      running = false;
      for (const p of procs) {
        try {
          p.kill("SIGKILL");
        } catch {}
      }
      procs = [];
    },
  };
}

async function measurePhase(name, items, withLoad) {
  const rows = [];
  for (const it of items) {
    const la = os.loadavg();
    const w0 = witnessLane();
    const t0 = process.hrtime.bigint();
    const v = await embed(it.text);
    const embedMs = hrms(t0);
    const w1 = witnessLane();
    rows.push({
      id: it.id,
      category: it.category,
      ok: Array.isArray(v) && v.length === 1024,
      embed_ms: Math.round(embedMs * 10) / 10,
      witness_ms: Math.round(((w0.ms + w1.ms) / 2) * 10) / 10,
      loadavg1: Math.round(la[0] * 100) / 100,
      slow_cluster: embedMs >= SLOW_SPLIT_MS,
    });
    process.stdout.write(".");
  }
  process.stdout.write(`\n[${name}] ${rows.length} embeds done\n`);
  return rows;
}

/** Pearson r over pooled phases — the natural-experiment lane:
 *  this agent box is never truly idle, so within-run loadavg swings ARE the
 *  experiment. If embed_ms correlates with loadavg1 and witness_ms does too
 *  (both r >= 0.5), contention is confirmed by covariance alone, no paired
 *  phase needed. If embed correlates but witness doesn't, embed-specific. */
function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

function pooledAnalysis(rowsA, rowsB) {
  const all = [...rowsA, ...rowsB].filter((r) => r.ok);
  const la = all.map((r) => r.loadavg1);
  return {
    n: all.length,
    embed_vs_loadavg_r: Math.round(pearson(la, all.map((r) => r.embed_ms)) * 100) / 100,
    witness_vs_loadavg_r: Math.round(pearson(la, all.map((r) => r.witness_ms)) * 100) / 100,
    embed_vs_witness_r: Math.round(pearson(all.map((r) => r.embed_ms), all.map((r) => r.witness_ms)) * 100) / 100,
    loadavg_range: [Math.min(...la), Math.max(...la)],
  };
}

function summarise(name, rows) {
  const ok = rows.filter((r) => r.ok);
  const embeds = ok.map((r) => r.embed_ms);
  const wit = rows.map((r) => r.witness_ms);
  const las = rows.map((r) => r.loadavg1);
  return {
    phase: name,
    n: rows.length,
    ok: ok.length,
    embed_median: Math.round(median(embeds)),
    embed_p10: Math.round(pct(embeds, 10)),
    embed_p90: Math.round(pct(embeds, 90)),
    fast_cluster: embeds.filter((m) => m < SLOW_SPLIT_MS).length,
    slow_cluster: embeds.filter((m) => m >= SLOW_SPLIT_MS).length,
    witness_median: Math.round(median(wit)),
    loadavg1_median: median(las),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const jsonOut =
    (args.indexOf("--json") >= 0 && args[args.indexOf("--json") + 1]) ||
    path.join(__dirname, `t2-ad-embed-contention-${Date.now()}.json`);

  const items = workload();
  console.log(
    `T2-AD contention harness — ${items.length} frozen questions (ids ${items[0].id}..${items[1].id} etc), memo OFF, ${os.cpus().length} CPUs`,
  );

  // ---- warmup: untimed first embed (cold spawn + ONNX load can be minutes)
  console.log("warmup: waiting for first successful embed (cold spawn)...");
  const warmT0 = Date.now();
  let warmed = false;
  for (let i = 0; i < 90 && !warmed; i++) {
    const v = await embed("t2-ad warmup probe — deterministic throwaway text");
    if (Array.isArray(v) && v.length === 1024) warmed = true;
    else await new Promise((r) => setTimeout(r, 2000));
  }
  if (!warmed) {
    console.error("FATAL: embedder never came up within 180s");
    process.exit(2);
  }
  console.log(`warmup done in ${((Date.now() - warmT0) / 1000).toFixed(1)}s — both phases are WARM`);

  // ---- phase A: quiet
  console.log("phase A (quiet): measuring...");
  const rowsA = await measurePhase("quiet", items, false);
  const sumA = summarise("quiet", rowsA);

  // ---- phase B: vitest load
  console.log("phase B (vitest): spawning competing vitest suite...");
  const loop = startVitestLoop();
  await new Promise((r) => setTimeout(r, 3000)); // let workers spin up
  const rowsB = await measurePhase("vitest", items, true);
  loop.stop();
  const sumB = summarise("vitest", rowsB);

  // ---- verdict (paired phases + pooled natural experiment)
  const embedRatio = sumB.embed_median / Math.max(1, sumA.embed_median);
  const witRatio = sumB.witness_median / Math.max(1, sumA.witness_median);
  const pooled = pooledAnalysis(rowsA, rowsB);
  const pairedValid = sumA.loadavg1_median < os.cpus().length; // "quiet" must actually be quiet
  let verdict;
  if (pairedValid && embedRatio >= 1.3 && witRatio >= 1.3 && embedRatio / witRatio <= 2 && witRatio / embedRatio <= 2) {
    verdict = "CONTENTION (paired) — both lanes slow together (ratios within 2x); schedule perf measurement apart from test runs; do NOT optimise embed code for this";
  } else if (pooled.embed_vs_loadavg_r >= 0.5 && pooled.witness_vs_loadavg_r >= 0.5) {
    verdict = `CONTENTION (pooled) — embed AND witness both covary with loadavg (r=${pooled.embed_vs_loadavg_r}/${pooled.witness_vs_loadavg_r}); on a never-idle agent box ambient load drives the slow cluster; schedule perf measurement apart from heavy runs; do NOT optimise embed code for this`;
  } else if (pairedValid && embedRatio >= 1.3 && witRatio < 1.3 || pooled.embed_vs_loadavg_r >= 0.5 && pooled.witness_vs_loadavg_r < 0.5) {
    verdict = "EMBED-SPECIFIC — embed slows while the pure-CPU witness does not; the embed path deserves a code look";
  } else if (!pairedValid && pooled.embed_vs_loadavg_r < 0.5) {
    verdict = "INCONCLUSIVE — ambient saturated AND no covariance signal; rerun when quieter";
  } else {
    verdict = "NO-SIGNAL — neither lane responded to load on this machine";
  }

  const report = {
    row: "4.6 src/memory/local-embedder.js T2-AD",
    sample: "t2-samples-v1.json (frozen, seed 20261115)",
    ids: items.map((i) => i.id),
    ncpu: os.cpus().length,
    warmup_s: Math.round((Date.now() - warmT0) / 100) / 10,
    phases: [sumA, sumB],
    pooled,
    embed_ratio: Math.round(embedRatio * 100) / 100,
    witness_ratio: Math.round(witRatio * 100) / 100,
    verdict,
    rows: { quiet: rowsA, vitest: rowsB },
  };
  fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));

  console.log("\n===== T2-AD RESULT =====");
  console.log(JSON.stringify({ ...report, rows: undefined }, null, 2));
  console.log(`raw rows -> ${jsonOut}`);
  process.exit(0);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(2);
});
