/**
 * Tests: local-embedder-child.js — ONNX thread cap (2026-12-22)
 *
 * WHY: onnxruntime-node received NO intraOpNumThreads, so it defaulted to
 * hardware_concurrency and a single bge-m3 embed pegged ALL 10 cores — the
 * "computer went slow / 輕晒" symptom while the lesson backfill ran.
 * The cap must stay in place at BOTH layers (Node session_options + wasm env),
 * and must never exceed 4 threads by default.
 */
"use strict";

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "memory", "local-embedder-child.js"), "utf8");

test("thread cap constant exists and is bounded (min 1, max 4 by default)", () => {
  assert.ok(/const ONNX_THREADS = \(\(\) =>/.test(SRC), "ONNX_THREADS constant missing");
  assert.ok(
    /Math\.max\(1,\s*Math\.min\(4,\s*Math\.floor\(cores \/ 2\)\)\)/.test(SRC),
    "default cap must be min(4, cores/2)",
  );
  assert.ok(/YOY_EMBED_THREADS/.test(SRC), "env override YOY_EMBED_THREADS missing");
});

test("Node path: session_options forward intraOpNumThreads to InferenceSession", () => {
  assert.ok(
    /session_options:\s*\{\s*intraOpNumThreads:\s*ONNX_THREADS/.test(SRC),
    "pipeline session_options.intraOpNumThreads must use ONNX_THREADS",
  );
  assert.ok(/interOpNumThreads:\s*1/.test(SRC), "interOpNumThreads should be pinned to 1");
});

test("wasm path: env.backends.onnx.wasm.numThreads uses the same cap", () => {
  assert.ok(/env\.backends\.onnx\.wasm\.numThreads = ONNX_THREADS/.test(SRC), "wasm numThreads must use ONNX_THREADS");
});

test("BATCH_SIZE is still 8 and TEXT_LIMIT still 2000 (no perf regression)", () => {
  assert.ok(/const BATCH_SIZE = 8;/.test(SRC), "BATCH_SIZE changed — SIGTRAP risk");
  assert.ok(/const TEXT_LIMIT = 2000;/.test(SRC), "TEXT_LIMIT changed");
});
