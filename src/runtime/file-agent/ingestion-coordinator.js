/**
 * FileAgent IngestionCoordinator
 * ─────────────────────────────────────────────────────────────────────────────
 * Parallel worker dispatcher for knowledge base ingestion.
 *
 * Flow:
 *   1. Receive file list
 *   2. Skip already-indexed unchanged files (hash check)
 *   3. Dispatch to worker by file type (Promise.all, max 4 concurrent)
 *   4. Each worker returns raw text/content
 *   5. LLM extracts structured metadata in one shot (cheap model)
 *   6. Save record to KnowledgeBase
 *
 * Wave 1: text + PDF workers
 * Wave 2: image + audio + video workers
 */

const path = require("path");
const fs = require("fs");

const { warmUp: chunkWarmUp } = require("./chunker");
const emailWorker = require("./workers/email");
const mboxWorker = require("./workers/mbox");
const officeWorker = require("./workers/office");
const textWorker = require("./workers/text");
const pdfWorker = require("./workers/pdf");
const imageWorker = require("./workers/image");
const audioWorker = require("./workers/audio");
const videoWorker = require("./workers/video");
const markitdownWorker = require("./workers/markitdown");
const cadWorker = require("./workers/cad");
const logger = require("../logger.js");
const boundary = require("../util/boundary-fs");
const { writeFileAtomic } = require("../util/atomic-write.js");
const { normalise: mdNormalise, warmUp: mdWarmUp } = require("./markitdown-normaliser");

// Order matters — more specific workers first.
// officeWorker handles DOCX/XLSX (previously silently skipped).
// mboxWorker handles MBOX/EML email archives.
// markitdownWorker handles PPTX/PPT/DOC/EPUB (formats with zero prior support).
const WORKERS = [
  pdfWorker,
  emailWorker,
  mboxWorker,
  officeWorker,
  imageWorker,
  videoWorker,
  audioWorker,
  markitdownWorker,
  cadWorker,
  textWorker,
];
const MAX_CONCURRENT = 4;

// ── Circuit breaker — stops batch after too many consecutive errors ────────
const CIRCUIT_BREAKER_THRESHOLD = 5; // after 5 consecutive errors, abort batch
const MAX_FILE_SIZE_MB = 50;
const INTER_CHUNK_DELAY_MS = 500; // normal batches
const INTER_CHUNK_DELAY_LARGE_MS = 1500; // batches >50 files
const CHECKPOINT_FILE = ".ingestion-checkpoint.json";

// ── LLM ref (set by FileAgent on init) ─────────────────────────────────────
let _selectModel = null;
let _config = null;
let _thumbDir = null;
let _deferVectors = false; // set by runBatch — processFile reads this

/**
 * [W1811] Entries the cascade has PARKED (terminal quota / dead key) which the
 * background metadata extraction must not select. Mirrors the entry-fingerprint
 * semantics of agent-helpers-provider-state so a parked key is skipped here the
 * same way buildCascadeSkipSet skips it for chat turns.
 * Returns a Set of entry objects (may be empty); never throws.
 */
function buildIngestionSkipSet() {
  const skip = new Set();
  try {
    const state = require("../sdk/agent-helpers-provider-state");
    const apiKeys = _config && Array.isArray(_config.apiKeys) ? _config.apiKeys : [];
    for (const entry of apiKeys) {
      if (!entry || !entry.provider) continue;
      if (state.isEntryTerminalDead(entry)) skip.add(entry);
    }
  } catch (e) {
    // Never block ingestion on park bookkeeping — but leave a trail, never a
    // silent catch: if park state ever fails to load, background extraction
    // silently loses its skip set (the exact symptom of ledger row 1435 part D).
    logger.warn(`[Ingestion] park-skip unavailable, metadata extraction may reuse a parked key: ${e?.message ?? e}`);
  }
  return skip;
}

function initCoordinator({ selectModel, config, thumbDir }) {
  _selectModel = selectModel;
  _config = config;
  _thumbDir = thumbDir || null;
  // Probe both workers in background — no delay on first file request
  mdWarmUp(); // MarkItDown via shared Kokoro Python worker
  chunkWarmUp(); // Chonkie semantic chunker
}

// ── Metadata extraction prompt ──────────────────────────────────────────────

function buildExtractionPrompt(record) {
  const ext = record.type;
  return `You are a file metadata extractor. Extract structured information from this ${ext} file.

FILENAME: ${record.filename}
FILE DATE: ${record.file_date || "unknown"}
${record.pageCount ? `PAGES: ${record.pageCount}` : ""}

CONTENT (first 6000 chars):
${record.rawText || "[no text extracted]"}

Return ONLY valid JSON with this exact structure (no markdown, no explanation):
{
  "what_about": "one sentence describing what this file is about",
  "summary": "2-3 sentence summary of the most important information",
  "document_dates": ["any dates mentioned inside the document, YYYY-MM-DD format if possible"],
  "people_names": ["full names of people mentioned"],
  "company_names": ["company or organisation names mentioned"],
  "locations": ["cities, countries, addresses, venues mentioned"],
  "numbers": [
    { "value": 0, "unit": "unit here", "context": "what this number represents" }
  ],
  "tags": ["3-8 topic tags, lowercase, single words or short phrases"],
  "language": "en"
}

Rules:
- Only include fields where you found actual information
- numbers: only meaningful quantities (prices, measurements, quantities, dates as numbers, percentages)
- For photos/scans with no readable text: describe what you can infer from the filename and file date
- Keep all arrays empty [] if nothing found — never hallucinate`;
}

// ── Single file processor ───────────────────────────────────────────────────

async function processFile(filePath, knowledgeBase, precomputedStat, deferVectors) {
  // Skip unchanged files — stat signature check, no whole-file hash on cloud
  if (!knowledgeBase.needsProcessing(filePath, precomputedStat)) {
    logger.debug(`[Ingestion] ⏭️  Skip (unchanged): ${path.basename(filePath)}`);
    return { skipped: true, path: filePath };
  }

  // Prepare base record — uses walk-collected stat (no second stat call)
  const baseRecord = knowledgeBase.prepareRecord(filePath, precomputedStat);

  // Find worker
  const worker = WORKERS.find((w) => w.supports(filePath));
  if (!worker) {
    logger.debug(`[Ingestion] ❓ No worker for: ${path.basename(filePath)}`);
    return { skipped: true, unsupported: true, path: filePath };
  }

  // Build opts for workers that support vision/audio/LLM
  const workerOpts = {
    selectModel: _selectModel,
    config: _config,
    thumbDir: _thumbDir,
  };

  // Extract content — workers handle their own LLM calls internally
  // (image/audio/video workers do full extraction + LLM in one pass)
  let extracted;
  try {
    extracted = await worker.extract(filePath, baseRecord, workerOpts);
  } catch (e) {
    console.error(`[Ingestion] ❌ Extract error: ${path.basename(filePath)} — ${e.message}`);
    return { error: e.message, path: filePath };
  }

  if (extracted.status === "error") {
    console.error(`[Ingestion] ❌ Worker error: ${extracted.error}`);
    return { error: extracted.error, path: filePath };
  }

  // Validate extraction quality — reject empty/garbage results
  if (officeWorker.validateExtracted && extracted.workerType === "office") {
    if (!officeWorker.validateExtracted(extracted)) {
      logger.debug(`[Ingestion] ⚠️  Empty/garbage extraction: ${path.basename(filePath)}`);
      return { skipped: true, unsupported: true, path: filePath, reason: "no meaningful content extracted" };
    }
  }

  // ── MarkItDown enrichment for PDF ─────────────────────────────────────────
  // pdf-parse returns flat text (structure lost). MarkItDown preserves headings,
  // tables, and lists — better LLM extraction + higher-quality embeddings.
  // If markitdown fails for any reason, extracted.rawText from pdf-parse is kept.
  if (extracted.workerType === "pdf" && extracted.rawText) {
    try {
      extracted = await _mdEnrich(extracted, filePath, 50, "MarkItDown enriched PDF");
    } catch (_mdErr) {
      // intentional best-effort: MarkItDown enrichment is optional for PDFs —
      // pdf-parse rawText (already in `extracted`) remains the fallback, pipeline continues unchanged.
      logger.debug(
        `[Ingestion] 📄 MarkItDown PDF enrichment unavailable for ${path.basename(filePath)} — keeping pdf-parse rawText (${_mdErr?.message ?? _mdErr})`,
      );
    }
  }

  // ── MarkItDown enrichment for DOCX/XLSX (office) ──────────────────────────
  // fflate/SheetJS produce flat text (no headings, tables, or structure).
  // MarkItDown preserves document structure — critical for legal case documents.
  // Fallback to fflate/SheetJS rawText if markitdown fails.
  if (extracted.workerType === "office" && extracted.rawText) {
    try {
      extracted = await _mdEnrich(
        extracted,
        filePath,
        extracted.rawText.length * 0.5,
        `MarkItDown enriched ${extracted.documentKind?.toUpperCase()}`,
      );
    } catch (_mdErr) {
      // intentional best-effort: MarkItDown enrichment is optional for office docs —
      // fflate/SheetJS rawText (already in `extracted`) remains the fallback, pipeline continues unchanged.
      logger.debug(
        `[Ingestion] 📄 MarkItDown ${extracted.documentKind?.toUpperCase() ?? "OFFICE"} enrichment unavailable for ${path.basename(filePath)} — keeping native rawText (${_mdErr?.message ?? _mdErr})`,
      );
    }
  }

  // For text/PDF/office/mbox workers: run LLM metadata extraction on rawText
  // For image/audio/video workers: they already ran their own LLM — skip
  let metadata = {};
  const needsLLM =
    extracted.workerType === "text" ||
    extracted.workerType === "pdf" ||
    extracted.workerType === "office" ||
    extracted.workerType === "mbox";
  if (needsLLM && _selectModel && _config && extracted.rawText) {
    try {
      // [W1811 / ledger row 1435 part D] Background metadata extraction must NOT
      // keep re-probing a key the chat cascade already PARKED (terminal quota).
      // selectModel() itself never looks at park state — it only honours a
      // caller-supplied skipEntries set. Without this, a single parked key kept
      // receiving one request per ingested file (measured on the isolated bed:
      // 57 extra calls to the quota-exhausted key over 16 minutes).
      const skipEntries = buildIngestionSkipSet();
      const selected = _selectModel(_config, buildExtractionPrompt(extracted), { skipEntries });
      if (selected) {
        const { generateText } = require("ai");
        let _raceTimer = null;
        const result = await Promise.race([
          generateText({
            model: selected.model,
            prompt: buildExtractionPrompt(extracted),
            maxOutputTokens: 800,
          }),
          new Promise((_, r) => {
            _raceTimer = setTimeout(() => r(new Error("LLM timeout")), 30000);
          }),
        ]).finally(() => {
          if (_raceTimer) clearTimeout(_raceTimer);
        });

        const text = result.text || "";
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) metadata = JSON.parse(jsonMatch[0]);
      }
    } catch (e) {
      logger.debug(`[Ingestion] ⚠️  LLM extraction skipped for ${path.basename(filePath)}: ${e.message}`);
    }
  }

  // Build final record
  // For image/audio/video: extracted already has all metadata fields populated
  // For text/pdf: merge LLM metadata
  const finalRecord = {
    ...extracted,
    // what_about fallback priority:
    // 1. LLM-generated (best)
    // 2. Worker-generated (image/audio workers do their own)
    // 3. First 200 chars of rawText (text/pdf files — useful even without LLM)
    // 4. Type + filename (last resort — at least AI knows the file exists)
    what_about:
      extracted.what_about ||
      metadata.what_about ||
      (extracted.rawText ? String(extracted.rawText).replace(/\s+/g, " ").trim().slice(0, 200) : null) ||
      `${extracted.type} file: ${extracted.filename}`,
    summary: extracted.summary || metadata.summary || "",
    document_dates: extracted.document_dates || metadata.document_dates || [],
    people_names: extracted.people_names || metadata.people_names || [],
    company_names: extracted.company_names || metadata.company_names || [],
    locations: extracted.locations || metadata.locations || [],
    numbers: extracted.numbers || metadata.numbers || [],
    tags: extracted.tags || metadata.tags || [extracted.type],
    language: extracted.language || metadata.language || "en",
    // Remove raw text from final record (saves space)
    rawText: extracted.rawText ? String(extracted.rawText).replace(/\s+/g, " ").trim().slice(0, 131072) : "",
  };

  // Save to knowledge base — defer vectors during batch ingestion.
  // 2026-09-14 FIX: this used to be fire-and-forget. save() awaits a real
  // file write (fs.promises.writeFile → the per-file {fileId}.json record),
  // so batch completion could race ahead of its own writes: the next batch
  // would start while records were still landing on disk, and any write
  // error surfaced as an unhandled rejection instead of a batch error.
  try {
    await knowledgeBase.save(finalRecord, {
      deferVectors: deferVectors !== undefined ? deferVectors : _deferVectors,
    });
  } catch (e) {
    console.error(`[Ingestion] ⚠️  Record save failed: ${finalRecord.filename} — ${e.message}`);
    return { error: e.message, path: filePath };
  }

  return { success: true, fileId: finalRecord.fileId, path: filePath, filename: finalRecord.filename };
}

// Single owner for MarkItDown structure enrichment (was: 2 hand-copied
// normalise→gate→assign→log shapes for PDF + office, drifted in gate
// thresholds and log labels). Gate miss returns extracted unchanged; throws
// propagate to the caller's pinned best-effort catch (fallback preserved).
async function _mdEnrich(extracted, filePath, minChars, label) {
  const mdResult = await mdNormalise(filePath, { timeoutMs: 30_000, maxChars: 128_000 });
  if (mdResult.success && mdResult.markdown && mdResult.markdown.length > minChars) {
    logger.debug(`[Ingestion] ✨ ${label}: ${path.basename(filePath)}`);
    return { ...extracted, rawText: mdResult.markdown, markdownEnriched: true };
  }
  return extracted;
}

// ── Memory-aware delay (backpressure) ───────────────────────────────────────
// After each concurrent chunk, pause briefly to let GC reclaim ONNX buffers.

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Checkpoint file for crash resume ────────────────────────────────────────
// Saves progress after each chunk. If process crashes, next scan resumes
// from the checkpoint instead of re-scanning everything.

// Single owner for checkpoint best-effort trails (was: 3 inline global.YOY_DEBUG
// console.warn stubs + 1 fully silent catch — every failure now leaves a bounded trail).
function cpIssue(op, e) {
  logger.debug(`[Ingestion] checkpoint ${op} failed: ${e?.message ?? e}`); // best-effort, never throws
}

function getCheckpointDir(knowledgeBase) {
  // Use the same knowledge directory as the KB
  try {
    const kb = knowledgeBase;
    if (kb?._filesDir) return path.dirname(kb._filesDir);
  } catch (_) {
    cpIssue("dir probe", _);
  }
  return null;
}

async function saveCheckpoint(dir, filePaths, completedIndices, batchId) {
  if (!dir) return;
  try {
    const cp = {
      batchId,
      total: filePaths.length,
      completed: [...completedIndices],
      savedAt: new Date().toISOString(),
    };
    // B2 FIX (2026-08-22): async write — never blocks the main process.
    // ATOMIC-WRITE OWNER (debt row 5.0, 2026-11-16 18:35): this used to hand-roll
    // a SINGLE `<dir>/.ingestion-checkpoint.json.tmp` shared by every concurrent
    // saveCheckpoint() call — two writers, one temp, rename loser dies ENOENT.
    // Routed to writeFileAtomic, which owns a unique temp (pid+ts+random) and
    // unlinks its own temp on failure. Deliberately NOT the *Sync twin: this path
    // awaits on purpose (B2), and the sync call would block the event loop on
    // every checkpoint save. Async owner added in the same PR as this routing.
    await writeFileAtomic(path.join(dir, CHECKPOINT_FILE), JSON.stringify(cp), "utf8"); // cpPath joins caller intake dir with module constant CHECKPOINT_FILE
  } catch (_) {
    cpIssue("save", _);
  }
}

function loadCheckpoint(dir, batchId) {
  if (!dir) return null;
  try {
    const cpPath = path.join(dir, CHECKPOINT_FILE);
    if (!boundary.exists(cpPath)) return null;
    const cp = JSON.parse(boundary.read(cpPath, "utf8"));
    if (cp.batchId !== batchId) return null; // stale checkpoint
    return cp;
  } catch (_) {
    cpIssue("load", _); // was fully silent — corrupt/stale checkpoint now trails
    return null;
  }
}

function clearCheckpoint(dir) {
  if (!dir) return;
  try {
    const cpPath = path.join(dir, CHECKPOINT_FILE);
    if (boundary.exists(cpPath)) boundary.remove(cpPath);
  } catch (_) {
    cpIssue("clear", _);
  }
}

// ── Batch runner with backpressure + checkpoint resume ──────────────────────

// ── Batch-runner single owners (2026-11-18 debt row 5.0: _runBatchImpl CC51) ──
// Each mechanism below had exactly ONE inline copy inside _runBatchImpl; the
// orchestrator now delegates to these owners. Bodies lifted verbatim — no
// behaviour change.

/** Adaptive concurrency ladder — fewer workers for very large batches (memory). */
function _pickConcurrency(n) {
  if (n > 200) return 2;
  if (n > 100) return 3;
  return MAX_CONCURRENT;
}

/** Inter-chunk backpressure delay — larger pause for large batches. */
function _chunkDelayMs(n) {
  return n > 50 ? INTER_CHUNK_DELAY_LARGE_MS : INTER_CHUNK_DELAY_MS;
}

/** Stable batchId from the SORTED path list — deterministic across runs. */
function _stableScanBatchId(ordered) {
  return "scan_" + require("crypto").createHash("sha256").update(ordered.join("\n")).digest("hex").slice(0, 12);
}

/** W3: Pause support — poll the pause flag; while paused we yield (event loop
 *  stays free), the checkpoint is untouched, and processing resumes exactly
 *  where it stopped when the user hits Resume (never lose progress). */
async function _awaitWhilePaused(isPaused) {
  while (isPaused?.()) {
    await delay(250);
  }
}

/** Build the pending chunk — only files NOT yet completed (resume-safe). */
function _collectPendingChunk(ordered, start, concurrency, completedIndices) {
  const pendingIdx = [];
  const pendingPaths = [];
  for (let k = start; k < start + concurrency && k < ordered.length; k++) {
    if (!completedIndices.has(k)) {
      pendingIdx.push(k);
      pendingPaths.push(ordered[k]);
    }
  }
  return { pendingIdx, pendingPaths };
}

/** FIX (2026-10-24): vanished files are PERMANENT skips, not errors — the
 *  shared hub prunes/replaces files between watcher queueing and batch
 *  processing, and ENOENT is not transient (counting it toward the breaker
 *  re-queued dead paths forever: 20,791 ENOENT + 2,585 breaker trips in 37h).
 *  Missing files: reported skipped, marked completed (never retried in this
 *  batch), exempt from the breaker. If a file reappears, the watcher fires a
 *  fresh event. Real errors keep the 2026-10-18 breaker semantics. */
async function _filterVanished(pendingIdx, pendingPaths, completedIndices, tally) {
  const dispatchIdx = [];
  const dispatchPaths = [];
  let vanished = 0;
  await Promise.all(
    pendingPaths.map(async (fp, j) => {
      try {
        await fs.promises.access(fp);
        dispatchIdx.push(pendingIdx[j]);
        dispatchPaths.push(fp);
      } catch (_) {
        vanished++;
        completedIndices.add(pendingIdx[j]); // permanent skip — checkpoint never retries it
        tally.results.push({ skipped: true, missing: true, path: fp, filename: path.basename(fp) });
        tally.skipped++;
      }
    }),
  );
  if (vanished > 0) {
    logger.debug("[Ingestion] 👻 " + vanished + " file(s) vanished before processing — permanently skipped");
  }
  return { dispatchIdx, dispatchPaths, vanished };
}

/** Process one chunk — each file wrapped in individual try/catch (error
 *  isolation). processFile contract: RESOLVES with { error } (no reject) —
 *  r.error must count here or the circuit breaker never trips on per-file
 *  failures. Returns chunk results + the carried consecutive-error count. */
async function _runChunk(dispatchPaths, knowledgeBase, fileStats, consecutiveErrors) {
  const chunkResults = await Promise.all(
    dispatchPaths.map((fp) =>
      processFile(fp, knowledgeBase, fileStats ? fileStats.get(fp) : undefined, _deferVectors)
        .then((r) => {
          if (r && r.error) consecutiveErrors++;
          else consecutiveErrors = 0;
          return r;
        })
        .catch((e) => {
          consecutiveErrors++;
          return { error: e.message, path: fp };
        }),
    ),
  );
  return { chunkResults, consecutiveErrors };
}

/** Classify one chunk result into the batch tallies — single owner of the
 *  result-kind ladder. B1 FIX: only mark COMPLETE when the file actually
 *  succeeded or was skipped; errored files are deliberately NOT added to
 *  completedIndices, so they are retried on the next run. */
function _applyResult(r, fileIdx, ordered, completedIndices, tally, onProgress) {
  tally.results.push(r);

  if (r.skipped && r.unsupported) {
    tally.skippedUnsupported.push({
      path: r.path,
      filename: path.basename(r.path || ""),
      reason: "no worker for this file type",
    });
    tally.skipped++;
  } else if (r.skipped) {
    tally.skipped++;
  } else if (r.error) {
    tally.errors++;
  } else if (r.success) {
    tally.processed++;
  }

  if (r.success || r.skipped) {
    completedIndices.add(fileIdx);
  }

  if (onProgress)
    onProgress({
      processed: tally.processed,
      skipped: tally.skipped,
      errors: tally.errors,
      total: ordered.length,
      current: r.filename || path.basename(r.path || ""),
      skippedUnsupported: tally.skippedUnsupported.length,
    });
}

/** Circuit-breaker abort trail — one owner of the fatal-shape message. */
function _logBreakerTripped(consecutiveErrors, i, total) {
  console.error(
    "[Ingestion] 🔴 Circuit breaker triggered: " +
      consecutiveErrors +
      " consecutive errors — aborting batch at " +
      i +
      "/" +
      total,
  );
}

/** Batch start/done debug trails — single owners of the phrasing. */
function _logBatchStart(ordered, concurrency, resumeCount) {
  logger.debug(
    "[Ingestion] Starting batch: " +
      ordered.length +
      " files (max " +
      concurrency +
      " parallel" +
      (resumeCount > 0 ? ", resuming from " + resumeCount : "") +
      ")",
  );
}

function _logBatchDone(tally) {
  logger.debug(
    "[Ingestion] Done — " +
      tally.processed +
      " processed, " +
      tally.skipped +
      " skipped, " +
      tally.errors +
      " errors" +
      (tally.skippedUnsupported.length ? ", " + tally.skippedUnsupported.length + " unsupported" : ""),
  );
}

async function _runBatchImpl(filePaths, knowledgeBase, onProgress, fileStats, isPaused) {
  if (!filePaths.length) return { processed: 0, skipped: 0, errors: 0, skippedUnsupported: [], results: [] };

  // ── B1 FIX (2026-08-22): Sort paths FIRST for a stable batchId + stable
  // indices — readdir order is OS-dependent and NOT stable across runs; sorting
  // makes both the checkpoint key and the per-file completion indices
  // deterministic, so crash-resume actually resumes instead of restarting.
  const ordered = [...filePaths].sort();

  // ── Enable two-phase vector pipeline ──────────────────────────────────────
  // During batch ingestion, defer ALL vector embedding to prevent ONNX memory
  // explosion. Vectors are flushed sequentially AFTER all files are extracted.
  // IMPORTANT: try/finally ensures _deferVectors resets even if batch throws.
  _deferVectors = true;

  try {
    const cpDir = getCheckpointDir(knowledgeBase);
    const delayMs = _chunkDelayMs(ordered.length);
    const concurrency = _pickConcurrency(ordered.length);
    const stableBatchId = _stableScanBatchId(ordered);
    const stableCp = loadCheckpoint(cpDir, stableBatchId);

    // Completed indices come from the checkpoint (a Set — handles NON-CONTIGUOUS
    // completion correctly). B1 FIX: iterate ALL files and skip only those
    // already done; the old `startIdx = completed.length` approach wrongly
    // skipped unprocessed files sitting before the tail of a partial batch.
    const completedIndices = new Set(stableCp ? stableCp.completed : []);
    const resumeCount = completedIndices.size;
    if (stableCp && resumeCount > 0 && resumeCount < stableCp.total) {
      logger.debug("[Ingestion] 🔄 Resuming from checkpoint: " + resumeCount + "/" + stableCp.total + " already done");
    }
    _logBatchStart(ordered, concurrency, resumeCount);

    const tally = { processed: 0, skipped: 0, errors: 0, skippedUnsupported: [], results: [] };
    let consecutiveErrors = 0; // circuit breaker counter

    // Process in chunks — iterate over ALL ordered indices, skipping only those
    // already completed (works for non-contiguous resume, e.g. errored files).
    for (let i = 0; i < ordered.length; i += concurrency) {
      await _awaitWhilePaused(isPaused);

      // ── Circuit breaker: abort batch if too many consecutive errors ──────
      if (consecutiveErrors >= CIRCUIT_BREAKER_THRESHOLD) {
        _logBreakerTripped(consecutiveErrors, i, ordered.length);
        // Save checkpoint so we can resume from where we stopped
        await saveCheckpoint(cpDir, ordered, completedIndices, stableBatchId);
        break;
      }

      const { pendingIdx, pendingPaths } = _collectPendingChunk(ordered, i, concurrency, completedIndices);
      if (pendingPaths.length === 0) {
        if (i + concurrency < ordered.length) await delay(delayMs);
        continue;
      }

      const { dispatchIdx, dispatchPaths } = await _filterVanished(pendingIdx, pendingPaths, completedIndices, tally);
      if (dispatchPaths.length === 0) {
        await saveCheckpoint(cpDir, ordered, completedIndices, stableBatchId);
        if (i + concurrency < ordered.length) await delay(delayMs);
        continue;
      }

      const ran = await _runChunk(dispatchPaths, knowledgeBase, fileStats, consecutiveErrors);
      consecutiveErrors = ran.consecutiveErrors;

      for (let j = 0; j < ran.chunkResults.length; j++) {
        _applyResult(ran.chunkResults[j], dispatchIdx[j], ordered, completedIndices, tally, onProgress);
      }

      // Save checkpoint after each chunk (async — never blocks the loop)
      await saveCheckpoint(cpDir, ordered, completedIndices, stableBatchId);

      // Backpressure: pause between chunks for GC to reclaim ONNX memory
      if (i + concurrency < ordered.length) {
        await delay(delayMs);
      }
    }

    // Flush any remaining debounced index writes
    if (knowledgeBase._flushIndex) await knowledgeBase._flushIndex();

    // ── Phase 2: Flush deferred vector embeddings ──────────────────────────
    // Now that all files are extracted + saved as JSON, embed them sequentially
    // Vector embedding handled by DCI semantic.js — flushVectorQueue removed.
    _deferVectors = false;

    // Clean up checkpoint on successful completion
    if (consecutiveErrors < CIRCUIT_BREAKER_THRESHOLD) {
      clearCheckpoint(cpDir);
    }

    _logBatchDone(tally);
    return tally;
  } finally {
    // ALWAYS reset _deferVectors — prevents single-file saves from being
    // permanently deferred if the batch threw before the flush phase
    _deferVectors = false;
  }
}

// ── GLOBAL BATCH QUEUE (2026-09-14 FIX) ─────────────────────────────────────
// ROOT CAUSE FIXED: runBatch had NO global serialisation. Every Telegram file
// drop and every watcher event called runBatch independently, so N files
// spawned N concurrent batches — each with its own worker pool (up to 4) and
// its own LLM/vision calls. 100 imported files could therefore run ~400
// concurrent extractors: provider 429 storms, ONNX memory blow-up, and an
// unresponsive main process.
//
// Worse, `_deferVectors` is module-level: the first batch to finish set it back
// to false while other batches were still extracting, so their per-file saves
// started embedding vectors mid-batch — exactly the ONNX memory explosion the
// two-phase pipeline exists to prevent. All batches also shared ONE
// `.ingestion-checkpoint.json`, so concurrent writes clobbered each other's
// resume progress.
//
// Fix: strictly serialise batches through a FIFO promise chain (one batch in
// flight), and pass the defer flag per-batch (see C2/C3/C4) so the flag can
// never be stomped even if concurrency is raised again later.
let _batchChain = Promise.resolve();
let _batchInFlight = 0;
let _batchQueued = 0;

async function runBatch(filePaths, knowledgeBase, onProgress, fileStats, isPaused) {
  _batchQueued++;
  const exec = () => {
    _batchQueued--;
    _batchInFlight++;
    return _runBatchImpl(filePaths, knowledgeBase, onProgress, fileStats, isPaused).finally(() => {
      _batchInFlight--;
    });
  };
  const p = _batchChain.then(exec, exec);
  // keep the chain alive after failures — callers still receive the rejection via p
  _batchChain = p.catch((e) => logger.debug(`[Ingestion] batch chain keep-alive: ${e?.message ?? e}`));
  return p;
}

/** Queue telemetry — surfaced via getKbStatus() so overload is observable. */
function getBatchQueueDepth() {
  return { inFlight: _batchInFlight, queued: _batchQueued };
}

// ── Scan folder for eligible files (ASYNC — never blocks the main loop) ────
// 2026-08-19 FIX: previously this was a fully synchronous recursive walk
// (readdirSync + statSync per file). On cloud mounts (Google Drive, OneDrive,
// iCloud FileProvider) every stat is a network round-trip to the provider,
// so a large cloud tree froze the entire Electron main process for 15+ min.
// Now: async fs.promises everywhere (loop stays free), hard caps, deadline,
// cancellation, progress, and cloud-mount detection.

const SKIP_DIRS = new Set(["node_modules", ".git", ".DS_Store", "__pycache__"]);
/**
 * T2-AA (2026-11-15): agent profile trees that are DERIVED/INTERNAL state —
 * memories, tasks, vectors, backups, logs, and generated *.topic.json — are
 * self-referential noise for the KB (77% of records on a live machine), so the
 * folder walk skips them. Derived documents under profile/knowledge/source/**
 * remain ingested. Name-based only (the profile root is located via a marker
 * file / dir-shape fallback), so extra paths and nonstandard installs behave
 * the same as the default profile.
 */
const PROFILE_SKIP_DIRS = new Set(["memories", "tasks", "vectors", "backups", "logs"]);
const PROFILE_MARKER = ".yoy-profile-root";

/**
 * Best-effort upward search for the agent profile root, starting from the scan
 * folder. Detection order: (1) an explicit marker file (.yoy-profile-root)
 * inside <dir>/profile/ — lets any install pin its profile precisely;
 * (2) dir-shape fallback — a directory named "profile" whose children include
 * knowledge/ (and memories/ or tasks/).
 * @param {string} startPath absolute path of the folder being scanned
 * @returns {string|null} absolute profile-root path, or null when not detected
 */
function deriveProfileRoot(startPath) {
  try {
    let cur = startPath;
    for (let i = 0; i < 8; i++) {
      const profileDir = path.join(cur, "profile");
      let isProfile = false;
      try {
        if (boundary.exists(path.join(profileDir, PROFILE_MARKER))) return profileDir;
        const children = boundary.readdir(profileDir);
        isProfile = children.includes("knowledge") && (children.includes("memories") || children.includes("tasks"));
      } catch (_) {
        // best-effort probe: unreadable / not a profile root — keep walking up, trail for diagnosis
        logger.debug(`[Ingestion] profile-root probe skipped ${profileDir} (${_?.message ?? _})`);
      }
      if (isProfile) return profileDir;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch (_) {
    // best-effort: path ops failed — treat as "no profile", trail for diagnosis
    logger.debug(`[Ingestion] profile-root walk failed from ${startPath} (${_?.message ?? _})`);
  }
  return null;
}

/** True when dirPath sits inside profileRoot and is a derived/internal tree
 *  (or a *.topic.json directly inside profile/knowledge). Real documents
 *  under profile/knowledge/source/** stay eligible. */
function isProfileNoiseDir(dirPath, profileRoot) {
  if (!profileRoot) return false;
  const rel = path.relative(profileRoot, dirPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const seg = rel.split(path.sep);
  if (PROFILE_SKIP_DIRS.has(seg[0])) return true;
  if (seg[0] === "knowledge" && seg.length === 2 && seg[1].endsWith(".topic.json")) return true;
  return false;
}

/** T2-AA: file-level twin of isProfileNoiseDir — generated *.topic.json
 *  indexes sitting directly inside profile/knowledge/ are derived state. */
function isProfileNoiseFile(filePath, profileRoot) {
  if (!profileRoot) return false;
  const rel = path.relative(profileRoot, filePath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  const seg = rel.split(path.sep);
  return seg.length === 2 && seg[0] === "knowledge" && seg[1].endsWith(".topic.json");
}
const MAX_FILES_PER_SOURCE = 5000; // hard cap — never walk unbounded
const MAX_SCAN_SECONDS = 120; // deadline — pause with partial results
const PROGRESS_EVERY = 50; // report progress + yield every N files
const CLOUD_HINTS = [
  "/Library/CloudStorage/",
  "/Volumes/",
  "GoogleDrive-",
  "OneDrive",
  "iCloud Drive",
  "Dropbox",
  "Box Sync",
  "MEGAsync",
];

function isCloudPath(p) {
  if (!p) return false;
  const n = p.replace(/\\/g, "/");
  return CLOUD_HINTS.some((h) => n.includes(h));
}

/**
 * Async recursive folder walk. NEVER blocks the event loop — every IO is
 * fs.promises (libuv threadpool), yielding between batches so heartbeat,
 * IPC, progress and cancel all keep flowing even on huge cloud trees.
 *
 * @param {string} folderPath
 * @param {object} [opts]
 *   maxDepth {number} recursion depth cap (default 10)
 *   maxFiles {number} file cap per source (default MAX_FILES_PER_SOURCE)
 *   maxSeconds {number} deadline (default MAX_SCAN_SECONDS) → timedOut
 *   signal {AbortSignal} cancellation token → cancelled
 *   onProgress {function} ({phase:"scan", found, dir, elapsedMs, isCloud})
 * @returns {Promise<{files, skipped, fileStats, truncated, timedOut, cancelled, isCloud, elapsedMs}>}
 *   fileStats: Map(fp → {size, mtimeMs}) collected during walk — avoids a
 *   second statSync pass downstream (was doubling cloud round-trips).
 */
/** Single owner: aggregate skipped-file reasons and trail them via debug log. */
function logSkippedSummary(skipped) {
  if (skipped.length === 0) return;
  logger.debug("[Ingestion] Skipped " + skipped.length + " files during scan:");
  const byReason = {};
  for (const s of skipped) {
    const r = s.reason;
    if (!byReason[r]) byReason[r] = 0;
    byReason[r]++;
  }
  for (const [reason, count] of Object.entries(byReason)) {
    logger.debug("  - " + reason + ": " + count + " file(s)");
  }
}

/** Single owner: classify one already-stat'ed file — worker-supported files
 *  are collected (files + fileStats); everything else is skipped as an
 *  unsupported type. Behaviour twin of the former inline worker branch. */
function admitStatFile(ctx, fp, stat) {
  const worker = WORKERS.find((w) => w.supports(fp));
  if (worker) {
    ctx.files.push(fp);
    ctx.fileStats.set(fp, { size: stat.size, mtimeMs: stat.mtimeMs });
  } else {
    const ext = path.extname(fp).toLowerCase().replace(".", "");
    ctx.skipped.push({ path: fp, reason: "unsupported file type: ." + ext });
  }
}

/** Single owner: stat one file path under the size guard, then admit it.
 *  Unreadable / oversized files are recorded as skips — never fatal. */
async function statAndAdmit(ctx, fp) {
  let stat;
  try {
    stat = await boundary.promises.stat(fp);
  } catch (_) {
    ctx.skipped.push({ path: fp, reason: "cannot read file" });
    return;
  }
  if (stat.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
    ctx.skipped.push({
      path: fp,
      reason: "exceeds " + MAX_FILE_SIZE_MB + "MB limit (" + Math.round(stat.size / 1024 / 1024) + "MB)",
    });
    return;
  }
  admitStatFile(ctx, fp, stat);
}

/** Single owner: one file visit — T2-AA noise gate, per-source cap, deadline,
 *  periodic yield/progress, then stat + admission. Returns true when the walk
 *  must stop immediately (cap truncated / deadline hit after yield). */
async function visitFile(ctx, fp, dir) {
  // T2-AA: skip generated *.topic.json indexes inside profile/knowledge.
  if (isProfileNoiseFile(fp, ctx.profileRoot)) {
    ctx.skipped.push({ path: fp, reason: "profile generated index (T2-AA)" });
    return false;
  }
  ctx.found++;
  if (ctx.files.length >= ctx.maxFiles) {
    ctx.truncated = true;
    return true;
  }
  // Deadline checked EVERY file (cheap) — never overshoot, even on fast local scans
  if (ctx.deadlineHit()) {
    ctx.timedOut = true;
    return true;
  }

  // Yield + report progress every N files — keeps UI/heartbeat alive
  if (ctx.found % PROGRESS_EVERY === 0) {
    await new Promise((r) => setImmediate(r));
    // Re-check after yielding (cloud stat may have taken real time)
    if (ctx.deadlineHit()) {
      ctx.timedOut = true;
      return true;
    }
    if (ctx.onProgress) {
      ctx.onProgress({
        phase: "scan",
        found: ctx.files.length,
        dir,
        elapsedMs: Date.now() - ctx.startMs,
        isCloud: ctx.isCloud,
      });
    }
  }

  await statAndAdmit(ctx, fp);
  return false;
}

/** Single owner: async recursive directory walk. Entry-level gates (abort,
 *  stop flags, depth), name filtering, dir/file dispatch — file visits are
 *  delegated to visitFile, dir noise to isProfileNoiseDir. */
async function walkTree(ctx, dir, depth) {
  if (ctx.abortHit() || ctx.truncated || ctx.timedOut || depth > ctx.maxDepth) return;
  let entries;
  try {
    entries = await boundary.promises.readdir(dir, { withFileTypes: true });
  } catch (_) {
    logger.debug(`[Ingestion] walk: unreadable dir skipped: ${dir} (${_?.message ?? _})`);
    return; // unreadable (permission / not materialized) — best-effort skip, trail for diagnosis
  }

  for (const e of entries) {
    if (ctx.abortHit()) {
      ctx.cancelled = true;
      return;
    }
    if (ctx.truncated || ctx.timedOut) return;
    if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
    const fp = path.join(dir, e.name);

    if (e.isDirectory()) {
      // T2-AA: skip derived/internal profile subtrees (memories, tasks,
      // vectors, backups, logs) — their contents are KB self-noise.
      if (isProfileNoiseDir(fp, ctx.profileRoot)) {
        ctx.skipped.push({ path: fp, reason: "profile internal tree (T2-AA)" });
        continue;
      }
      await walkTree(ctx, fp, depth + 1);
    } else if (e.isFile()) {
      if (await visitFile(ctx, fp, dir)) return;
    }
  }
}

async function scanFolder(folderPath, opts = {}) {
  const startMs = Date.now();
  const ctx = {
    maxDepth: opts.maxDepth ?? 10,
    maxFiles: opts.maxFiles ?? MAX_FILES_PER_SOURCE,
    maxSeconds: opts.maxSeconds ?? MAX_SCAN_SECONDS,
    signal: opts.signal || null,
    onProgress: typeof opts.onProgress === "function" ? opts.onProgress : null,
    isCloud: isCloudPath(folderPath),
    // T2-AA: locate the agent profile root once per scan (marker file first,
    // then dir-shape fallback) so derived/internal subtrees can be excluded.
    profileRoot: deriveProfileRoot(folderPath),
    files: [],
    skipped: [],
    fileStats: new Map(),
    startMs,
    truncated: false,
    timedOut: false,
    cancelled: false,
    found: 0,
  };
  ctx.deadlineHit = () => Date.now() - startMs > ctx.maxSeconds * 1000;
  ctx.abortHit = () => !!ctx.signal?.aborted;

  await walkTree(ctx, folderPath, 0);
  logSkippedSummary(ctx.skipped);
  return {
    files: ctx.files,
    skipped: ctx.skipped,
    fileStats: ctx.fileStats,
    truncated: ctx.truncated,
    timedOut: ctx.timedOut,
    cancelled: ctx.cancelled,
    isCloud: ctx.isCloud,
    elapsedMs: Date.now() - startMs,
  };
}

module.exports = { initCoordinator, runBatch, scanFolder, isCloudPath, getBatchQueueDepth };
