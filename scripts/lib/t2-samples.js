"use strict";
/**
 * t2-samples.js — SINGLE OWNER for loading + validating the FROZEN
 * t2-samples-v1.json benchmark sample set (2026-11-15, Fay beat, queue 5.4).
 *
 * WHY this owner exists: three T2-S scripts hand-carried a hardcoded B_IDS
 * literal measured against a DIFFERENT question set — 11/17 of those ids do
 * not exist in the frozen file, so cat-3 numbers could not be compared with
 * any other instrument. Boss directive: delete every hardcoded id list;
 * resolve ids from the frozen file; FAIL LOUDLY on divergence so this can
 * never silently recur. The frozen file is the contract.
 *
 * Accepts BOTH frozen shapes: `samples{category:[...]}` and flat
 * `questions[]` (conv/qi + convIndex/qIndex aliases are preserved as-is).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const DEFAULT_DATA = path.join(os.homedir(), "YOY/Benchmark/data/t2-samples-v1.json");

/** Measurement-tool top-level failure: loud, non-zero exit, no silent continue. */
function fail(msg) {
  console.error("FATAL: " + msg);
  process.exit(1);
}

function assertShape(cond, msg) {
  if (!cond) fail("dataset shape assertion failed: " + msg);
}

/** --data <file-or-dir>, else $YOY_BENCHMARK_DATA, else ~/YOY frozen default. */
function parseDataFlag(argv) {
  const a = argv || process.argv;
  const i = a.indexOf("--data");
  let p = i >= 0 ? a[i + 1] : process.env.YOY_BENCHMARK_DATA;
  if (!p) return DEFAULT_DATA;
  p = path.resolve(String(p));
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return path.join(p, "t2-samples-v1.json");
  return p;
}

/** Load + shape-check the frozen file. Returns { dataPath, questions, version, frozenAt }. */
function loadFrozenSamples(argv) {
  const dataPath = parseDataFlag(argv);
  if (!fs.existsSync(dataPath)) {
    fail(`frozen samples file not found: ${dataPath} (override with --data <path>)`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  } catch (e) {
    fail(`frozen samples file is not valid JSON: ${dataPath} (${e.message})`);
  }
  const flat = Array.isArray(raw.questions)
    ? raw.questions
    : Array.isArray(raw.samples)
      ? raw.samples
      : raw.samples && typeof raw.samples === "object"
        ? Object.values(raw.samples).flat()
        : null;
  if (!Array.isArray(flat) || flat.length === 0) {
    fail("frozen samples has neither a non-empty `questions` array nor a `samples` map — unexpected dataset shape");
  }
  for (const q of flat) {
    if (!q || typeof q.id !== "string" || !q.id) {
      fail("frozen samples contain a question without a string `id` — wrong file?");
    }
  }
  return { dataPath, questions: flat, version: raw.version, frozenAt: raw.frozen_at };
}

/** Queue 5.4 mandate: any script-side id list that diverges from the frozen file dies loudly. */
function failLoudlyOnMissingIds(scope, wantedIds, missingIds, dataPath) {
  fail(
    `${scope}: ${missingIds.length}/${wantedIds.length} ids ABSENT from frozen samples ${dataPath}: ${missingIds.join(",")} — hardcoded id lists are banned; read ids from the frozen file (the frozen file is the contract).`,
  );
}

module.exports = { DEFAULT_DATA, parseDataFlag, loadFrozenSamples, failLoudlyOnMissingIds, fail, assertShape };
