// creative-io-infra.js — IO-INFRA + REGISTRY shared base extracted from creative-tools.js (AME Cycle 113)
// Methods: _genRegistry, _genDedupGuard (REGISTRY/dedup),
//          _getSpecialistResolution, _appCtrl, _downloadsDir, _outputDir,
//          _trackFileToIndex, _notifyFileSaved, _getMimeType, _ollamaKeepAlive (IO-INFRA)
// Zone keeps the C10/C11 facade-internal delegations in their original relative
// order (media-methods + python-tools apply mid-zone, exactly as pre-extraction).
// Verbatim move — same-directory extraction, all relative requires resolve identically.
// Applied from within applyCreativeMixin (facade-internal delegation, caller surface unchanged).

let logger; try { logger = require("../runtime/logger"); } catch (e) { logger = console; console.warn("[tool-handlers:creative-io-infra:12]", e); } // _notifyFileSaved logging (console.warn keeps the W50 ratchet settled)
const { mimeFor } = require("../media/mime-types"); // single owner: ext -> MIME (was a 17-entry inline mimeMap)

// ── SpecialistResolution pure helpers (CC36→≤30 decomposition, behaviour identical) ──
// Single owner: serviceType → Skills-tab config key (image/video/music families).
function _srSkillKey(serviceType) {
  if (serviceType === "image_generation" || serviceType === "image_editing") return "imagegen";
  if (serviceType === "video_generation" || serviceType === "video_editing" || serviceType === "image_to_video") return "videogen";
  if (serviceType === "music_generation") return "musicgen";
  return null;
}

// Single owner: legacy enhanced-path override (old UI save path) — mutual-exclusive by serviceType.
function _srLegacyOverride(serviceType, enh) {
  if (serviceType === "image_generation" && enh.imageGen && enh.imageGen.apiKey) {
    return { provider: enh.imageGen.provider, apiKey: enh.imageGen.apiKey, model: enh.imageGen.model };
  }
  if (serviceType === "video_generation" && enh.videogen && enh.videogen.apiKey) {
    return { provider: enh.videogen.provider, apiKey: enh.videogen.apiKey, model: enh.videogen.model };
  }
  if (serviceType === "music_generation" && enh.musicgen && enh.musicgen.apiKey) {
    return { provider: enh.musicgen.provider, apiKey: enh.musicgen.apiKey, model: enh.musicgen.model };
  }
  return null;
}

// Single owner: when auto is ON, inject Skills-tab key into the apiKeys pool (dedup-guarded).
// Ensures SR checks: 1) chat-provider-first, 2) other saved keys, 3) Skills-tab key.
function _srAutoPoolKeys(apiKeys, skillsCfg, skillKey, isAutoMode) {
  if (!isAutoMode || !skillKey) return apiKeys;
  var autoSkillsKey = skillsCfg.key || skillsCfg.apiKey || "";
  if (autoSkillsKey && skillsCfg.provider) {
    var alreadyExists = apiKeys.some((k) => k && k.key === autoSkillsKey);
    if (!alreadyExists) {
      return apiKeys.concat([{ provider: skillsCfg.provider, key: autoSkillsKey }]);
    }
  }
  return apiKeys;
}

// Single owner: dedicated Skills-tab key for SR prioritisation (skills path first, legacy fallback).
function _srDedicatedKey(skillsCfg, enh, skillKey) {
  if (skillKey) {
    var sk = skillsCfg.key || skillsCfg.apiKey || "";
    if (sk && skillsCfg.provider) {
      return { provider: skillsCfg.provider, key: sk, model: skillsCfg.model || null };
    }
  }
  if (skillKey && enh) {
    var legacyKey = enh.imageGen?.apiKey || enh.videogen?.apiKey || enh.musicgen?.apiKey || "";
    var legacyProv = enh.imageGen?.provider || enh.videogen?.provider || enh.musicgen?.provider || "";
    if (legacyKey && legacyProv) {
      return { provider: legacyProv, key: legacyKey, model: null };
    }
  }
  return null;
}

function applyCreativeIoInfra(ToolExecutor, deps = {}) {
  // ── Generation Registry (request-level dedup) ───────────────────────────
  // Prevents duplicate generation when a re-ask arrives for a request that is
  // already in-flight or already completed on disk. Survives restarts.
  ToolExecutor.prototype._genRegistry = function() {
    if (!this.__genRegistry) {
      try {
        const { createGenerationRegistry } = require("../tools/generation-registry");
        this.__genRegistry = createGenerationRegistry(this.dataDir);
      } catch (e) {
        // expected: registry is optional — degrade to no-op stub (dedup off, generation still works)
        this.__genRegistry = {
          lookup: () => null,
          markInFlight: () => null,
          markCompleted: () => {},
          markFailed: () => {},
          redeliver: async () => false,
          all: {},
        };
      }
    }
    return this.__genRegistry;
  };
  // Shared dedup guard for image/video generation entry points.
  ToolExecutor.prototype._genDedupGuard = async function(opts) {
    const reg = this._genRegistry();
    const cached = reg.lookup(opts);
    if (cached) {
      const e = cached.entry;
      const INFLIGHT_TTL = 10 * 60 * 1000; // 10 min
      if (e.state === "in-flight") {
        if (Date.now() - (e.startedAt || 0) < INFLIGHT_TTL) {
          return {
            dedup: true,
            state: "in-flight",
            message: "This exact request is already being generated — I'll deliver it as soon as it's ready.",
            cached: true,
          };
        }
        // Stale in-flight (older than TTL, likely died) → allow retry
        delete reg.all[cached.key];
      } else if (e.state === "completed") {
        const redelivered = await reg.redeliver(cached.key, (fp, fn) => this._notifyFileSaved(fp, fn));
        return {
          dedup: true,
          state: "completed",
          url: e.url,
          localPath: e.localPath,
          filePath: e.localPath,
          attachments: e.localPath ? [{ path: e.localPath, name: require("path").basename(e.localPath), mimeType: mimeFor(e.localPath, (opts.type === "video" || opts.type === "edit") ? "video/mp4" : "image/png") }] : [],
          message: redelivered
            ? "Already generated this exact request previously — re-delivered the existing result."
            : "Already generated this exact request previously (result file not found on disk).",
          cached: true,
        };
      } else if (e.state === "failed") {
        delete reg.all[cached.key]; // allow retry
      }
    }
    const key = reg.markInFlight(opts);
    return { dedup: false, key };
  };

// ── Wave 2: SpecialistRouter integration ────────────────────────────────────
const specialistRouter = require("../ai/specialist-router");

ToolExecutor.prototype._getSpecialistResolution = function(serviceType) {
  try {
    var config = this.config || this.loadConfig();
    var currentModel = config.model || "";
    var currentProvider = config.provider || "";
    var apiKeys = config.apiKeys || [];
    var userOverride = null;

    // ── Bug Fix: Auto routing must respect the auto flag ──
    // Design: When auto=true (default), user's Skills-tab key is just ONE option
    // in the pool. SR should try chat-provider-first, then other saved keys, THEN
    // the Skills-tab key. Only when auto=false should Skills-tab key be Priority 0.
    //
    // Read from BOTH config paths:
    //   - config.skills[cap] (new UI save path, uses 'key' + 'auto')
    //   - config.enhanced / config.security.enhancements (legacy, uses 'apiKey')
    var enh = config.enhanced || (config.security?.enhancements) || {};
    var skills = config.skills || {};

    // Map serviceType → skills config key (single owner: _srSkillKey)
    var skillKey = _srSkillKey(serviceType);

    // Check if user has explicitly turned OFF auto (manual mode)
    var skillsCfg = skillKey ? (skills[skillKey] || {}) : {};
    var isVideoService = serviceType === "video_generation" || serviceType === "video_editing" || serviceType === "image_to_video";
    // Video gen/edit is manual-only (no auto key-chain routing) — always honour the
    // user's explicit Capabilities-tab provider/model/key as the priority-0 override.
    var isAutoMode = isVideoService ? false : (skillsCfg.auto !== false);

    // Only set userOverride when auto is OFF (user explicitly chose a provider)
    if (!isAutoMode && skillKey) {
      var savedKey = skillsCfg.key || skillsCfg.apiKey || "";
      if (savedKey) {
        userOverride = { provider: skillsCfg.provider, apiKey: savedKey, model: skillsCfg.model };
      }
    }

    // Also check legacy enhanced path (old UI may have saved here) — single owner: _srLegacyOverride
    if (!userOverride && !isAutoMode) {
      userOverride = _srLegacyOverride(serviceType, enh);
    }

    // ── When auto is ON, inject Skills-tab key into the apiKeys pool (single owner: _srAutoPoolKeys)
    apiKeys = _srAutoPoolKeys(apiKeys, skillsCfg, skillKey, isAutoMode);

    // ── Pass the dedicated Skills-tab key explicitly so SR can prioritise it ──
    // The user's explicit Skills-tab configuration should beat the popularity
    // list (fix: OpenAI sora being picked over user's fal/hunyuan key)
    var dedicatedSkillsKey = _srDedicatedKey(skillsCfg, enh, skillKey);

    return specialistRouter.resolve(serviceType, {
      currentProvider: currentProvider,
      apiKeys: apiKeys,
      userOverride: userOverride,
      dedicatedSkillsKey: dedicatedSkillsKey
    });
  } catch(e) {
    return null;
  }
};

  // ── Media generation family — verbatim extracted to creative-media-methods.js (AME Cycle 10)
  // Facade-internal delegation keeps applyCreativeMixin's surface unchanged for callers/tests.
  require("./creative-media-methods").applyCreativeMediaMethods(ToolExecutor);
  // ── Python-tools family — verbatim extracted to creative-python-tools.js (AME Cycle 11)
  require("./creative-python-tools").applyCreativePythonTools(ToolExecutor);

  // ============================================
  // YOY APP CONTROL / LOCAL TOOLS — v1.6.7
  // ============================================

ToolExecutor.prototype._appCtrl = function() {
    if (!this._appCtrlMod)
      this._appCtrlMod = require("../yoy-app-control/index");
    return this._appCtrlMod;
  }

ToolExecutor.prototype._downloadsDir = () => {
    // DEPRECATED — use _outputDir(subdir) instead.
    // R16-F001: charts/documents now save to permanent workspace/output/YYYY-MM
    // (Boss-approved direction-separated layout) instead of ~/Desktop (scatters, never indexed).
    try {
      const { getPath } = require("../runtime/paths");
      return getPath("outputDated", this.dataDir || "");
    } catch (_) {
      const p = require("path"); const os = require("os"); return p.join(os.homedir(), "Desktop");
    }
  }

  // ── Sovereign output directory ────────────────────────────────────────────
  // All generated files (diagrams, documents, images, etc.) go to a subdirectory
  // inside DATA_DIR. This ensures YOY never writes outside its own filesystem
  // unless the user explicitly unlocks File Access in Security settings.
  // Callers can pass a subdir to organise output: 'media', 'reports', 'diagrams'.
ToolExecutor.prototype._outputDir = function(subdir = "generated") {
    // Use paths.js as single source of truth for canonical directory locations.
    // subdir must be a valid PATHS key (e.g. 'media', 'reports', 'userWorks').
    // Falls back to {dataDir}/{subdir} if the key isn't in PATHS (graceful degradation).
    const { getPath } = require("../runtime/paths");
    const p = require("path");
    // Single owner: OS-conventional app-data base. This exact join was pasted
    // verbatim into BOTH the try and the catch branch, so any platform fix had
    // to be applied twice (and could silently drift apart).
    const _appBase = () => p.join(
      require("os").homedir(),
      ...(process.platform === "win32"
        ? ["AppData", "Roaming", "YOY AI", subdir]
        : ["Library", "Application Support", "YOY AI", subdir]),
    );
    let base;
    try {
      base = this.dataDir ? getPath(subdir, this.dataDir) : _appBase();
    } catch (_) {
      // expected: subdir not in PATHS — use as literal folder name inside dataDir (documented graceful degradation)
      base = this.dataDir ? p.join(this.dataDir, subdir) : _appBase();
    }
    require("../runtime/util/boundary-fs").mkdirp(base);
    return base;
  }

  // ── Track file in FileManager index so YOY remembers what it created ───────
ToolExecutor.prototype._trackFileToIndex = (filePath, intent = "") => {
    try {
      const { fileManager } = require("../runtime/file-agent");
      if (fileManager?._ready) {
        fileManager.track(
          filePath,
          intent || require("path").basename(filePath),
        );
      }
    } catch (_) {
      /* non-fatal */
    }
  }

  // Push a created file into the YOY chatroom (phone + desktop)
  // Call this from any tool handler after successfully creating a file
ToolExecutor.prototype._notifyFileSaved = async function(filePath, fileName) {
    // Always track — even if file is too large to push to chat or onFileSaved is null
    this._trackFileToIndex(filePath, fileName);
    // [BOSS DIRECTIVE 2026-09-24] Internal QA/check/evidence files must NEVER reach the chatroom.
    const _INTERNAL_FILE_RE = /(^|[\\/\\])(_|chk-|stt-|filter-|win-full|probe[-_]|cdp-|qa-|evidence-|verify-|audit-)[^\\/\\]*$/i;
    if (_INTERNAL_FILE_RE.test(String(filePath || "")) || _INTERNAL_FILE_RE.test(String(fileName || ""))) {
      logger.debug(`[ToolExecutor] Internal file NOT pushed to chatroom: ${fileName || filePath}`);
      return;
    }
    // [P3-171 2026-11-01] SHARED internal-artifact guard — mission journals,
    // test files, state/lock/log files (any path under missions/AME, or names
    // like FINDINGS.md / journal.md / test_* / *.log) never become chat cards.
    // Same source of truth as the workspace output watcher (delivery-guard.js).
    try {
      const _dg = require("../runtime/delivery-guard");
      if (_dg.isInternalArtifact(filePath || "") || _dg.isInternalArtifact(fileName || "")) {
        logger.debug(`[ToolExecutor] Internal artifact NOT pushed to chatroom: ${fileName || filePath}`);
        return;
      }
      // [2026-12-16] Scratch .txt dumps (src-tree.txt, leaklines.txt, rm-sec1.txt …)
      // are internal work files, not deliverables. Only a .txt in a deliverables
      // zone (workspace/output, Desktop, Downloads, Documents) may become a chat card.
      if (typeof _dg.isScratchTextDump === "function" && _dg.isScratchTextDump(filePath || "")) {
        logger.debug(`[ToolExecutor] Scratch text dump NOT pushed to chatroom: ${fileName || filePath}`);
        return;
      }
    } catch (_dgErr) { /* expected: delivery-guard is optional — guard must never block delivery */ }
    // [BOSS DIRECTIVE 2026-10-22] Chatroom cards are reserved for user-facing
    // deliverables (media/documents). Code, test files, bench dumps and other
    // intermediates go to the file index silently — they must NOT flood the
    // chatroom ("test files everywhere, terrible UX, looks broken" — Boss).
    const _cardExt = (String(fileName || filePath || "").toLowerCase().split(".").pop() || "");
    const _CHAT_CARD_EXTS = new Set([
      "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic",
      "pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "pages", "numbers", "key",
      "mp3", "wav", "m4a", "aac", "flac", "ogg",
      "mp4", "mov", "webm", "avi", "mkv",
      "md", "txt", "csv",
    ]);
    if (!_CHAT_CARD_EXTS.has(_cardExt)) {
      logger.debug(`[ToolExecutor] Non-deliverable (.${_cardExt}) NOT pushed to chatroom: ${fileName || filePath}`);
      return;
    }
    if (!this.onFileSaved) return;
    try {
      const boundary = require("../runtime/util/boundary-fs");
      if (!boundary.exists(filePath)) return;
      const buf = boundary.read(filePath);
      if (buf.length > 50 * 1024 * 1024) {
        logger.debug(
          `[ToolExecutor] File too large to push to chat (${Math.round(buf.length / 1024)}KB): ${fileName}`,
        );
        return;
      }
      // Dedup: prevent duplicate pushes of the same file within a short window
      if (!this.__pushedFiles) this.__pushedFiles = new Map();
      const _dedupKey = `${filePath}::${buf.length}`;
      const _now = Date.now();
      const _lastPush = this.__pushedFiles.get(_dedupKey);
      if (_lastPush && (_now - _lastPush) < 15000) {
        logger.debug(`[ToolExecutor] Skip duplicate push: ${fileName} (pushed ${_now - _lastPush}ms ago)`);
        return;
      }
      this.__pushedFiles.set(_dedupKey, _now);
      if (this.__pushedFiles.size > 100) {
        const _cutoff = _now - 60000;
        for (const [k, t] of this.__pushedFiles) {
          if (t < _cutoff) this.__pushedFiles.delete(k);
        }
      }
      await this.onFileSaved(
        filePath,
        fileName || require("path").basename(filePath),
        buf,
      );
    } catch (e) {
      logger.debug("[ToolExecutor] _notifyFileSaved error:", e.message);
    }
  }

  // ── Get MIME type from file extension ──────────────────────────────────────
  // Single owner: src/media/mime-types.js (inline 17-entry mimeMap deleted).
  ToolExecutor.prototype._getMimeType = (filePath) => mimeFor(filePath);

  // ── VRAM thresholds for keep_alive (unload delay after use) ────────────────
  // Large VLM (≥10GB): immediate unload — never stay resident
  // Medium model (4–10GB): 2 min residency then auto-unload
  // Small model (<4GB): 5 min residency (fast to reload anyway)
ToolExecutor.prototype._ollamaKeepAlive = (modelName, installedModels) => {
    const meta = (installedModels || []).find((m) => m.name === modelName);
    const sizeBytes = meta?.size || 0;
    const sizeGB = sizeBytes / 1e9;
    if (sizeGB >= 10) return "0"; // large VLM — release VRAM immediately
    if (sizeGB >= 4) return "2m"; // medium — 2 minutes
    return "5m"; // small — 5 minutes
  }

}

module.exports = { applyCreativeIoInfra };
