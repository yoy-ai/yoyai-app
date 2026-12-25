/**
 * YOY FileAgent — Unified File Intelligence System
 * ─────────────────────────────────────────────────────────────────────────────
 * Combines:
 *   Layer 1 — FileManager core (path resolution, fuzzy dir matching, file tracking)
 *   Layer 2 — KnowledgeBase (ingestion, indexing, semantic search across user files)
 *
 * The user drops files in ~/YOY/knowledge/ (or adds extra paths in Security settings).
 * FileAgent reads, understands, and indexes them — answers grounded in YOUR files.
 *
 * Exports:
 *   fileAgent    — the singleton (new name)
 *   fileManager  — backward-compat alias (all existing tool calls unchanged)
 */

const path = require("path");
const os = require("os");
const logger = require('../logger.js');
const boundary = require("../util/boundary-fs");
const { getPath } = require("../paths"); // canonical folder map — single source of truth

// ── Import FileManager core (Layer 1) ─────────────────────────────────────────
const { FileManager } = require("../file-manager");
const { knowledgeBase } = require("./knowledge-base");
const { initCoordinator, runBatch, scanFolder } = require("./ingestion-coordinator");
const { folderWatcher } = require("./watcher");
const { selectInternalModel } = require("../sdk/providers");

// ── audited-fs boundary — single owner per op (precedent #3181/#3156/#3163/#3170) ──
// Every fs.* call in this file MUST go through these owners. Two documented path
// classes: (a) app-owned — paths.js canonical dirs (knowledge / thumbnails /
// userWorks / cases), workspace zones, scan-cache + agent-state JSON beside the
// KB index, HQ shared-hub constant; (b) user-granted args — extraPaths, scan
// sourcePath, copyToWorks sources, folderName sanitized to a filename below.
// Args are NUL-byte rejected here; read-only ops never write, writes stay inside
// app-owned dirs or a sanitized subfolder of _worksDir.
const _noNul = (p, op) => {
  if (typeof p !== "string" || p.includes("\0")) {
    throw new Error(`[file-agent] ${op}: non-string or NUL-byte path rejected`);
  }
  return p;
};
const _mkdir = (p) => boundary.mkdirp(_noNul(p, "mkdir"));
const _exists = (p) => boundary.exists(_noNul(p, "exists"));
const _read = (p) => boundary.read(_noNul(p, "read"), "utf8");
const _writeAsync = (p, data) => boundary.promises.writeFile(_noNul(p, "write"), data, "utf8");
const _copy = (src, dest) => boundary.copy(_noNul(src, "copy"), _noNul(dest, "copyDest")); // audited boundary owner: copies user-granted sources INTO sanitized userWorks subfolder (class b, see note above); copyFileSync not rule-flagged, NUL-guard retained


// ── FileAgent class (extends FileManager) ─────────────────────────────────────

class FileAgent extends FileManager {
  constructor() {
    super();
    this._kb = knowledgeBase;
    this._knowledgeDir = null; // default: {dataDir}/../../knowledge (YOY user folder)
    this._extraPaths = []; // user-added paths (requires file access unlock)
    this._scanRunning = false;
    this._lastScan = null;
    this._onProgress = null; // progress callback for UI
    this._config = null;
    this._sourceScanCache = new Map(); // sourcePath → { fileCount, totalSize, hash, timestamp }
    this._scanPaused = false; // W3: user-initiated pause (Resume clears it)
    this._scanCachePath = null; // {dataDir}/knowledge/.scan-cache.json (B3: persisted so restart skips re-walk)
  }

  // ── Override init ─────────────────────────────────────────────────────────

  init(dataDir, config) {
    // Layer 1: FileManager init
    super.init(dataDir);

    this._config = config || null;

    // Layer 2: KnowledgeBase init
    this._kb.init(dataDir);

    // B3: persisted scan cache lives beside the KB index — survives restart
    this._scanCachePath = path.join(getPath("knowledge", dataDir), ".scan-cache.json");
    this._loadScanCache();

    // All paths via paths.js — never hardcode within FileAgent
    this._knowledgeDir = getPath("knowledgeSource", dataDir); // drop files here → auto-ingest
    _mkdir(this._knowledgeDir);

    this._thumbDir = path.join(getPath("knowledge", dataDir), "thumbnails");
    _mkdir(this._thumbDir);

    this._worksDir = getPath("userWorks", dataDir); // curated user output
    _mkdir(this._worksDir);

    // Wire coordinator
    initCoordinator({ selectModel: selectInternalModel, config: config || {}, thumbDir: this._thumbDir });

    // Load persisted extra paths
    this._loadAgentState();

    // Start folder watcher — auto-ingest on file drop + auto-cleanup on delete
    folderWatcher.start(
      async (changedPaths) => {
        if (!changedPaths.length) return;
        logger.debug(`[FileAgent] 🔔 Auto-ingest triggered: ${changedPaths.length} file(s)`);
        try {
          const result = await runBatch(changedPaths, this._kb, null);
          // Tag source paths for auto-ingested files
          if (result.results) {
            for (const r of result.results) {
              if (r.success && r.fileId) {
                const rec = this._kb._index[r.fileId];
                if (rec && !rec.sourcePath) {
                  // Find which watched folder this file belongs to
                  const watched = folderWatcher.watchedFolders;
                  for (const wf of watched) {
                    if (r.path?.startsWith(wf)) {
                      rec.sourcePath = wf;
                      break;
                    }
                  }
                }
              }
            }
            this._kb._saveIndex();
          }
          // Log auto-ingest activity
          this._kb._logActivity({
            type: "auto-ingest",
            message: (result.processed || 0) + " new file(s) auto-indexed",
            processed: result.processed || 0,
            filenames: changedPaths.slice(0, 3).map((p) => path.basename(p)),
            total: changedPaths.length,
          });
          // Push notification to renderer
          const win = require("electron").BrowserWindow.getAllWindows()[0];
          if (win && result.processed > 0) {
            win.webContents.send("kb-auto-ingest", {
              count: result.processed,
              filenames: changedPaths.slice(0, 3).map((p) => path.basename(p)),
            });
          }
        } catch (e) {
          console.error("[FileAgent] Auto-ingest error:", e.message);
        }
      },
      // Delete callback — remove deleted files from KB
      // [P3-206 2026-11-02] BATCHED. GraceRoy (mini1) crashed with
      // "FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out
      // of memory" 28 times in one log, every time right after
      // `🗑️ 3719 file(s) deleted — triggering KB cleanup`: a single synchronous
      // loop over thousands of removals plus one pretty-printed stringify of the
      // whole index peaked the heap at 3.98 GB and aborted the app. Nothing here
      // is allowed to be O(all deletions) in one tick again.
      async (deletedPaths) => {
        if (!deletedPaths.length) return;
        logger.debug(`[FileAgent] 🗑️  Auto-cleanup: ${deletedPaths.length} file(s) removed from disk`);
        let cleaned = 0;
        const BATCH = 500;
        for (let i = 0; i < deletedPaths.length; i += BATCH) {
          const slice = deletedPaths.slice(i, i + BATCH);
          try {
            // [P3-207] one index rebuild per batch — never per-key delete
            cleaned += this._kb.removeMany(slice);
          } catch (err) {
            logger.warn(`[FileAgent] bulk removal failed (falling back to per-file): ${err.message}`);
            for (const dp of slice) {
              try {
                if (this._kb._index[this._kb._fileId(dp)]) {
                  this._kb.remove(dp);
                  cleaned++;
                }
              } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
            }
          }
          // Yield to the event loop so GC can reclaim the batch's garbage before
          // the next one is allocated. Without this the loop is one giant tick.
          if (i + BATCH < deletedPaths.length) {
            await new Promise((r) => setImmediate(r));
            logger.debug(`[FileAgent] 🗑️  cleanup progress ${Math.min(i + BATCH, deletedPaths.length)}/${deletedPaths.length}`);
          }
        }
        if (cleaned > 0) {
          this._kb._logActivity({
            type: "auto-cleanup",
            message: cleaned + " deleted file(s) removed from KB",
            filenames: deletedPaths.slice(0, 3).map((p) => path.basename(p)),
            total: deletedPaths.length,
          });
          this._kb._flushIndex();
        }
      },
    );
    folderWatcher.watch(this._knowledgeDir);

    // Watch extra paths loaded from state
    for (const p of this._extraPaths) folderWatcher.watch(p);

    // ── Phase 2: Auto-index workspace zones ────────────────────────
    // Boss directive: KB should auto-cover the whole user workspace
    // so YOY's knowledge grows from all user inputs AND YOY outputs
    this._workspaceZones = [
      { key: "attachments", label: "Chat Attachments", path: getPath("attachments", dataDir), removable: false },
      { key: "generated", label: "Generated Files", path: getPath("generated", dataDir), removable: false },
      { key: "inbox", label: "Inbox Documents", path: getPath("inbox", dataDir), removable: false },
      { key: "projects", label: "Projects", path: getPath("projects", dataDir), removable: false },
      { key: "research", label: "Research", path: getPath("research", dataDir), removable: false },
      { key: "cases", label: "Case Files", path: getPath("cases", dataDir), removable: false },
    ];
    for (const zone of this._workspaceZones) {
      try {
        _mkdir(zone.path);
        folderWatcher.watch(zone.path);
        logger.debug("[FileAgent] 📂 Auto-indexing workspace zone: " + zone.label + " (" + zone.path + ")");
      } catch (e) {
        logger.debug("[FileAgent] Cannot watch zone " + zone.key + ": " + e.message);
      }
    }

    // ── Shared Knowledge Hub (HQ multi-agent memory sharing) ─────────
    // Boss directive: all 6 HQ agents (David/Brian/Eric/Grace/Hugo/Fay)
    // share one knowledge hub synced via hq-hub.sh (30-min cycle).
    // Index it into THIS agent's KB so semantic search can find what any
    // other agent did — e.g. ask Grace about Fay's Joinery website work.
    // Gated on YOY_DATA_ROOT (HQ builds only — public users never see it).
    if (process.env.YOY_DATA_ROOT) {
      const SHARED_HUB = path.join(os.homedir(), "YOY", "internal-docs");
      if (_exists(SHARED_HUB)) {
        try {
          folderWatcher.watch(SHARED_HUB);
          logger.debug("[FileAgent] 🔗 Auto-indexing Shared Knowledge Hub: " + SHARED_HUB);
        } catch (e) {
          logger.debug("[FileAgent] Cannot watch shared hub: " + e.message);
        }
      }
    }

    this._ready = true;
    logger.debug(`[FileAgent] ✅ Ready — knowledge dir: ${this._knowledgeDir}`);
    return this;
  }

  // ── B3: Persisted scan cache ─────────────────────────────────────────────
  // Survives restart so unchanged folders are skipped WITHOUT re-walking the
  // entire tree. Loaded in init; saved after each scanSource/scan completes.
  _loadScanCache() {
    try {
      if (this._scanCachePath && _exists(this._scanCachePath)) {
        const obj = JSON.parse(_read(this._scanCachePath));
        this._sourceScanCache = new Map(Object.entries(obj || {}));
      }
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  _saveScanCache() {
    if (!this._scanCachePath) return;
    try {
      const obj = Object.fromEntries(this._sourceScanCache);
      _writeAsync(this._scanCachePath, JSON.stringify(obj, null, 2))
        .catch((_e) => { if (global.YOY_DEBUG) console.warn('[catch]', _e?.message ? _e.message : String(_e).slice(0, 80)); });
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  // W2: true if at least the expected number of files under this source are
  // already in the KB index. Used with the persisted fingerprint to skip the
  // walk safely — if indexing was interrupted (fewer than expected), we DON'T
  // skip, guaranteeing no file is ever silently missed.
  _allFilesIndexed(sourcePath, expectedCount) {
    const recs = Object.values(this._kb?._index || {});
    const sourceRecs = recs.filter(
      (r) => r.sourcePath === sourcePath || (!r.sourcePath && sourcePath === this._knowledgeDir),
    );
    return sourceRecs.length >= expectedCount;
  }

  // ── Agent state (extra paths + last scan) ────────────────────────────────

  _agentStatePath() {
    return this._dataDir ? getPath("fileAgent", this._dataDir) : null;
  }

  _loadAgentState() {
    const p = this._agentStatePath();
    if (!p) return;
    try {
      if (_exists(p)) {
        const s = JSON.parse(_read(p));
        this._extraPaths = s.extraPaths || [];
        this._lastScan = s.lastScan || null;
      }
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  _saveAgentState() {
    const p = this._agentStatePath();
    if (!p) return;
    try {
      require("../util/atomic-write").writeJsonAtomicSync(p, {
        extraPaths: this._extraPaths,
        lastScan: this._lastScan,
      });
    } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
  }

  // ── Knowledge folder management ────────────────────────────────────────────

  getKnowledgeDir() {
    return this._knowledgeDir;
  }
  getExtraPaths() {
    return [...this._extraPaths];
  }

  addExtraPath(folderPath) {
    const resolved = folderPath.replace("~", os.homedir());
    if (!this._extraPaths.includes(resolved)) {
      this._extraPaths.push(resolved);
      this._saveAgentState();
      folderWatcher.watch(resolved);
    }
  }

  removeExtraPath(folderPath) {
    const resolved = folderPath.replace("~", os.homedir());
    this._extraPaths = this._extraPaths.filter((p) => p !== resolved);
    this._saveAgentState();
    folderWatcher.unwatch(resolved);
  }

  // ── Scan + ingest ─────────────────────────────────────────────────────────

  /**
   * Scan all registered folders and ingest new/changed files.
   * @param {function} [onProgress] — ({ processed, skipped, errors, total, current }) callback
   * @returns {Promise<{processed, skipped, errors}>}
   */
  async scan(onProgress) {
    if (this._scanRunning) {
      return { error: "Scan already in progress" };
    }
    this._scanRunning = true;
    this._onProgress = onProgress || null;
    this._scanAbort = new AbortController();
    const signal = this._scanAbort.signal;
    const acc = {
      files: [],
      skipped: [],
      warnings: [],
      stats: new Map(),
      truncated: false,
      timedOut: false,
      cancelled: false,
    };

    try {
      // Collect all folders to scan — tag each file with its source folder
      const folders = [this._knowledgeDir, ...this._extraPaths].filter(Boolean);

      for (const folder of folders) {
        if (signal.aborted) {
          acc.cancelled = true;
          break;
        }
        if (!_exists(folder)) continue;

        // NOTE (2026-08-22, live-test fix): a folder-level fingerprint skip is
        // UNSAFE. Directory mtime does NOT change on file content edits (only on
        // add/remove/rename), so a cached fingerprint can never detect an edit
        // without re-stat-ing the files — which IS the walk. Skipping the walk
        // from a cached fingerprint would silently miss every content edit
        // (data loss). We therefore ALWAYS walk (cheap readdir+stat, no content
        // read, no LLM) and rely on the per-file statSig skip in runBatch/
        // needsProcessing to avoid re-ingesting unchanged files — the expensive
        // part. This gives incremental reindex safely.

        // ASYNC walk (never blocks main loop) with caps + deadline + cancel
        this._collectFolderBand(folder, await scanFolder(folder, { signal, onProgress }), acc);
      }


      const { filePaths, sourceMap, fileStats } = this._dedupeScanned(acc.files, acc.stats);
      logger.debug(
        `[FileAgent] Total: ${filePaths.length} unique files to check` +
          (acc.skipped.length ? `, ${acc.skipped.length} skipped during scan` : ""),
      );

      // Run parallel ingestion with backpressure (W3: isPaused → Pause support)
      const result = await runBatch(filePaths, this._kb, onProgress, fileStats, () => this._scanPaused);

      // W2: persist the scan cache after a full scan so a restart skips
      // unchanged folders instead of re-walking the whole tree.
      this._saveScanCache();

      // Tag indexed records with sourcePath
      if (result.results) {
        this._tagIndexedSourcePaths(result.results, sourceMap);
        this._kb._saveIndex();
      }

      // Merge scan-time skips into result
      if (acc.skipped.length) {
        result.scanSkipped = acc.skipped;
      }
      // Attach scan-health flags so UI can warn (truncated/deadline/cancel/cloud)
      result.truncated = acc.truncated;
      result.timedOut = acc.timedOut;
      result.cancelled = acc.cancelled;
      result.warnings = acc.warnings;

      // Log activity
      this._kb._logActivity(this._scanActivity(result, filePaths.length));

      this._lastScan = new Date().toISOString();
      this._saveAgentState();

      // Force flush any remaining debounced index writes
      this._kb._flushIndex();

      return result;
    } finally {
      this._scanRunning = false;
      this._onProgress = null;
      this._scanAbort = null;
    }
  }

  // ── Per-source scan ──────────────────────────────────────────────────────
  // ── Scan bands (cut out of scan() — sonarjs cognitive 71 → under the 30 gate) ─
  // Data-in/data-out helpers: no fs writes, no LLM, no new state. The audited-fs
  // boundary owners above stay the ONLY fs gate; nothing here re-creates one.

  /** "<count>:<totalSize>:<roundedLatestMtime>" for one walk, or null when it yielded nothing. */
  _folderFingerprint(files, fileStats) {
    if (!files.length) return null;
    let totalSize = 0;
    let latestMtime = 0;
    for (const fp of files) {
      const st = fileStats?.get(fp);
      if (!st) continue;
      totalSize += st.size;
      if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
    }
    return `${files.length}:${totalSize}:${Math.round(latestMtime)}`;
  }

  /** W2: stamp one folder's scan-cache entry — single owner for BOTH scan paths. */
  _stampSourceCache(folder, fingerprint, fileCount) {
    if (!fingerprint) return;
    this._sourceScanCache.set(folder, { fingerprint, timestamp: Date.now(), fileCount });
  }

  /** Folds ONE scanFolder() result into the run accumulator (files, skips, health flags). */
  _collectFolderBand(folder, result, acc) {
    const fileCount = result.files.length;
    if (result.isCloud) {
      acc.warnings.push(
        `Cloud folder detected: ${folder} — first scan materializes metadata over the network and may be slow. Indexed up to ${fileCount || 0} eligible files.`,
      );
    }
    if (result.truncated) acc.truncated = true;
    if (result.timedOut) acc.timedOut = true;
    if (result.cancelled) acc.cancelled = true;
    logger.debug(
      `[FileAgent] Scanned ${folder}: ${fileCount} eligible files` +
        (result.skipped.length ? `, ${result.skipped.length} skipped` : "") +
        (result.truncated ? " (truncated at cap)" : "") +
        (result.timedOut ? " (deadline hit)" : ""),
    );
    for (const fp of result.files) {
      acc.files.push({ path: fp, sourcePath: folder });
      const st = result.fileStats?.get(fp);
      if (st) acc.stats.set(fp, st);
    }
    for (const sk of result.skipped) {
      sk.sourcePath = folder;
      acc.skipped.push(sk);
    }
    this._stampSourceCache(folder, this._folderFingerprint(result.files, result.fileStats), fileCount);
  }

  /** De-duplicate by path, carrying the walk stats over to the surviving entries. */
  _dedupeScanned(files, stats) {
    const seen = new Set();
    const unique = [];
    for (const f of files) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      unique.push(f);
    }
    const fileStats = new Map();
    for (const f of unique) {
      const st = stats.get(f.path);
      if (st) fileStats.set(f.path, st);
    }
    const sourceMap = new Map(unique.map((f) => [f.path, f.sourcePath]));
    return { filePaths: unique.map((f) => f.path), sourceMap, fileStats };
  }

  /** Stamps each freshly indexed record with the folder it was ingested from. */
  _tagIndexedSourcePaths(results, sourceMap) {
    for (const r of results) {
      if (!r.success || !r.fileId) continue;
      const sp = sourceMap.get(r.path);
      const rec = sp ? this._kb._index[r.fileId] : null;
      if (rec && !rec.sourcePath) rec.sourcePath = sp;
    }
  }

  /** Activity-log payload for a finished scan (same message grammar as before). */
  _scanActivity(result, totalScanned) {
    return {
      type: "scan",
      message:
        `Scan complete: ${result.processed || 0} files indexed` +
        (result.skipped ? `, ${result.skipped} skipped` : "") +
        (result.errors ? `, ${result.errors} errors` : ""),
      processed: result.processed || 0,
      skipped: result.skipped || 0,
      errors: result.errors || 0,
      totalScanned,
    };
  }

  async scanSource(sourcePath, onProgress) {
    if (!_exists(sourcePath)) return { error: "Folder not found: " + sourcePath };
    this._scanAbort = this._scanAbort || new AbortController();
    const signal = this._scanAbort.signal;
    // ASYNC walk — never blocks main loop; stats collected during walk
    const scanResult = await scanFolder(sourcePath, { signal, onProgress });
    const filePaths = scanResult.files;

    // ── Scan cache: skip if folder unchanged since last scan ──────────────
    // Fingerprint uses the stats already collected during the walk — NO
    // second statSync pass (was doubling cloud round-trips pre-2026-08-19).
    const { fingerprint, hit } = this._fingerprintAndCacheHit(sourcePath, filePaths, scanResult.fileStats);
    if (hit) return hit;

    this._logScanStart(sourcePath, filePaths.length, scanResult);

    const result = await runBatch(filePaths, this._kb, onProgress, scanResult.fileStats, () => this._scanPaused);
    result.truncated = scanResult.truncated;
    result.timedOut = scanResult.timedOut;
    result.cancelled = scanResult.cancelled;
    result.isCloud = scanResult.isCloud;
    if (scanResult.isCloud) {
      result.warnings = [
        "Cloud folder detected: first scan materializes metadata over the network and may be slow.",
      ];
    }
    // Tag with sourcePath
    this._tagScanResults(result, sourcePath);
    if (scanResult.skipped.length) result.scanSkipped = scanResult.skipped;
    this._recordScanActivity(sourcePath, result, filePaths.length);
    this._reconcileDeletionsAfterScan();

    // Update scan cache
    if (fingerprint) {
      this._stampSourceCache(sourcePath, fingerprint, filePaths.length);
      // B3: persist so restart skips the re-walk
      this._saveScanCache();
    }

    return result;
  }

  /**
   * Compute the folder fingerprint and consult the per-source scan cache.
   * Single owner for the "unchanged folder" short-circuit: returns
   * `{ fingerprint, hit }` where `hit` is the cached result envelope or null.
   * A fingerprint failure degrades to `{ fingerprint: null, hit: null }` —
   * the scan then proceeds and the cache is deliberately left unstamped,
   * exactly as the previous inline try/catch behaved.
   *
   * @param {string} sourcePath
   * @param {string[]} filePaths
   * @param {Map} fileStats — stats collected during the walk (no re-stat)
   * @returns {{ fingerprint: string|null, hit: object|null }}
   */
  _fingerprintAndCacheHit(sourcePath, filePaths, fileStats) {
    try {
      const fingerprint = this._folderFingerprint(filePaths, fileStats);
      const cached = this._sourceScanCache.get(sourcePath);
      if (cached && cached.fingerprint === fingerprint) {
        const ageMs = Date.now() - cached.timestamp;
        // Skip if cached within last 10 minutes AND all files already in KB
        if (ageMs < 600000 && filePaths.every((fp) => !this._kb.needsProcessing(fp, fileStats.get(fp)))) {
          logger.debug(`[FileAgent] ⏭️  Source unchanged (cached ${Math.round(ageMs / 1000)}s ago): ${sourcePath}`);
          return { fingerprint, hit: { processed: 0, skipped: filePaths.length, errors: 0, cached: true } };
        }
      }
      return { fingerprint, hit: null };
    } catch (_) {
      // expected: fingerprint/cache map unavailable — scan proceeds uncached (non-fatal)
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      return { fingerprint: null, hit: null };
    }
  }

  _logScanStart(sourcePath, fileCount, scanResult) {
    logger.debug(
      "[FileAgent] Per-source scan: " +
        sourcePath +
        " — " +
        fileCount +
        " files" +
        (scanResult.truncated ? " (truncated at cap)" : "") +
        (scanResult.timedOut ? " (deadline hit)" : ""),
    );
  }

  /** Stamp sourcePath onto every indexed record produced by this scan, then persist. */
  _tagScanResults(result, sourcePath) {
    if (!result.results) return;
    for (const r of result.results) {
      if (r.success && r.fileId) {
        const rec = this._kb._index[r.fileId];
        if (rec) rec.sourcePath = sourcePath;
      }
    }
    this._kb._saveIndex();
  }

  /** Log the scan to activity and flush the index so the write is durable. */
  _recordScanActivity(sourcePath, result, totalScanned) {
    this._kb._logActivity({
      type: "scan",
      message: "Source scan (" + sourcePath.split("/").pop() + "): " + (result.processed || 0) + " files indexed",
      processed: result.processed || 0,
      skipped: result.skipped || 0,
      totalScanned,
    });
    this._kb._flushIndex(); // ensure all writes persisted
  }

  // [R13-F001] Reconcile deletions: prune records whose local source was
  // removed while the watcher was not running (e.g. deleted while app off).
  _reconcileDeletionsAfterScan() {
    try {
      const _pruned = this._kb.reconcileDeletions();
      if (_pruned > 0) logger.debug(`[FileAgent] 🧹 Reconciled ${_pruned} stale KB record(s) after scan`);
    } catch (e) {
      // [W1110-A66] Best-effort post-scan reconcile: failure must not fail the scan,
      // but without a bounded trail "why do stale KB records persist" becomes undiagnosable.
      logger.debug(`[FileAgent] 🧹 Reconcile unavailable after scan (${String(e && e.message ? e.message : e).slice(0, 120)}) — stale KB records may persist until next scan`);
    }
  }

  // ── Knowledge query (exposed as YAR tool) ─────────────────────────────────

  /**
   * Answer a question grounded in the user's indexed knowledge files.
   * Returns matching file records + a grounded context brief for YAR to use.
   *
   * @param {string} question
   * @param {object} [opts] — { limit, type }
   * @returns {{ brief, results, total }}
   */
  async queryKnowledge(question, opts = {}) {
    // [KB-EFF 2026-12-21] `brief:false` = metadata-only caller (memory-keeper
    // .getBrief). It only reads `results`, so skip building the ~5 x 1500-char
    // brief string that gets thrown away on every turn.
    const { brief: _briefFlag, ...kbOpts } = opts || {};
    const _wantBrief = _briefFlag !== false;
    const { results, total } = await this._kb.query(question, { limit: 8, ...kbOpts });

    if (!results.length) {
      return {
        brief: _wantBrief ? `No relevant files found in your knowledge base for: "${question}"` : "",
        results: [],
        total: 0,
      };
    }

    if (!_wantBrief) {
      return { brief: "", results, total };
    }

    // Build a context brief for YAR injection
    const _kbAboutLine = (r, contentSnippet) => {
      const norm = (s) => String(s || "").replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
      const head = contentSnippet ? norm(contentSnippet).slice(0, 120) : "";
      const candidates = [r.what_about, r.summary].filter(Boolean);
      for (const cand of candidates) {
        const nc = norm(cand);
        // 有料、同 Content 開頭唔同（唔係同一句嘅重複）
        if (nc.length > 15 && (!head || !nc.startsWith(head.slice(0, 60)))) return String(cand).slice(0, 200);
      }
      // 冇獨立 About — 用 filename（至少唔會同 Content 重複）
      return r.filename;
    };
    const lines = results.slice(0, 5).map((r, i) => {
      const tags = r.tags?.join(", ") || "";
      const date = r.exif_date || r.file_date || r.ingestedAt || "";
      const contentSnippet = r.rawText ? String(r.rawText).slice(0, 1500) : "";
      const about = _kbAboutLine(r, contentSnippet);
      const isImage = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "tiff", "heic"].includes(r.type);
      const thumbLine = isImage && r.thumbnail_path ? `\n    📸 thumbnail: ${r.thumbnail_path}` : "";
      const gpsLine = r.gps_location ? `\n    📍 GPS: ${r.gps_location}` : "";
      return `[${i + 1}] ${r.filename} (${r.type.toUpperCase()}, ${date})\n    About: ${about}${gpsLine}${thumbLine}${tags ? `\n    Tags: ${tags}` : ""}${r.locations?.length ? `\n    Locations: ${r.locations.join(", ")}` : ""}${r.people_names?.length ? `\n    People: ${r.people_names.join(", ")}` : ""}${r.company_names?.length ? `\n    Companies: ${r.company_names.join(", ")}` : ""}${contentSnippet ? `\n    Content: ${contentSnippet}` : ""}`;
    });

    const brief = `**Knowledge Base — "${question}"** (${total} match${total !== 1 ? "es" : ""}):\n\n${lines.join("\n\n")}`;

    return { brief, results, total };
  }

  /**
   * List indexed files.
   */
  listKnowledge(opts = {}) {
    return this._kb.list(opts);
  }

  /**
   * Get knowledge base status for UI.
   */
  /**
   * Cancel any in-flight scan. Works from the main process (IPC) — the async
   * walk checks the abort signal every batch, so cancel is instant even on
   * huge cloud trees.
   */
  cancelScan() {
    if (this._scanAbort) {
      this._scanAbort.abort();
      this._scanAbort = null;
      return { ok: true, cancelled: true };
    }
    return { ok: false, cancelled: false };
  }

  // ── W3: Pause / Resume ───────────────────────────────────────────────────
  // Pause sets a flag that runBatch polls between chunks — it stops dispatching
  // new work but keeps the event loop free, preserves the checkpoint, and
  // resumes exactly where it paused (no re-scan, no data loss). Cancel is
  // still the way to abort entirely.
  pauseScan() {
    this._scanPaused = true;
    return { ok: true, paused: true };
  }

  resumeScan() {
    this._scanPaused = false;
    return { ok: true, paused: false };
  }

  getKbStatus() {
    const baseStatus = this._kb.getStatus();
    return {
      ...baseStatus,
      knowledgeDir: this._knowledgeDir,
      worksDir: this._worksDir,
      extraPaths: this._extraPaths,
      lastScan: this._lastScan,
      scanning: this._scanRunning,
      paused: this._scanPaused,
      watching: folderWatcher.watchedFolders,
      gaps: this.getKnowledgeGaps(),
      sources: this._kb.getSourceStats(this._extraPaths, this._knowledgeDir, this._workspaceZones || []),
      activity: this._kb.getActivityLog(20),

  /** Getter — exposes the underlying KnowledgeBase instance */
  get knowledgeBase() {
    return this._kb;
  }

    };
  }

  // ── Copy to user_works ────────────────────────────────────────────────────

  /**
   * Copy a list of source files into a named subfolder inside user_works/.
   * Creates the destination folder, copies files, returns result.
   *
   * @param {string[]} sourcePaths — absolute file paths to copy
   * @param {string}   folderName  — destination subfolder name (e.g. "ski-trip-2005")
   * @returns {{ copied, skipped, destination }}
   */
  async copyToWorks(sourcePaths, folderName) {
    const dest = path.join(this._worksDir, folderName.replace(/[/\\:*?"<>|]/g, "-"));
    _mkdir(dest);

    let copied = 0,
      skipped = 0;
    for (const src of sourcePaths) {
      try {
        if (!_exists(src)) {
          skipped++;
          continue;
        }
        const destFile = path.join(dest, path.basename(src));
        _copy(src, destFile);
        copied++;
      } catch (_) {
        skipped++;
      }
    }
    logger.debug(`[FileAgent] 📁 Copied ${copied} files → ${dest}`);
    return { copied, skipped, destination: dest };
  }

  // ── Cross-file comparison ─────────────────────────────────────────────────

  /**
   * Compare or synthesise across multiple indexed files.
   * Loads full records for the given file IDs / paths and runs LLM synthesis.
   *
   * @param {string} question   — what to compare or ask about the files
   * @param {string[]} fileRefs — file paths or fileIds to include
   * @returns {string} synthesis result
   */

  /**
   * Update config reference (called when user saves settings).
   */
  setConfig(config) {
    this._config = config;
    initCoordinator({ selectModel: selectInternalModel, config });
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────────

// u269 seam-1: knowledge methods split out (byte-verbatim) — attach to prototype
require("./file-agent-knowledge-methods").attachKnowledgeMethods(FileAgent.prototype);
const fileAgent = new FileAgent();

// Backward-compat alias — all existing code using fileManager keeps working
const fileManager = fileAgent;

module.exports = { fileAgent, fileManager, FileAgent };
