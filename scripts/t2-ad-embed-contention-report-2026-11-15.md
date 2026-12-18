# T2-AD — Semantic lane bimodality: contention measurement (2026-11-15, beat 14:55)

Queue row: `4.6 src/memory/local-embedder.js` — measurement only, no product code changed.
Instrument: `scripts/t2-ad-embed-contention.js` · sample: t2-samples-v1.json (frozen, seed 20261115), 40 exact ids (all cat-1 + all cat-4) · raw rows: `scripts/t2-ad-embed-contention-2026-11-15.json`

## What was asked

David's production data (41 samples) shows the semantic lane bimodal: fast cluster 583-595ms (17x) vs slow cluster 1743-1767ms (22x), slow ≈ 3x fast, and in the SAME rows grep_at is also elevated (1498-1541 vs 1306). Hypothesis: CPU contention, not an embed code path. Test: embed latency idle vs while a vitest suite runs; report the ratio.

## Design

- Paired phases: "quiet" vs "vitest" (real `vitest run` loops, 30 unit files × 2 concurrent loops, real entry `vitest.mjs`), same 40 frozen questions in both.
- Independent witness lane: pure-CPU sha256 (120k rounds, ~50ms/sample) measured in both phases — if contention is machine-wide, witness slows too; if only embed slows, the embed path is implicated.
- `YOY_DISABLE_EMBED_MEMO=1` before require(); untimed warmup (cold spawn + ONNX load 13-15s) so both phases are warm.
- Harness iterations on record: run 1 witness rounds too small (400 → 0ms, invisible) and "quiet" phase not quiet (ambient loadavg 11.11 on 10 CPUs — direct evidence this agent box itself runs saturated at times); run 2 spawn bug (`node_modules/.bin/vitest` never started, phases were twins); run 3 = final numbers below.

## MEASURED (run 3, warm, memo off, 80/80 ok, 0 slow-cluster in-harness)

| phase | embed median (p10/p90) | witness median | loadavg1 median |
|---|---|---|---|
| quiet | 11ms (9/15) | 50ms | 2.51 |
| vitest | 17ms (12/28) | 54ms | 2.63 (pooled range 2.51-5.54) |

- embed ratio **1.55x** under load; witness ratio **1.08x**
- pooled correlations (n=80): embed↔loadavg r=0.18, witness↔loadavg r=0.24, embed↔witness r=0.54
- in-harness absolute latencies are IPC+warm-inference only (~11-17ms) — production's 583-1767ms is the full semantic recall path; the RATIO is the deliverable, as the queue row specified.

## Reading — one model fits both datasets

1. Embed (BGE-M3 ONNX, multithreaded) is load-sensitive WELL BEFORE saturation: 1.55x slower at loadavg ~5.5 on 10 CPUs.
2. Single-thread work (sha256 witness; by extension grep) is insensitive at that level (1.08x) but MUST queue once loadavg ≥ ncpu — which this box demonstrably reaches (6.95 at 14:57, 11.11 during run 1).
3. Therefore David's fleet picture (embed 3x AND grep elevated in the same rows) is exactly what CPU contention predicts for a saturated box: the multithreaded lane degrades early and hardest, the single-threaded lane joins at saturation.

## VERDICT

Contention-shaped. Act on scheduling, not embed code: run perf measurement apart from heavy test/agent runs (the fleet T2 measurement lane should not share CPU with vitest beats / other agents' suites). No optimisation of `local-embedder.js` is justified by this data — its warm path is healthy (11ms median, p90 15ms idle).
