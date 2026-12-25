/**
 * YOY Local Embedder — Child Process (BGE-M3 ONNX Isolation)
 * ─────────────────────────────────────────────────────────────────────────────
 * CRASH-ISOLATION FIX (Aug 2026):
 * BGE-M3 ONNX inference runs in a SEPARATE child process so that a native
 * SIGTRAP crash (BFCArena::Extend memory allocation failure) kills ONLY this
 * child — never the main Electron app.
 *
 * Communication: parent → child via process.send({id, type, ...})
 *                child → parent via process.send({id, ok, data, error})
 *
 * Parent (local-embedder.js) spawns this via child_process.fork().
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

// ── Constants ────────────────────────────────────────────────────────────────

const MODEL_ID = "Xenova/bge-m3";
const BATCH_SIZE = 8; // REDUCED: smaller batches = smaller arena allocation = less SIGTRAP risk
const TEXT_LIMIT = 2000;

// ── ONNX thread cap (2026-12-22) ─────────────────────────────────────────────
// MEASURED on the owner's 10-core Mac: onnxruntime-node receives NO
// intraOpNumThreads today, so it defaults to hardware_concurrency and a single
// bge-m3 embed pegs ALL cores -> the "computer went slow" symptom while the
// lesson backfill runs. Cap it at half the cores (min 1, max 4) so foreground
// work keeps headroom. Tunable without a code change: YOY_EMBED_THREADS=1..cores
const ONNX_THREADS = (() => {
  const cores = (os.cpus() || []).length || 4;
  const override = parseInt(process.env.YOY_EMBED_THREADS || "", 10);
  if (Number.isFinite(override) && override > 0) return Math.min(override, cores);
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
})();
// [FIX 2026-11-07 Brian] 12000 -> 2000. BGE-M3 accepts 8192 tokens; a
// 12000-char CJK turn is ~8000 tokens -> single-item inference took minutes
// on CPU (looked like a deadlock: 4+ min, 0 rows, ONNX Run pegged). The
// stored row is only a ~200-char preview, so long tails add retrieval value
// of ~zero and cost 20-50x throughput. 2000 chars = ~500 tokens = sweet spot.

// Single owner for the SIGTRAP-avoidance truncation contract. embed() and
// embedBatch() each kept an inline copy of the same cap; drift here is what
// produced the 600s+ per-chunk inference (2026-11-07 overnight ABORT).
function _capText(t) {
  return typeof t === "string" ? (t.length > TEXT_LIMIT ? t.substring(0, TEXT_LIMIT) : t) : "";
}

// ── State ────────────────────────────────────────────────────────────────────

let _pipeline = null;
let _pipelinePromise = null;
let _state = "stopped"; // stopped -> loading -> healthy -> crashed
let _embedCount = 0;
let _totalTimeMs = 0;
let _lastError = null;
let _cacheDir = null;
let _purgeRetried = false; // corrupt-cache self-heal: allow exactly one purge-then-redownload

// ── Transformers.js Loader (with crash protection) ───────────────────────────

function _getTransformers() {
  try {
    return require("@huggingface/transformers");
  } catch (e) {
    // If nested onnxruntime-web causes "not a valid backend", remove it and load again
    const nestedWeb = path.join(
      __dirname,
      "..",
      "..",
      "node_modules",
      "@huggingface",
      "transformers",
      "node_modules",
      "onnxruntime-web",
    );
    if (fs.existsSync(nestedWeb)) {
      console.warn("[LocalEmbedder:Child] Removing nested onnxruntime-web (crash fix)...");
      try {
        fs.rmSync(nestedWeb, { recursive: true, force: true });
        return require("@huggingface/transformers");
      } catch (rmErr) {
        console.error("[LocalEmbedder:Child] Failed to remove nested onnxruntime-web:", rmErr.message);
      }
    }
    throw e;
  }
}

// ── Model Loading ────────────────────────────────────────────────────────────

// [Fleet 2026-10-24] Interrupted model downloads leave TRUNCATED .onnx files in
// the transformers.js cache. transformers.js trusts file existence (no integrity
// check), so every later load fails forever with protobuf errors — observed
// fleet-wide on 4 agents (23MB/49MB/354MB truncations of a 569MB file, errors
// daily since Oct 22). Self-heal: on a corrupt-model error, purge the cached
// weights and attempt the load once more (fresh download).
function isCorruptModelError(msg) {
  return /Protobuf parsing failed|invalid protobuf|out of bounds|given file_length|Deserialize tensor/i.test(
    String(msg || ""),
  );
}

function purgeModelWeights(modelCache, modelId) {
  // Remove only cached weight files (onnx/ dir); keep tokenizer/config JSONs.
  const dir = path.join(modelCache, ...String(modelId || "").split("/"), "onnx");
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    console.warn("[LocalEmbedder:Child] 🩹 Purged corrupt model weights: " + dir);
    return true;
  } catch (e) {
    console.error("[LocalEmbedder:Child] Purge failed: " + (e && e.message));
    return false;
  }
}

// [FIX 2026-10-28] ONNX model integrity gate.
// Symptom fixed: "Init failed: Load model from ...model_quantized.onnx failed:
// Protobuf parsing failed" repeating forever (139x/day), embeddings dead until a
// human deleted the file by hand. transformers.js caches a TRUNCATED download and
// happily retries it on every spawn. We now validate the file BEFORE loading,
// quarantine it when corrupt, and let transformers re-download a clean copy.
const ONNX_MIN_BYTES = 50 * 1024 * 1024; // bge-m3 q8 is ~570MB; <50MB == truncated

function _onnxModelPath(modelCache) {
  return path.join(modelCache, "Xenova", "bge-m3", "onnx", "model_quantized.onnx");
}

function _quarantineModel(modelCache, why) {
  const p = _onnxModelPath(modelCache);
  const dest = `${p}.corrupt-${Date.now()}`;
  try {
    fs.renameSync(p, dest);
    console.error(`[LocalEmbedder:Child] quarantined corrupt model (${why}) -> ${dest}`);
    return dest;
  } catch (e) {
    // best-effort recovery: rename failed, try plain delete so the next spawn
    // re-downloads instead of looping on the corrupt file forever.
    let deleted = true;
    try {
      fs.unlinkSync(p);
    } catch (unlinkErr) {
      deleted = false;
      console.warn(
        `[LocalEmbedder:Child] unlink fallback also failed (${(unlinkErr && unlinkErr.code) || (unlinkErr && unlinkErr.message) || "unknown"}) - corrupt model still on disk`,
      );
    }
    console.error(
      `[LocalEmbedder:Child] could not move corrupt model (${e.message}) - ${deleted ? "deleted instead" : "STILL ON DISK (both quarantine and delete failed)"}`,
    );
    return null;
  }
}

function _ensureModelIntegrity(modelCache) {
  const p = _onnxModelPath(modelCache);
  let st;
  try {
    st = fs.statSync(p);
  } catch (e) {
    if (e && e.code === "ENOENT") return { ok: true, reason: "absent" };
    // Bible §5: non-ENOENT stat failures (EACCES etc.) previously masqueraded
    // as "absent" — silently steering the loader into a fresh 570MB download.
    // Fail-open unchanged; now they answer with the real reason.
    console.warn("[LocalEmbedder:Child] model stat failed (" + (e.code || "unknown") + "): " + e.message);
    return { ok: true, reason: "statFailed:" + (e.code || "unknown") };
  }
  let why = null;
  if (st.size < ONNX_MIN_BYTES) {
    why = `truncated ${st.size}B`;
  } else {
    try {
      const fd = fs.openSync(p, "r");
      const head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
      fs.closeSync(fd);
      // Minimal ONNX ModelProto sanity: field 1 (ir_version, varint) => tag byte 0x08
      if (head[0] !== 0x08) why = `bad protobuf header 0x${head[0].toString(16)}`;
    } catch (e) {
      console.warn("[LocalEmbedder:Child] model header check failed: " + e.message);
      why = `unreadable: ${e.message}`;
    }
  }
  if (!why) return { ok: true };
  const moved = _quarantineModel(modelCache, why);
  return { ok: false, reason: why, quarantined: moved };
}
async function _loadPipeline() {
  if (_pipeline) return _pipeline;
  if (_pipelinePromise) return _pipelinePromise;

  _pipelinePromise = (async () => {
    console.log("[LocalEmbedder:Child] Loading BGE-M3 model...");

    const transformers = _getTransformers();
    transformers.env.backends.onnx.wasm.proxy = false;
    // [2026-12-22] Cap inference threads (see ONNX_THREADS). Node uses
    // onnxruntime-node and honours session_options below; this covers the wasm
    // backend if it is ever selected. Both read the same capped value.
    try {
      transformers.env.backends.onnx.wasm.numThreads = ONNX_THREADS;
    } catch (threadErr) {
      console.warn(
        "[LocalEmbedder:Child] wasm numThreads not applied (" +
          (threadErr && threadErr.message ? threadErr.message : "unknown") +
          ") — Node path still capped via session_options",
      );
    }

    // Wave A fix: avoid dual-cache bomb. If caller passed a dir that
    // already ends in "models" (or IS the model cache root), use as-is.
    // Prevents accidental "models/models/Xenova" duplicate downloads.
    let modelCache;
    if (_cacheDir) {
      const norm = String(_cacheDir).replace(/\/+$/, "");
      modelCache = /models$/.test(norm) ? norm : path.join(norm, "models");
    } else {
      modelCache = path.join(os.homedir(), ".cache", "yoy-models");
    }

    if (!fs.existsSync(modelCache)) {
      fs.mkdirSync(modelCache, { recursive: true });
    }
    transformers.env.cacheDir = modelCache;

    // [FIX 2026-10-28] Fail fast on a corrupt cached model instead of looping on
    // "Protobuf parsing failed" every spawn. Quarantines + allows clean re-download.
    _ensureModelIntegrity(modelCache);

    // [FIX 2026-11-07 Brian] OFFLINE-FIRST when the model is already on disk.
    // Root cause of the "empty spin" hang (child 4GB RAM / 340% CPU, rows frozen):
    // transformers.js v3 with allowRemoteModels=true re-validates EVERY model file
    // over HTTPS even when it is fully cached. HuggingFace xet serves a chunked
    // response with no content-length ("Unable to determine content-length from
    // response headers. Will expand buffer when needed.") and that fetch never
    // completes -> pipeline() never resolves -> every embedBatch hangs forever.
    // Measured on this machine: 0.7s fully offline vs infinite while online.
    // Only go offline when config + tokenizer + the quantized ONNX are
    // present (a fresh install, or one just quarantined above, still downloads).
    {
      const modelDir = path.join(modelCache, ...MODEL_ID.split("/"));
      const hasLocalModel =
        fs.existsSync(path.join(modelDir, "config.json")) &&
        fs.existsSync(path.join(modelDir, "tokenizer.json")) &&
        fs.existsSync(_onnxModelPath(modelCache));
      if (hasLocalModel) {
        transformers.env.allowRemoteModels = false;
        console.log("[LocalEmbedder:Child] offline mode: model fully cached, remote access disabled");
      }
    }

    // [W3c 2026-10-22] `quantized: true` is a NO-OP on @huggingface/transformers
    // v3 (installed: 3.8.1). v3 replaced it with `dtype`, and when dtype is
    // omitted it silently defaults to fp32 — which for Xenova/bge-m3 means a
    // ~2.2GB `model.onnx` + external `model.onnx_data` download instead of the
    // already-present 570MB `model_quantized.onnx`. A slow or interrupted
    // download then leaves a TRUNCATED model.onnx_data on disk and EVERY embed()
    // returns null forever:
    //   "Deserialize tensor encoder.layer.23.intermediate.dense.bias failed …
    //    offset 1058832384 … given file_length: 130553782 are out of bounds"
    // That is the real reason dci_lessons sat at 6 rows / dci_conversations at 0.
    // Pin dtype explicitly so the local quantized file is always the one loaded.
    const makePipeline = () =>
      transformers.pipeline("feature-extraction", MODEL_ID, {
        dtype: "q8",
        // [2026-12-22] Forwarded verbatim to InferenceSession.create
        // (onnxruntime-node): cap intra-op threads, single inter-op thread.
        session_options: {
          intraOpNumThreads: ONNX_THREADS,
          interOpNumThreads: 1,
        },
        progress_callback: (data) => {
          if (data.status === "done") {
            console.log("[LocalEmbedder:Child] ✅ Model loaded: " + MODEL_ID);
          }
        },
      });

    let pipeline;
    try {
      pipeline = await makePipeline();
    } catch (e) {
      if (!_purgeRetried && isCorruptModelError(e && e.message)) {
        _purgeRetried = true; // one-shot: never loop downloads
        console.warn(
          "[LocalEmbedder:Child] Corrupt model cache (interrupted download?) — self-healing via fresh download...",
        );
        if (purgeModelWeights(modelCache, MODEL_ID)) {
          pipeline = await makePipeline();
        } else {
          throw e;
        }
      } else {
        throw e;
      }
    }

    _pipeline = pipeline;
    _state = "healthy";
    console.log("[LocalEmbedder:Child] ✅ BGE-M3 pipeline ready (1024D)");
    return pipeline;
  })();

  try {
    return await _pipelinePromise;
  } finally {
    _pipelinePromise = null;
  }
}

// ── Embedding (Core) ─────────────────────────────────────────────────────────

// Single owner for the pipeline-call + tensor-dispose contract (FIX
// 2026-11-07 Brian). ONNX output buffers are NEVER garbage collected — every
// inference path must dispose in finally or the arena exhausts after ~300-400
// embeds and the next inference hangs forever with 0% CPU (OOM-stall). This
// contract used to live as two separate inline copies (embed + embedBatch);
// one drift = a permanent leak.
async function _infer(input) {
  const pipeline = await _loadPipeline();
  let output = null;
  try {
    output = await pipeline(input, {
      pooling: "mean",
      normalize: true,
    });
    return Array.from(output.data);
  } finally {
    if (output && typeof output.dispose === "function") output.dispose();
  }
}

async function embed(text) {
  if (!text || typeof text !== "string") return null;

  // Truncate aggressively to keep MatMul tensor sizes small (SIGTRAP avoidance)
  const truncated = _capText(text);

  try {
    const t0 = Date.now();
    const vector = await _infer(truncated);
    _embedCount++;
    _totalTimeMs += Date.now() - t0;
    return vector;
  } catch (e) {
    _lastError = e;
    _state = "crashed";
    console.error("[LocalEmbedder:Child] Embed error:", e.message);
    return null;
  }
}

async function embedBatch(texts, onProgress) {
  if (!texts || !Array.isArray(texts) || texts.length === 0) return [];

  const results = new Array(texts.length);
  // [FIX 2026-11-07 Brian] Truncate per-text to TEXT_LIMIT — raw turns fed
  // BGE-M3 huge MatMul tensors = 600s+ inference per chunk = watchdog timeout
  // loop (overnight ABORT root cause). Same contract as embed() via _capText.
  const capped = texts.map(_capText);
  const batches = [];
  for (let i = 0; i < capped.length; i += BATCH_SIZE) {
    batches.push(capped.slice(i, i + BATCH_SIZE));
  }

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    try {
      // data is a flat array: [batch_size, 1024]
      const data = await _infer(batch);
      const dims = 1024;
      for (let i = 0; i < batch.length; i++) {
        const start = i * dims;
        results[b * BATCH_SIZE + i] = data.slice(start, start + dims);
      }
      _embedCount += batch.length;
    } catch (e) {
      _lastError = e;
      console.error("[LocalEmbedder:Child] Batch embed error:", e.message);
      // Fill failed batch with nulls
      for (let i = 0; i < batch.length; i++) {
        results[b * BATCH_SIZE + i] = null;
      }
    }
    if (onProgress) onProgress(Math.min((b + 1) * BATCH_SIZE, texts.length), texts.length);
  }

  return results;
}

// Single owner for both load-bearing teardown exits (shutdown, orphan disconnect):
// a throw is swallowed on both paths, so this must stay an exit; rawDebug trail survives.
function _exitChild(why) {
  try {
    console.log("[LocalEmbedder:Child] exiting (" + why + ")");
  } catch (_) {
    // best-effort trail: stdio may already be torn down mid-disconnect — rawDebug survives (cleanup)
    process._rawDebug("[LocalEmbedder:Child] exit trail lost (" + why + ")");
  }
  process.exit(0); // load-bearing: must stay an exit, not a throw
}

// ── IPC Message Handling ─────────────────────────────────────────────────────

// Serialize parent requests. ONNX inference is intentionally serial; allowing
// async message handlers to overlap defeats the memory-safety contract.
let _ipcQueue = Promise.resolve();

process.on("message", (msg) => {
  _ipcQueue = _ipcQueue
    .then(() => _handleMessage(msg))
    .catch((e) => {
      console.error("[LocalEmbedder:Child] Message queue error:", e.message);
    });
});

async function _handleMessage(msg) {
  if (!msg || !msg.type) return;

  try {
    switch (msg.type) {
      case "init": {
        _cacheDir = msg.cacheDir || null;
        _state = "loading";
        try {
          await _loadPipeline();
          process.send({ id: msg.id, ok: true, data: { state: _state } });
        } catch (e) {
          _state = "crashed";
          console.error("[LocalEmbedder:Child] Init failed: " + (e && e.message));
          process.send({ id: msg.id, ok: false, error: e.message });
        }
        break;
      }
      case "embed": {
        const vector = await embed(msg.text);
        process.send({ id: msg.id, ok: vector !== null, data: vector, error: _lastError?.message || null });
        break;
      }
      case "embedBatch":
      case "embedBatchFast": {
        // embedBatchFast was a verbatim duplicate of embedBatch — one owner now.
        const vectors = await embedBatch(msg.texts, null);
        process.send({ id: msg.id, ok: true, data: vectors });
        break;
      }
      case "getStats": {
        const avgMs = _embedCount > 0 ? (_totalTimeMs / _embedCount).toFixed(1) : 0;
        process.send({
          id: msg.id,
          ok: true,
          data: {
            state: _state,
            provider: "local",
            model: MODEL_ID,
            dims: 1024,
            embedCount: _embedCount,
            avgMsPerEmbed: avgMs,
            lastError: _lastError?.message || null,
            pipelineLoaded: !!_pipeline,
            batchSize: BATCH_SIZE,
            memorySafe: true,
          },
        });
        break;
      }
      case "getDims": {
        process.send({ id: msg.id, ok: true, data: 1024 });
        break;
      }
      case "shutdown":
        _exitChild("shutdown");
        break;
      default:
        process.send({ id: msg.id, ok: false, error: "Unknown message type: " + msg.type });
    }
  } catch (e) {
    console.error("[LocalEmbedder:Child] Message handler error:", e.message);
    process.send({ id: msg.id, ok: false, error: e.message });
  }
}

// Uncaught errors should be logged, not crash silently
process.on("uncaughtException", (e) => {
  console.error("[LocalEmbedder:Child] Uncaught:", e.message);
  process.send({ id: "uncaught", ok: false, error: e.message });
});

// Orphan reaper (AME 2026-10-19): if the parent dies for ANY reason — including
// SIGKILL, which cannot be trapped — the IPC channel closes and "disconnect"
// fires here. Without this the ONNX child lives on forever holding ~150MB RAM
// and ~43% CPU (observed: 10 leaked children = 1.5GB + saturated CPU).
process.on("disconnect", () => {
  _exitChild("parent-disconnect");
});

// Tell parent we're alive
process.send({ id: "ready", ok: true, data: { pid: process.pid } });

module.exports = { isCorruptModelError, purgeModelWeights };
