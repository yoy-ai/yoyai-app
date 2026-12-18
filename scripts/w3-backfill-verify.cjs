#!/usr/bin/env node
/**
 * W3 — Lesson index backfill runner + verification.
 *
 * WHY THIS EXISTS
 * ---------------
 * Before W3a/W3c the lesson vector index was silently dead:
 *   - W3a: backfill was gated on isReady(), and the embedder idles itself to
 *          free 1.3GB. An idle embedder therefore skipped 100% of the batch
 *          while the caller still wrote its one-shot "done" flag.
 *   - W3c: `quantized: true` is a NO-OP on @huggingface/transformers v3, so the
 *          child pulled a ~2.2GB fp32 model instead of the local 570MB quantized
 *          file. An interrupted download left a TRUNCATED onnx_data and EVERY
 *          embed() returned null forever.
 *
 * Result on disk: dci_lessons held 6 rows while 3,479 lesson files sat in
 * profile/memories/dci/learning. This script proves the repair with numbers:
 * it reads the row count, runs the REAL production backfill path, then reads
 * the count again.
 *
 * SAFETY
 * ------
 *   - Reads lesson files. Never writes, renames or deletes them.
 *   - Writes ONLY embedding rows into the LanceDB index (append-only per key:
 *     embedLesson deletes-then-adds the SAME key, never other keys).
 *   - No compaction, no decay changes, no memory-file mutation.
 *   - Limit defaults to a SMALL bounded batch so it is safe to run by hand.
 *
 * USAGE
 *   node scripts/w3-backfill-verify.cjs [--limit N] [--data-dir PATH] [--json]
 *     --limit 0  => no cap (full backfill; ~0.5s/lesson plus embedding time)
 */

"use strict";

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = { limit: 50, dataDir: null, cacheDir: null, json: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--limit") out.limit = Number(argv[++i]);
    else if (a === "--data-dir") out.dataDir = argv[++i];
    else if (a === "--cache-dir") out.cacheDir = argv[++i];
    else if (a === "--json") out.json = true;
  }
  if (!Number.isFinite(out.limit) || out.limit < 0) out.limit = 50;
  return out;
}

function resolveDataDir(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.YOY_DATA_DIR) return path.resolve(process.env.YOY_DATA_DIR);
  // Default: the live agent profile next to the repo's parent tree.
  return path.join(require("os").homedir(), "YOY", "DavidParker");
}

async function countRows(table) {
  if (!table) return null;
  try {
    const rows = await table.query().select(["lessonKey"]).limit(500000).toArray();
    return rows.length;
  } catch (e) {
    return { error: e.message };
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const dataDir = resolveDataDir(args.dataDir);

  // paths.js: dciVectors(dataDir) === path.join(dataDir, "vectors")
  const vectorsPath = path.join(dataDir, "vectors");
  const memRoot = path.join(dataDir, "profile", "memories");
  const learnDir = path.join(memRoot, "dci", "learning");

  const report = {
    at: new Date().toISOString(),
    dataDir,
    vectorsPath,
    lessonDirs: { memRoot, learnDir },
    dirsExist: {
      vectorsPath: fs.existsSync(vectorsPath),
      memRoot: fs.existsSync(memRoot),
      learnDir: fs.existsSync(learnDir),
    },
    lessonFiles: { memRootMd: 0, learnDirMd: 0 },
    rowsBefore: null,
    rowsAfter: null,
    backfill: null,
    ok: false,
    notes: [],
  };

  try {
    if (report.dirsExist.memRoot) {
      report.lessonFiles.memRootMd = fs
        .readdirSync(memRoot)
        .filter((f) => f.endsWith(".md")).length;
    }
    if (report.dirsExist.learnDir) {
      report.lessonFiles.learnDirMd = fs
        .readdirSync(learnDir)
        .filter((f) => f.endsWith(".md")).length;
    }
  } catch (e) {
    report.notes.push("lesson count failed: " + e.message);
  }

  if (!report.dirsExist.vectorsPath) {
    report.notes.push("vectors dir missing — refusing to create a NEW empty index");
    return emit(report, args.json);
  }

  // ── Boot the local embedder FIRST ────────────────────────────────────
  // In production the memory system calls localEmbedder.initialize(cacheDir)
  // during startup, which is what actually `fork()`s the child process that
  // holds the ONNX pipeline. A standalone script that skips it gets a null
  // pipeline and every embed() fails in ~170ms with
  //   "Local embedder unavailable — grep fallback"
  // ...which is what happened on the first W3 run. Boot it explicitly, and
  // point it at the cache holding the INTACT model_quantized.onnx (569MB):
  //   ~/.cache/yoy-models/Xenova/bge-m3/onnx/model_quantized.onnx
  // The other cache (~/YOY/…/models/Xenova/bge-m3) only has the fp32 pair and
  // no quantized file, so dtype:"q8" there would trigger a fresh download.
  const cacheDir = args.cacheDir || path.join(require("os").homedir(), ".cache", "yoy-models");
  report.cacheDir = cacheDir;
  const embedderMod = require(path.join(REPO_ROOT, "src", "memory", "local-embedder.js"));
  const embedder =
    embedderMod && typeof embedderMod.embed === "function"
      ? embedderMod
      : (embedderMod && embedderMod.default) || embedderMod;

  // semantic.js:486 resolves the embedder from global.localEmbedder — not via
  // require(). Production assigns this global during app startup, so a
  // standalone script MUST mirror it or every embed rejects in ~1ms with
  // "Local embedder unavailable — grep fallback" even though the child is up.
  global.localEmbedder = embedder;

  const bootEmbedder =
    (embedder && typeof embedder.initialize === "function" && embedder.initialize) ||
    (embedderMod && typeof embedderMod.initialize === "function" && embedderMod.initialize) ||
    null;
  if (!bootEmbedder) {
    report.notes.push("local-embedder has no initialize() export — cannot boot child");
  } else {
    try {
      await bootEmbedder(cacheDir);
      report.embedderBooted = true;
    } catch (e) {
      report.embedderBooted = false;
      report.notes.push("embedder initialize failed: " + e.message);
    }
  }

  const { DCISemantic } = require(path.join(REPO_ROOT, "src", "memory-dci-pure", "semantic.js"));
  const sem = new DCISemantic();

  await sem.init({
    vectorsPath,
    corpusDir: path.join(dataDir, "profile", "memories", "dci"),
  });

  const table = sem._lessonTable || null;
  if (!table) {
    report.notes.push(
      "dci_lessons table unavailable after init — index would not be written; aborting rather than faking success",
    );
    return emit(report, args.json);
  }

  report.rowsBefore = await countRows(table);

  const res = await sem.backfillLessons([memRoot, learnDir], args.limit);
  report.backfill = res;

  report.rowsAfter = await countRows(table);

  const before = typeof report.rowsBefore === "number" ? report.rowsBefore : -1;
  const after = typeof report.rowsAfter === "number" ? report.rowsAfter : -1;
  report.delta = after - before;
  report.ok = res && res.indexed > 0 && report.delta > 0;

  if (!report.ok) {
    report.notes.push(
      "no rows added — inspect backfill.indexed / missing and the embedder child log",
    );
  }

  return emit(report, args.json);
}

function emit(report, asJson) {
  if (asJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    console.log("──────── W3 BACKFILL VERIFY ────────");
    console.log("dataDir     :", report.dataDir);
    console.log("vectorsPath :", report.vectorsPath);
    console.log("lesson files: memRoot=" + report.lessonFiles.memRootMd + " learnDir=" + report.lessonFiles.learnDirMd);
    console.log("rows before :", report.rowsBefore);
    console.log("backfill    :", report.backfill);
    console.log("rows after  :", report.rowsAfter);
    console.log("delta       :", report.delta);
    console.log("OK          :", report.ok);
    if (report.notes.length) console.log("notes       :", report.notes.join(" | "));
    console.log("────────────────────────────────────");
  }

  // Close the LanceDB handle so the process can exit cleanly.
  setTimeout(() => process.exit(report.ok ? 0 : 1), 150);
}

main().catch((e) => {
  console.error("FATAL:", e && e.stack ? e.stack : e);
  process.exit(2);
});
