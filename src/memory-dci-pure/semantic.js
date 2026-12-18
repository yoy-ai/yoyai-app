/**
 * DCI Semantic Index — Direct LanceDB + OpenAI Embeddings
 *
 * ARCHITECTURE:
 * - LanceDB stores embeddings of FULL conversation turns (not fragments)
 * - Each record: { vector, sessionId, date, turnIndex, preview }
 * - Search returns { session_id, date, preview, score } — SAME format as grep
 * - The LLM ALWAYS uses memory_read for full context — never gets raw chunks
 * - LanceDB is just an INDEX — JSONL files are the source of truth
 * - If LanceDB/embeddings crash → grep still works (graceful degradation)
 * - LanceDB can be fully rebuilt from JSONL files at any time
 *
 * BULLET-PROOF EMBEDDING PIPELINE (v4):
 * - saveConversation → adds to in-memory buffer (instant, 0 API calls)
 * - Background worker drains buffer 1-at-a-time with 500ms delay
 * - Circuit breaker: 5 consecutive failures → pause + log (no death spiral)
 * - flush() method: wait for buffer to drain (for benchmarks)
 * - maxQueueSize: 500 items (prevents memory exhaustion)
 *
 * LOCAL ONLY MODE:
 * - Uses @lancedb/lancedb directly
 * - BGE-M3 local embedder (1024D, multilingual, FREE — no API key)
 * - If local embedder fails → grep fallback (no cloud API)
 *
 * MULTILINGUAL:
 * - Multi-provider embeddings (1024D) understands 100+ languages
 * - Chinese query matches English corpus and vice versa
 */

const { Logger } = require("./logger");
const v8 = require("v8");
const { attachSemanticBackfill } = require("./semantic-backfill-methods.js");
const { attachSemanticCore } = require("./semantic-core-methods.js");
// [T2-AM] single owner of LanceDB compaction + version retention (daily schedule)
const { attachSemanticOptimize, startOptimizeSchedule, stopOptimizeSchedule } = require("./semantic-optimize.js");
const {
  EMBEDDING_DIM,
  EMBEDDING_MODEL,
  EMBED_DELAY_MS,
  MAX_QUEUE_SIZE,
  CIRCUIT_BREAKER_THRESHOLD,
  CIRCUIT_BREAKER_COOLDOWN_MS,
} = require("./semantic-consts.js");

// ─── RAM Governor (Wave A): embed queue pauses under memory pressure ───
// Pause: heap usage above this % → stop draining (buffer waits, no data loss)
// Resume: heap falls back below this % → drain resumes automatically
const RAM_PAUSE_PCT = Number(process.env.YOY_SEMANTIC_RAM_PAUSE || 75);
const RAM_RESUME_PCT = Number(process.env.YOY_SEMANTIC_RAM_RESUME || 55);
const RAM_CHECK_INTERVAL_MS = 2000;
// [P3-126 2026-10-31] Diagnostic heartbeat: heap growth is logged at INFO so
// an OOM crash (Fay: FATAL CALL_AND_RETRY_LAST at 3.9GB, every ~30min) leaves a
// ramp trace instead of dying silently. INFO, not debug — the DCI logger drops
// debug in production (that is why the governor was invisible for months).
const RAM_HEARTBEAT_TICKS = Math.max(1, Math.round(300000 / RAM_CHECK_INTERVAL_MS));
const RAM_JUMP_PCT = 5; // ...or as soon as the heap grows 5 points
let _ramPaused = false;
let _ramCheckTimer = null;
// [AME W1110-A19] Owner/log MUST be rebindable module state, never closed over.
// A module-level 2s timer that captures `owner` in its closure retains the
// FIRST DCISemantic instance forever — even after that instance is dead.
let _ramOwner = null;
let _ramLog = null;
let _heapLimitBytes = 0; // cached — heap_size_limit is constant for the process
let _heapPctWarned = false; // [T2-AX] one-shot trail — this catch sits on a 2s tick, never spam
let _ramTicks = 0;
let _lastHeartbeatPct = -1;

/**
 * Pure heap-percentage math (unit-tested).
 *
 * [P3-126 2026-10-31] The previous implementation divided by a phantom
 * `heapLimit` field that Node does NOT expose (memoryUsage() returns
 * {rss, heapTotal, heapUsed, external, arrayBuffers}). The division produced
 * NaN, which silently failed every comparison, so the RAM governor NEVER
 * paused the embed drain and logged `heapPct: null` in every queue status.
 * Real limit comes from v8.getHeapStatistics().heap_size_limit.
 */
function computeHeapPct(usedBytes, limitBytes, rssBytes, totalMemBytes) {
  if (Number.isFinite(usedBytes) && Number.isFinite(limitBytes) && limitBytes > 0) {
    const pct = Math.round((usedBytes / limitBytes) * 100);
    if (Number.isFinite(pct)) return Math.max(0, pct);
  }
  // Fall back to RSS vs physical RAM when the V8 limit is unavailable
  if (Number.isFinite(rssBytes) && Number.isFinite(totalMemBytes) && totalMemBytes > 0) {
    const pct = Math.round((rssBytes / totalMemBytes) * 100);
    if (Number.isFinite(pct)) return Math.max(0, pct);
  }
  return 0;
}

/**
 * Pure governor state machine (unit-tested).
 * @returns {"pause"|"resume"|"none"}
 */
function governorAction(pct, paused, pausePct, resumePct) {
  if (!Number.isFinite(pct)) return "none";
  if (!paused && pct >= pausePct) return "pause";
  if (paused && pct <= resumePct) return "resume";
  return "none";
}

function _heapLimit() {
  if (_heapLimitBytes > 0) return _heapLimitBytes;
  try {
    const limit = v8.getHeapStatistics().heap_size_limit;
    if (Number.isFinite(limit) && limit > 0) _heapLimitBytes = limit;
  } catch (e) {
    // Logged, never swallowed: caller falls back to RSS vs physical RAM
    console.warn("[DCI:Semantic] v8.getHeapStatistics() unavailable — using RSS fallback:", e && e.message);
  }
  return _heapLimitBytes;
}

function _heapUsedPct() {
  try {
    const mu = process.memoryUsage();
    return computeHeapPct(mu.heapUsed, _heapLimit(), mu.rss, require("os").totalmem());
  } catch (e) {
    // [T2-AX 2026-11-15] Silence here BLINDS the RAM governor: 0% reads as
    // "no pressure", so the embed queue never pauses while the heap climbs to
    // the OOM Fay hit at 3.9GB. Bounded trail — one warn per process.
    if (!_heapPctWarned) {
      _heapPctWarned = true;
      console.warn(
        "[DCI:Semantic] memoryUsage() failed — heap % reported 0, RAM governor BLIND:",
        (e && e.message) || e,
      );
    }
    return 0;
  }
}

function _startRamGovernor(log, owner) {
  // [AME W1110-A19] Rebind owner/log BEFORE the handle guard. A bare `return`
  // here would keep logging through the previous owner's closure after a
  // hot-restart / re-init, and would retain the dead instance. Returns true
  // only when a new interval was actually armed (settle-once semantics).
  _ramOwner = owner || null;
  _ramLog = log || null;
  if (_ramCheckTimer) return false;
  _ramCheckTimer = setInterval(() => {
    const log = _ramLog;
    const owner = _ramOwner;
    if (!log) return; // teardown raced a queued tick — exit quietly
    const pct = _heapUsedPct();
    const action = governorAction(pct, _ramPaused, RAM_PAUSE_PCT, RAM_RESUME_PCT);

    // Heartbeat — guaranteed every 5 min, or as soon as heap grows ≥5 points
    _ramTicks++;
    const grew = _lastHeartbeatPct >= 0 && pct - _lastHeartbeatPct >= RAM_JUMP_PCT;
    const due = _lastHeartbeatPct < 0 || _ramTicks % RAM_HEARTBEAT_TICKS === 0 || grew;
    if (due || pct >= RAM_PAUSE_PCT) {
      _lastHeartbeatPct = pct;
      const limitMb = Math.round(_heapLimit() / 1048576);
      const line =
        "RAM governor: heap " +
        pct +
        "% (" +
        Math.round(process.memoryUsage().heapUsed / 1048576) +
        "MB / " +
        (limitMb || "?") +
        "MB) | embed buffer " +
        (owner && owner._embedBuffer ? owner._embedBuffer.length : 0) +
        " | paused=" +
        _ramPaused;
      if (pct >= RAM_PAUSE_PCT) log.warn(line);
      else log.info(line);
    }

    if (action === "pause") {
      _ramPaused = true;
      log.warn(
        "RAM governor: PAUSED embedding drain (heap " +
          pct +
          "% ≥ " +
          RAM_PAUSE_PCT +
          "%) — buffer holds " +
          "items, no data loss",
      );
    } else if (action === "resume") {
      _ramPaused = false;
      log.info("RAM governor: RESUMED embedding drain (heap " + pct + "% ≤ " + RAM_RESUME_PCT + "%)");
    }
  }, RAM_CHECK_INTERVAL_MS);
  if (_ramCheckTimer.unref) _ramCheckTimer.unref();
  return true;
}

/**
 * [AME W1110-A19] Settle-once teardown for the module-level RAM governor.
 *
 * Before this existed the governor had NO release path at all: `_ramCheckTimer`
 * is module-scoped, so no caller could clear it, and the closure pinned its
 * owner. Hot-restart / test-harness / relay-disposal cycles therefore leaked
 * one 2s timer per process for the process lifetime.
 *
 * Returns true only when a live handle was actually released — safe to call
 * unconditionally from a dispose path (the 2nd call is a clean no-op).
 */
function stopRamGovernor() {
  let released = false;
  if (_ramCheckTimer) {
    clearInterval(_ramCheckTimer);
    _ramCheckTimer = null;
    released = true;
  }
  // Always reset derived state: a pause flag inherited from a dead owner would
  // silently suppress the NEXT instance's embedding drain.
  _ramOwner = null;
  _ramLog = null;
  _ramPaused = false;
  _ramTicks = 0;
  _lastHeartbeatPct = -1;
  return released;
}

/** Read-only introspection for pin tests / diagnostics. */
function _ramGovernorState() {
  return {
    armed: !!_ramCheckTimer,
    owner: _ramOwner,
    paused: _ramPaused,
    ticks: _ramTicks,
    heartbeatPct: _lastHeartbeatPct,
  };
}

class DCISemantic {
  constructor() {
    this._log = new Logger("DCI:Semantic");
    this._db = null;
    this._table = null;
    this._vectorsPath = null;
    this._corpusDir = null; // Corpus directory for auto-rebuild
    this._needsRebuild = false; // Flag for dimension migration
    this._migrationRefused = false; // Destructive migration was refused — data preserved
    this._migrationRefusedReason = null;
    this._apiKey = null; // API key (cheapest provider — Zero Vendor Lock)
    this._ready = false;
    this._initPromise = null;

    // ─── Bullet-proof buffer queue ───────────────────────────────────
    this._embedBuffer = []; // Pending embedding items
    this._embedActive = 0; // Currently processing
    this._embedProcessing = false; // Worker running flag
    this._consecutiveFailures = 0; // Circuit breaker counter
    this._circuitOpen = false; // Circuit breaker state
    this._circuitResetAt = 0; // When to try again after tripping
    this._totalEmbedded = 0; // Lifetime counter
    this._totalFailed = 0; // Lifetime counter
    this._statsWarned = false; // getStats countRows warn-once trail
    // (Cloud EmbeddingService removed — local BGE-M3 only)
  }

  /**
   * Initialize LanceDB connection and ensure table exists.
   * Idempotent — safe to call multiple times.
   */
  async init(opts = {}) {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInit(opts);
    _startRamGovernor(this._log, this);
    startOptimizeSchedule(this._log, this); // [T2-AM] daily compaction + version pruning
    return this._initPromise;
  }

  /**
   * [AME W1110-A19] Release this instance's module-level RAM governor.
   * Idempotent — returns false when nothing was armed.
   */
  dispose() {
    this._ready = false;
    this._initPromise = null;
    stopOptimizeSchedule(); // [T2-AM] release the module-level optimize timer
    return stopRamGovernor();
  }

  setApiKey(key) {
    this._apiKey = key;
    // If we migrated dimensions, now we can rebuild (API key just became available)
    if (this._needsRebuildAfterMigration) {
      this._needsRebuildAfterMigration = false;
      this._log.info("API key available — starting deferred corpus rebuild after migration...");
      _rebuildFromCorpusDeferred(this).catch((e) => {
        this._log.warn("Deferred rebuild failed: " + e.message);
      });
    }
    this._log.info("API key set — embeddings active");
  }

  setEmbeddingConfig(opts = {}) {
    if (opts.apiKey) this._apiKey = opts.apiKey;
    if (opts.endpoint) this._embedEndpoint = opts.endpoint;
    if (opts.model) this._embedModel = opts.model;
    if (opts.dimensions) {
      this._embedDims = opts.dimensions;
      this._log.info("Embedding dims set: " + opts.dimensions);
    }
    this._log.info(
      "Embedding config updated — endpoint=" + (opts.endpoint || "default") + " model=" + (opts.model || "default"),
    );
  }

  isReady() {
    // IMPORTANT: coerce to boolean. The final && operand (global.localEmbedder?.isReady())
    // can be `undefined` when embedder isn't loaded — which would make the WHOLE
    // expression undefined (not false), breaking callers checking `modelReady !== undefined`.
    return !!(this._ready && this._table !== null && global.localEmbedder?.isReady());
  }

  /**
   * [W5 2026-11-03] Is the LanceDB table handle open?
   *
   * Deliberately independent of the embedder child state — same reasoning as
   * _writeReady() below. Callers that need to wait for the index to finish
   * opening (e.g. the empty-table self-heal on a fresh boot) must poll THIS,
   * not isReady(): a spun-down embedder would make isReady() false while the
   * index is perfectly usable, and the caller would wait forever.
   */
  isIndexOpen() {
    return this._table !== null;
  }

  // Contract alias — memory-recall-service.js:105 and memory-keeper.js:398
  // check semanticSearch.modelReady (legacy property name). Mirror isReady().
  get modelReady() {
    return this.isReady();
  }

  /**
   * [W3a 2026-10-22] WRITE-side readiness — deliberately does NOT depend on the
   * embedder's current state.
   *
   * WHY (measured, not theoretical): `local-embedder` spins its child down after
   * IDLE_SPIN_DOWN_MS to free ~1.3GB and sets _state="stopped", so isReady()
   * becomes false while everything is actually fine — embed() lazily restarts
   * the child on demand (_ensureRunning). Every write path gated on isReady()
   * therefore threw work away silently the moment the machine went idle:
   *   dci_conversations = 0 rows, dci_lessons = 6 rows, 3,476 lessons on disk.
   * A dropped lesson embed is PERMANENT — there is no retry queue. Wake the
   * model instead: a lesson is worth 1.3GB for two seconds.
   */
  _writeReady() {
    return !!(this._ready && this._table !== null);
  }

  // ─── BUFFER QUEUE (bullet-proof) ─────────────────────────────────────
  //
  // saveConversation → embedAndStore() → adds to buffer (0ms, 0 API calls)
  // Background worker → drains buffer 1-at-a-time with delay
  // Circuit breaker → trips after 5 failures, pauses for 30s
  //

  /**
   * Add a conversation turn to the embedding buffer.
   * NON-BLOCKING — returns immediately. Background worker handles the rest.
   */
  embedAndStore(sessionId, date, turnIndex, userText, assistantText) {
    // Guard: don't queue if the index is not open. NOT isReady() — see _writeReady().
    if (!this._writeReady()) return;

    // Guard: circuit breaker
    if (this._circuitOpen) {
      if (Date.now() < this._circuitResetAt) {
        return; // Still in cooldown — silently skip
      }
      // Cooldown over — try again
      this._circuitOpen = false;
      this._consecutiveFailures = 0;
      this._log.info("Circuit breaker reset — resuming embeddings");
    }

    // Guard: queue full → signal backpressure (Wave A: NO data loss)
    // The drain worker pauses; buffer waits. Caller keeps producing —
    // LanceDB writes are the bottleneck, not this array push.
    if (this._embedBuffer.length >= MAX_QUEUE_SIZE) {
      this._log.warn(
        "Embed buffer full (" + MAX_QUEUE_SIZE + ") — backpressure: new turn kept in JSONL, embedding deferred",
      );
      // Do NOT push (would exceed memory budget) — the turn is already
      // persisted in corpus JSONL by the caller, so nothing is lost.
      // Worker will catch up when buffer drains below watermark.
      return;
    }

    const fullText = (userText + "\n" + assistantText).trim();
    if (!fullText || fullText.length < 5) return;

    // Add to buffer — background worker will process
    this._embedBuffer.push({
      sessionId,
      date,
      turnIndex,
      fullText,
      preview: this._makePreview(userText, assistantText),
    });

    // Start worker if not running
    this._drainBuffer();
  }

  /**
   * Background worker — drains the embedding buffer one-at-a-time.
   * Circuit breaker protects against death spirals.
   * @private
   */
  async _drainBuffer() {
    if (this._embedProcessing) return; // Already running
    if (!this._writeReady()) return; // see _writeReady() — idle embedder must not block the drain

    this._embedProcessing = true;

    while (this._embedBuffer.length > 0 && !this._circuitOpen && !_ramPaused) {
      const item = this._embedBuffer.shift();

      try {
        const vector = await this._embed(item.fullText);

        if (vector && vector.length > 0) {
          const lancedb = require("@lancedb/lancedb");
          const arrowTable = lancedb.makeArrowTable([
            {
              vector,
              sessionId: item.sessionId,
              date: item.date,
              turnIndex: item.turnIndex,
              preview: item.preview,
            },
          ]);
          await this._table.add(arrowTable);
          this._totalEmbedded++;
          this._consecutiveFailures = 0; // Reset on success
        } else {
          // [P1-7 2026-10-25] embed() returns null on failure (it does NOT throw).
          // The old loop never counted nulls, so a dead embedder was invisible to
          // the circuit breaker and items drained away one per 500ms forever.
          this._totalFailed++;
          this._consecutiveFailures++;
          this._log.debug(
            "Embed returned null (" +
              this._consecutiveFailures +
              "/" +
              CIRCUIT_BREAKER_THRESHOLD +
              ") — corpus JSONL remains authoritative",
          );
          if (this._consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
            this._circuitOpen = true;
            this._circuitResetAt = Date.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
            this._log.warn(
              "Circuit breaker TRIPPED (null embeds) — " +
                this._consecutiveFailures +
                " consecutive failures. Pausing for " +
                CIRCUIT_BREAKER_COOLDOWN_MS / 1000 +
                "s. " +
                "Buffer: " +
                this._embedBuffer.length +
                " pending. Grep still works.",
            );
            break;
          }
        }
      } catch (err) {
        this._totalFailed++;
        this._consecutiveFailures++;

        this._log.debug(
          "Embed failed (" + this._consecutiveFailures + "/" + CIRCUIT_BREAKER_THRESHOLD + "): " + err.message,
        );

        // Circuit breaker check
        if (this._consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
          this._circuitOpen = true;
          this._circuitResetAt = Date.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
          this._log.warn(
            "Circuit breaker TRIPPED — " +
              this._consecutiveFailures +
              " consecutive failures. Pausing for " +
              CIRCUIT_BREAKER_COOLDOWN_MS / 1000 +
              "s. " +
              "Buffer: " +
              this._embedBuffer.length +
              " pending. Grep still works.",
          );
          // Wave A: PRESERVE buffer — turns are already in JSONL corpus,
          // so keep them queued. After cooldown the worker resumes and
          // catches up. Grep fallback covers queries meanwhile.
          this._log.info("Buffer preserved (" + this._embedBuffer.length + " items) — will resume after cooldown");
          break;
        }
      }

      // Rate limit: wait between each embedding call
      if (this._embedBuffer.length > 0) {
        await new Promise((r) => setTimeout(r, EMBED_DELAY_MS));
      }
    }

    this._embedProcessing = false;
  }

  /**
   * Wait for all pending embeddings to finish processing.
   * Used by benchmarks after batch ingest.
   * @param {number} timeoutMs - Max wait time (default: 120s)
   * @returns {Promise<{drained: boolean, remaining: number, embedded: number, failed: number}>}
   */
  async flush(timeoutMs = 120000) {
    const start = Date.now();

    while (this._embedBuffer.length > 0 && this._embedProcessing) {
      if (Date.now() - start > timeoutMs) {
        this._log.warn(
          "Flush timed out after " + timeoutMs / 1000 + "s — " + this._embedBuffer.length + " items remaining",
        );
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    return {
      drained: this._embedBuffer.length === 0,
      remaining: this._embedBuffer.length,
      embedded: this._totalEmbedded,
      failed: this._totalFailed,
    };
  }

  /**
   * Get current queue status for monitoring.
   */
  getQueueStatus() {
    return {
      pending: this._embedBuffer.length,
      processing: this._embedProcessing,
      circuitOpen: this._circuitOpen,
      totalEmbedded: this._totalEmbedded,
      totalFailed: this._totalFailed,
      consecutiveFailures: this._consecutiveFailures,
      model: EMBEDDING_MODEL,
      dimensions: this._embedDims || EMBEDDING_DIM,
      ready: this.isReady(),
      ramPaused: _ramPaused,
      heapPct: _heapUsedPct(),
    };
  }

  // ─── Local BGE-M3 Only ─────────────────────────────────────────────

  /**
   * Get embedding vector from local BGE-M3 model.
   * LOCAL ONLY — no cloud API calls, no API key required.
   * If local embedder is unavailable, rejects → caller degrades to grep.
   * @private
   */
  _embed(text) {
    // [W3b 2026-10-22] Do NOT gate on isReady(). `local-embedder` spins its child
    // down after IDLE_SPIN_DOWN_MS (frees ~1.3GB, _state becomes "stopped") and
    // embed() lazily restarts it via _ensureRunning(). Gating here rejected EVERY
    // call while the machine was idle, so W3a's _writeReady() guard only fixed the
    // door — the actual embedding call still refused, and a dropped embed is
    // PERMANENT (there is no retry queue). Wake the child instead: embed() returns
    // null on genuine failure, which every caller already handles.
    const localEmbedder = global.localEmbedder;
    if (!localEmbedder || typeof localEmbedder.embed !== "function") {
      return Promise.reject(new Error("Local embedder unavailable — grep fallback"));
    }
    return localEmbedder.embed(text);
  }

  // ─── [P1-b] Lessons vector index ─────────────────────────────────────
  //
  // Lessons live in dci/learning/*.md — until P1-b they were ONLY recallable
  // by keyword overlap (context.js Phase B) or filename hints. Now each lesson
  // gets embedded at write time → semantic recall by MEANING.
  // Graceful degradation: if this table/embedder fails, keyword path still works.

  /**
   * Embed one lesson into the dci_lessons table (fire-and-forget safe).
   * Dedup: replaces any existing row with the same lessonKey first.
   * @param {string} lessonKey  - stable key (e.g. "lesson_1787460026305")
   * @param {string} title      - human title
   * @param {string} content    - full markdown body
   * @param {string[]} [tags]   - optional tags
   */
  async embedLesson(lessonKey, title, content, tags = []) {
    if (!this._lessonTable || !this._writeReady()) return false;
    const text = (title + "\n" + content).trim();
    if (!text || text.length < 30) return false; // same quality gate as injection filter
    try {
      const vector = await this._embed(text);
      if (!vector || vector.length === 0) return false;
      const lancedb = require("@lancedb/lancedb");
      // Dedup — remove old version of the same lesson
      await this._lessonTable.delete("lessonKey = '" + String(lessonKey).replace(/'/g, "''") + "'");
      const arrowTable = lancedb.makeArrowTable([
        {
          vector,
          lessonKey: String(lessonKey),
          date: new Date().toISOString().slice(0, 10),
          title: String(title || lessonKey).slice(0, 120),
          tags: JSON.stringify(tags || []),
          preview: text.slice(0, 160).replace(/\n/g, " "),
        },
      ]);
      await this._lessonTable.add(arrowTable);
      this._log.debug("Lesson embedded: " + lessonKey);
      return true;
    } catch (err) {
      // [2026-11-04] Keep the reason: the backfill loop must tell an EMBEDDER
      // failure (abort the run) from a POISON ITEM (quarantine it, keep going).
      this._lastEmbedError = String((err && err.message) || err || "");
      this._log.warn("embedLesson failed (" + lessonKey + "): " + err.message);
      return false;
    }
  }

  /**
   * [P0-R3] Lesson-index health counters — for telemetry/diagnostics.
   * `unavailable > 0` means semantic recall is dead; `empty` high means the
   * index is alive but matching nothing (query/semantics problem, not wiring).
   */
  lessonIndexHealth() {
    return Object.assign({ calls: 0, hits: 0, empty: 0, unavailable: 0 }, this._lessonSearchStats || {});
  }

  // ─── Search ───────────────────────────────────────────────────────────

  // ─── Wipe ───────────────────────────────────────────────────────────

  /**
   * Wipe ALL vectors from LanceDB index.
   * Called by store.wipe() to ensure corpus + vectors stay in sync.
   * Safe to call even if table is empty.
   */
  async wipe() {
    if (!this._table) return;

    try {
      // Delete all rows (LanceDB delete with always-true condition)
      await this._table.delete("sessionId != '__NEVER_MATCH__'");
      this._embedBuffer = [];
      this._totalEmbedded = 0;
      this._totalFailed = 0;
      this._consecutiveFailures = 0;
      this._circuitOpen = false;
      this._log.info("Vector index wiped — all embeddings cleared");
    } catch (err) {
      this._log.warn("Vector wipe failed (non-critical): " + err.message);
    }
  }

  // ─── Rebuild ──────────────────────────────────────────────────────────

  // ─── Utilities ────────────────────────────────────────────────────────

  _makePreview(userText, assistantText) {
    const u = (userText || "").substring(0, 100);
    const a = (assistantText || "").substring(0, 100);
    return (
      "User: " +
      u +
      (userText && userText.length > 100 ? "..." : "") +
      " | AI: " +
      a +
      (assistantText && assistantText.length > 100 ? "..." : "")
    );
  }

  _relativeTime(dateStr) {
    if (!dateStr) return "";
    try {
      const date = new Date(dateStr);
      // [FIX 2026-10-17 DEEP-035] invalid date -> NaN -> "NaN years ago" in the UI.
      if (Number.isNaN(date.getTime())) return "";
      const now = new Date();
      const diffMs = now - date;
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

      if (diffDays === 0) return "Today";
      if (diffDays === 1) return "Yesterday";
      if (diffDays < 7) return diffDays + " days ago";
      if (diffDays < 14) return "Last week";
      if (diffDays < 30) return Math.floor(diffDays / 7) + " weeks ago";
      if (diffDays < 60) return "Last month";
      if (diffDays < 365) return Math.floor(diffDays / 30) + " months ago";
      return Math.floor(diffDays / 365) + " years ago";
    } catch (_) {
      return "";
    }
  }
  /**
   * Get stats for bridge/monitoring.
   */
  async getStats() {
    let vectorCount = 0;
    try {
      if (this._table) {
        const rows = await this._table.countRows();
        vectorCount = rows;
      }
    } catch (err) {
      // Bounded trail: warn once, never swallow — monitor showed vectors=0 with no signal.
      if (!this._statsWarned) {
        this._log.warn("getStats countRows failed (vectors reported 0): " + ((err && err.message) || err));
        this._statsWarned = true;
      }
    }

    return {
      ready: this.isReady(),
      vectors: vectorCount,
      pending: this._embedBuffer.length,
      processing: this._embedProcessing,
      totalEmbedded: this._totalEmbedded,
      totalFailed: this._totalFailed,
      circuitOpen: this._circuitOpen,
      model: EMBEDDING_MODEL,
      dimensions: EMBEDDING_DIM,
    };
  }
}

// Deferred rebuild helper — runs asynchronously after API key is set
// AME u268 seam-1: backfillLessons lifted to semantic-backfill-methods.js (byte-verbatim).
attachSemanticBackfill(DCISemantic.prototype);
attachSemanticCore(DCISemantic.prototype);
attachSemanticOptimize(DCISemantic.prototype);

function _rebuildFromCorpusDeferred(self) {
  return new Promise(async (resolve, reject) => {
    try {
      const _path = require("path");
      const _fs = require("fs");
      const os = require("os");
      const _dataRoot = process.env.YOY_DATA_ROOT || _path.join(os.homedir(), "YOY");
      // Prefer the corpus dir this instance was initialised with. The legacy
      // YOY_DATA_ROOT/dci-corpus guess pointed at the WRONG location whenever a
      // custom data dir was used (Windows installs), so a deferred rebuild read
      // an empty or stale corpus and silently re-embedded nothing.
      let corpusDir = self._corpusDir || _path.join(_dataRoot, "dci-corpus");
      if (!_fs.existsSync(corpusDir)) corpusDir = _path.join(_dataRoot, "dci-corpus");
      if (!_fs.existsSync(corpusDir)) {
        self._log.info("No corpus directory — skipping rebuild");
        return resolve();
      }
      const corpusFiles = _fs.readdirSync(corpusDir).filter((f) => f.endsWith(".jsonl"));
      if (corpusFiles.length === 0) {
        self._log.info("No corpus files — skipping rebuild");
        return resolve();
      }
      self._log.info("Rebuilding vectors — " + corpusFiles.length + " corpus files");
      await self.rebuild(corpusDir);
      self._log.info("Deferred rebuild complete — all vectors re-embedded at " + EMBEDDING_DIM + "D");
      resolve();
    } catch (e) {
      reject(e);
    }
  });
}

module.exports = {
  DCISemantic,
  computeHeapPct,
  governorAction,
  _heapUsedPct,
  // [AME W1110-A19] timer lifecycle surface (exported so teardown/pin can reach it)
  _startRamGovernor,
  stopRamGovernor,
  _ramGovernorState,
};
