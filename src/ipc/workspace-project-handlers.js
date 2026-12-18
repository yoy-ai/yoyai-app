/**
 * Workspace, Project & Chat History IPC Handlers
 * Extracted from main.js — Wave 3 monolith refactor
 */
const path = require("path");
const wfs = require("./workspace-fs");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger");
const { shell } = require("electron");

// ── Bounded degraded trail (AME W1109 timer/error-leak sweep) ────────────────
// These handlers sit on the BOOT path (chat-history restore) and on the Memory
// Tab poll loop (workspace stats). A swallowed failure there was previously
// indistinguishable from "genuinely zero data" — the renderer painted 0 chats /
// 0 memories and the cause never surfaced. Every catch below now reports one
// bounded, de-duplicated line. Error *messages* are deliberately never logged:
// they can embed user paths / note text. Only the machine-readable code is kept.
const _WPH_TRAIL_CAP = 6;
const _wphTrailSeen = new Set();
let _wphTrailCount = 0;
function _wphCode(err) {
  if (!err) return "none";
  const code = err.code || err.name || (err.constructor && err.constructor.name) || "Error";
  return String(code).slice(0, 40);
}
const _wphDegraded = {
  report(site, err) {
    try {
      const code = _wphCode(err);
      const key = site + "|" + code;
      if (_wphTrailSeen.has(key)) return null;
      if (_wphTrailCount >= _WPH_TRAIL_CAP) return null;
      _wphTrailSeen.add(key);
      _wphTrailCount++;
      const line = "[WorkspaceProject] " + site + " degraded (" + code + ")";
      logger.warn(line);
      return line;
    } catch (e) {
      return null;
    }
  },
};

function registerWorkspaceProjectHandlers(ipcMain, deps) {
  const {
    WORKSPACE_DIR,
    DATA_DIR,
    getDATA_DIR,
    memorySystem,
    getMemorySystem,
    getChatroomRelay,
    getPath,
  } = deps;

  // Lazy DATA_DIR resolution (module loads before app.whenReady sets DATA_DIR)
  const _lazyDataDir = () => (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR);

  // Resolve the live memory system — prefer the getter because the direct ref
  // was captured at module-load time (before initMemorySystem() resolved).
  const _getMemory = () => {
    if (typeof getMemorySystem === "function") {
      try { return getMemorySystem(); } catch (e) { _wphDegraded.report("memory.getter", e); }
    }
    return memorySystem || null;
  };

  // Real DCI memory stats — the SINGLE source of truth for chat/fact counts.
  // The DCI store scans its corpus (.jsonl conversation files) directly, so
  // sessionCount/factCount/totalSizeMB are accurate regardless of legacy paths.
  async function _getDciStats() {
    try {
      const ms = _getMemory();
      if (ms && typeof ms.getStats === 'function') {
        return await ms.getStats();
      }
    } catch (e) {
      // fall through to legacy computation — non-fatal, but no longer silent
      _wphDegraded.report("dci.stats", e);
    }
    return null;
  }

  ipcMain.handle("get-workspace-stats", async () => {
    try {
      const dataDir = (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR);
      const memoriesPath = memorySystem?.memoriesPath || getPath("memories", dataDir);
      const chatHistoryFile = getPath("chatHistory", dataDir);
      const skillsDir = getPath("skills", dataDir);
      const projectsDir = getPath("projects", dataDir);
      // Entity/fact files — dci-corpus facts + memories metadata
      const entityFile = path.join(getPath("dciCorpus", dataDir), "desktop.facts.json");
      const entityFile2 = path.join(memoriesPath, "_metadata.json");

      const ctx = { dataDir, memoriesPath, getPath };

      const memoriesCount = _countMemories(ctx);
      const entityCount = _countEntities(entityFile, entityFile2);
      const chatCount = _countChats(chatHistoryFile);
      const totalMemFiles = _countMemFiles(ctx);

      const ms = _getMemory();
      const semanticReady = ms?.semanticSearch?.modelReady === true;
      const semanticFail = ms?.semanticSearch?._failReason || null;

      const emotionalState = _readEmotionalState();
      const relationshipState = _readRelationshipState();

      // ── OVERRIDE with REAL DCI store stats when available ─────────────────
      // The DCI store scans its live corpus, so these are authoritative.
      const dci = await _getDciStats();
      let finalChats = chatCount;
      let finalEntities = entityCount;
      if (dci && Number.isFinite(dci.sessionCount)) finalChats = dci.sessionCount;
      if (dci && Number.isFinite(dci.factCount)) finalEntities = dci.factCount;
      // totalSizeMB from the store feeds storageMB below (rounded 2dp); memoriesCount keeps lesson count — no override needed.

      // Total storage: profile + workspace + dci-corpus + vectors (exclude system/)
      // Accumulate bytes across ALL zones, then round ONCE — never sum rounded floats.
      let storageBytes = 0;
      for (const zone of ["profile", "workspace", "dci-corpus", "vectors"]) {
        storageBytes += _dirSizeBytes(path.join(dataDir, zone));
      }
      let storageMB = +(storageBytes / (1024 * 1024)).toFixed(2);

      // If the DCI store reports a corpus size that's larger than our zone walk
      // (e.g. vectors live elsewhere), prefer the larger / authoritative value.
      if (dci && Number.isFinite(dci.totalSizeMB) && dci.totalSizeMB > storageMB) {
        storageMB = dci.totalSizeMB;
      }

      return {
        chats: finalChats, memories: memoriesCount, entities: finalEntities, memFiles: totalMemFiles,
        skills: _countItems(skillsDir), projects: _countItems(projectsDir), storageMB,
        // Alias fields the renderer can consume directly (DCI-native names)
        sessionCount: finalChats, factCount: finalEntities, totalSizeMB: storageMB,
        path: dataDir,
        semanticSearch: { ready: semanticReady, failReason: semanticFail },
        emotionalState, relationshipState,
      };
    } catch (e) {
      return {
        chats: 0, memories: 0, skills: 0, projects: 0, storageMB: 0,
        sessionCount: 0, factCount: 0, totalSizeMB: 0,
        path: (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR),
        semanticSearch: { ready: false, failReason: e.message },
        emotionalState: null, relationshipState: null
      };
    }
  });

  ipcMain.handle("create-project", (event, projectName) => {
    try {
      if (!projectName || typeof projectName !== "string") return { error: "Invalid name" };
      const slug = projectName.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").slice(0, 40).replace(/^-|-$/g, "") || "project-" + Date.now();
      const projectPath = path.join(WORKSPACE_DIR, "projects", slug);
      const memPath = path.join(WORKSPACE_DIR, "memory", "projects", slug);
      for (const dir of [path.join(projectPath, "files"), path.join(projectPath, "exports"), path.join(projectPath, "assets"), memPath]) {
        if (!wfs.exists(dir)) wfs.mkdirp(dir);
      }
      // Create-only write: re-creating an existing project must not clobber its notes.md.
      wfs.writeIfAbsent(path.join(projectPath, "notes.md"), `# ${projectName}\n\n_Created: ${new Date().toLocaleDateString()}_\n\n`);
      shell.openPath(projectPath);
      return { success: true, slug, path: projectPath };
    } catch (e) { return { error: e.message }; }
  });

  ipcMain.handle("list-projects", () => {
    try {
      const projectsDir = path.join(WORKSPACE_DIR, "projects");
      if (!wfs.exists(projectsDir)) return [];
      // One stat per entry, reused for both the isDirectory() filter and birthtime.
      // A project vanishing mid-scan is skipped, not fatal to the whole list.
      return wfs.readDir(projectsDir)
        .map((slug) => ({ slug, full: path.join(projectsDir, slug), st: wfs.statOf(path.join(projectsDir, slug)) }))
        .filter((p) => p.st && p.st.isDirectory())
        .map((p) => ({
          slug: p.slug,
          path: p.full,
          hasNotes: wfs.exists(path.join(p.full, "notes.md")),
          created: p.st.birthtime,
        }))
        .sort((a, b) => new Date(b.created) - new Date(a.created));
    } catch (e) { return []; }
  });

  ipcMain.handle("get-last-usage", () => {
    // Return usage WITHOUT nulling it — user should be able to check multiple times
    const u = deps._yoyLastUsage;
    return u || null;
  });

  // v1.5.214: rich-card history restore — verify a persisted file still exists
  // before the renderer re-renders its card. Read-only existence check; no data leaves.
  ipcMain.handle("file-exists", (_e, p) => {
    try {
      if (typeof p !== "string" || !p.trim()) return false;
      // The ONLY path in this module that originates from the renderer. It is read-only:
      // isFile() returns false for anything unreadable and never throws, so a bad or
      // hostile value cannot turn into an error path. No directory walk, no write, no read.
      return wfs.isFile(p, (err) => _wphDegraded.report("fileExists.probe", err));
    } catch (e) {
      _wphDegraded.report("fileExists.probe", e);
      return false;
    }
  });

  ipcMain.handle("memory-ready", () => {
    return { ready: !!global._memoryReady, hasSystem: !!memorySystem };
  });

  // 2026-11-08: single source of truth for boot history length.
  // Previously hard-coded 100 in 3 places -> long conversations appeared lost.
  const HISTORY_LOAD_MAX = 2000;

  // 2026-11-08 (Boss blocker): BOOT EVIDENCE LOG.
  // "chat history disappears after restart" was undiagnosable because the boot
  // render left no trace of WHICH source/path supplied the messages. We now log
  // exactly one line per boot-render so any future regression is provable:
  //   [History] boot served N msgs (source=..., topic=...)
  // A zero-length serve while the on-disk topic file has messages is logged as
  // ERROR (that is the "blank chatroom" signature, never silent).
  let _bootHistLogged = false;
  const _logBootServe = (source, msgs, topicId, diskCount) => {
    try {
      if (_bootHistLogged) return;
      _bootHistLogged = true;
      const n = Array.isArray(msgs) ? msgs.length : 0;
      const d = typeof diskCount === "number" ? diskCount : "?";
      const line = `[History] boot served ${n} msgs (source=${source}, topic=${topicId || "home"}, disk=${d})`;
      if (n === 0) logger.error(line + " — EMPTY while disk may have data");
      else logger.info(line);
    } catch (e) { console.error("[History] boot log failed: " + (e && e.message ? e.message : e)); }
  };
  const _countDiskMsgs = () => {
    try {
      const dd = (typeof getDATA_DIR === "function" ? getDATA_DIR() : DATA_DIR);
      const topicsDir = getPath("topics", dd);
      let activeId = "home";
      const metaFile = path.join(topicsDir, "meta.json");
      if (wfs.exists(metaFile)) {
        const meta = wfs.readJson(metaFile);
        if (meta && typeof meta.activeTopicId === "string" && meta.activeTopicId) activeId = meta.activeTopicId;
      }
      const histFile = path.join(topicsDir, activeId, "history.json");
      if (!wfs.exists(histFile)) return 0;
      const data = wfs.readJson(histFile);
      const msgs = Array.isArray(data.messages) ? data.messages : [];
      return msgs.length;
    } catch (_) {
      return -1;
    }
  };

  ipcMain.handle("get-chat-history", async () => {
    // ── TOPIC-ERA SOURCE OF TRUTH (fix 2026-09-04) ──────────────────────────
    // relay.history is an in-memory array that is EMPTY (or DCI-corpus-restored
    // stale data) after every restart. The real chat history lives in
    // topics/<activeTopicId>/history.json. Rendering relay.history at boot was
    // the root cause of "restart shows old history + no HOME until manual
    // topic kick". Read the active topic's persisted history instead.
    //
    // READINESS GATE: this handler is called at renderer DOMContentLoaded —
    // potentially BEFORE relay.init() finishes (main.js fires it un-awaited,
    // and _initTopics() completes only part-way through init). Waiting here
    // (up to 8s) guarantees the renderer's one-shot boot render gets the real
    // topic history instead of falling through to the empty legacy array.
    const deadline = Date.now() + 8000;
    let relay = null;
    while (Date.now() < deadline) {
      relay = (typeof getChatroomRelay === "function" ? getChatroomRelay() : null);
      if (relay && relay.topicManager) break;
      // Also wait on the relay's own readiness promise if it is mid-init
      if (relay && typeof relay._relayReady?.then === "function") {
        await Promise.race([relay._relayReady, new Promise((res) => setTimeout(res, 200))]);
      } else {
        await new Promise((res) => setTimeout(res, 50));
      }
    }
    // ── DETERMINISTIC DISK FALLBACK (fix 2026-10-15) ────────────────────────
    // ROOT CAUSE of "restart shows 好耐之前嘅嘢" (stale history): the old tail
    // fell through to `relay.history` — the legacy in-memory array, populated
    // from profile/chat_history.json (last written months ago). When the relay
    // was slow to init, the renderer painted that stale legacy array instead of
    // the live topic file. This helper reads topics/<activeTopicId>/history.json
    // DIRECTLY from disk (meta.json is the source of truth for the active topic),
    // making boot restore immune to relay-init timing.
    const _readTopicHistoryFromDisk = () => {
      try {
        const dd = (typeof getDATA_DIR === "function" ? getDATA_DIR() : DATA_DIR);
        if (!dd) return null;
        const topicsDir = getPath("topics", dd);
        const metaFile = path.join(topicsDir, "meta.json");
        let activeId = "home";
        if (wfs.exists(metaFile)) {
          try {
            const meta = wfs.readJson(metaFile);
            if (meta && typeof meta.activeTopicId === "string" && meta.activeTopicId) activeId = meta.activeTopicId;
          } catch (e) { _wphDegraded.report("topics.metaParse", e); }
        }
        const histFile = path.join(topicsDir, activeId, "history.json");
        if (!wfs.exists(histFile)) return null;
        const data = wfs.readJson(histFile);
        const msgs = Array.isArray(data.messages) ? data.messages : (Array.isArray(data) ? data : []);
        return msgs.length > 0 ? msgs.slice(-HISTORY_LOAD_MAX) : null;
      } catch (_) {
        return null;
      }
    };

    if (relay && relay.topicManager) {
      try {
        const activeId = relay._activeTopicId || relay.topicManager.getActiveTopicId();
        if (activeId) {
          const loaded = relay.topicManager.loadTopicHistory(activeId);
          const msgs = (loaded && loaded.history) || (Array.isArray(loaded) ? loaded : []);
          if (Array.isArray(msgs) && msgs.length > 0) {
            const out = msgs.slice(-HISTORY_LOAD_MAX);
            _logBootServe("relay.topicManager", out, activeId, _countDiskMsgs());
            return out;
          }
        }
      } catch (e) { _wphDegraded.report("topics.loadHistory", e); }
    }
    // Disk fallback — deterministic, timing-immune. Stale legacy array is NEVER
    // served while a topic file exists.
    const _diskMsgs = _readTopicHistoryFromDisk();
    if (Array.isArray(_diskMsgs) && _diskMsgs.length > 0) {
      _logBootServe("disk-fallback", _diskMsgs, null, _diskMsgs.length);
      return _diskMsgs;
    }
    // Last resort: legacy in-memory array (pre-topics data only, no topic file)
    if (relay && Array.isArray(relay.history) && relay.history.length > 0) {
      const out = relay.history.slice(-HISTORY_LOAD_MAX);
      _logBootServe("relay.history(legacy)", out, null, _countDiskMsgs());
      return out;
    }
    _logBootServe("empty", [], null, _countDiskMsgs());
    return [];
  });

  ipcMain.handle("clear-chat-history", () => {
    const cr = getChatroomRelay();
    if (!cr) return { success: true, cleared: 0 };
    // D23-F001: clearing only the in-memory relay.history was INEFFECTIVE — the
    // canonical store is topics/<activeTopicId>/history.json (the file
    // get-chat-history reads first), and relay.saveHistory()'s empty-write guard
    // refuses the empty overwrite, so cleared messages reappeared on reload and
    // derived .backup.N copies survived. Remove the canonical file + backups
    // explicitly via the TopicManager before touching the legacy array.
    let cleared = 0;
    try {
      const tm = cr.topicManager;
      const activeId = cr._activeTopicId || (tm && tm.getActiveTopicId && tm.getActiveTopicId()) || "home";
      if (tm && typeof tm.clearTopicHistory === "function") {
        const r = tm.clearTopicHistory(activeId);
        cleared = (r && r.cleared) || 0;
      }
    } catch (e) {
      // fall through to legacy clear — topic store failure is now visible
      _wphDegraded.report("clearHistory.topicManager", e);
    }
    cr.history = [];
    try { cr.saveHistory(); } catch (e) { _wphDegraded.report("clearHistory.saveLegacy", e); }
    return { success: true, cleared };
  });
}

// ── get-workspace-stats single owners (debt row: CC45@L83 → thin sequencer) ──
// Each zone of the former 150-line inline handler is ONE module-level owner
// with an explicit ctx/args; bodies are verbatim relocations, behaviour and
// trail literals unchanged (pinned by workspace-project-handlers-degraded-trail.test.js).
const _countItems = (dir) => wfs.countIn(dir, (f) => !f.startsWith(".") && !f.startsWith("_"));

// dirSizeBytes: accumulate raw BYTES, then round ONCE at the end.
// Do NOT round per-zone then sum — summing rounded floats produces
// artifacts like 1272.3000000000002.
const _dirSizeBytes = (dir) =>
  wfs.walk(dir, {
    mode: "bytes",
    onError: (e, site) => {
      if (site === "stat") _wphDegraded.report("dirSize.stat", e);
      else _wphDegraded.report("dirSize.readdir", e);
    },
  });

// Memories count — DCI knowledge units (lessons + facts + entities + corrections)
// Fall back to legacy lesson_*.md files when DCI dirs are absent.
function _countMemories(ctx) {
  let memoriesCount = 0;
  const dciBase = ctx.getPath("memoryDci", ctx.dataDir);
  const dciLearning = path.join(dciBase, "learning");
  const dciLongTerm = path.join(dciBase, "long-term");
  const dciEntities = path.join(dciBase, "graph", "entities");
  const dciCorrections = path.join(dciBase, "corrections");
  if (wfs.exists(dciBase)) {
    const countMd = (dir) => wfs.countIn(dir, (f) => f.endsWith(".md") || f.endsWith(".json"));
    memoriesCount = countMd(dciLearning) + countMd(dciLongTerm) + countMd(dciEntities) + countMd(dciCorrections);
  } else if (wfs.exists(ctx.memoriesPath)) {
    memoriesCount = wfs
      .readDir(ctx.memoriesPath, (e) => _wphDegraded.report("memories.legacyCount", e))
      .filter((f) => f.startsWith("lesson_") && f.endsWith(".md")).length;
  }
  return memoriesCount;
}

// Entity count — from facts/entities files
function _countEntities(entityFile, entityFile2) {
  let entityCount = 0;
  for (const ef of [entityFile, entityFile2]) {
    if (!ef || !wfs.exists(ef)) continue;
    try { const data = wfs.readJson(ef); if (data?.entities) { entityCount = Object.keys(data.entities).length; break; } else if (data?.facts) { entityCount = Array.isArray(data.facts) ? data.facts.length : Object.keys(data.facts).length; break; } else if (Array.isArray(data)) { entityCount = data.length; break; } } catch (e) { _wphDegraded.report("entities.parse", e); }
  }
  return entityCount;
}

// Chat count — count unique conversations (grouped by channel/session)
function _countChats(chatHistoryFile) {
  let chatCount = 0;
  if (wfs.exists(chatHistoryFile)) {
    try {
      const hist = wfs.readJson(chatHistoryFile);
      if (Array.isArray(hist)) {
        chatCount = hist.length;
      } else if (hist?.messages && Array.isArray(hist.messages)) {
        const channels = new Set();
        for (const m of hist.messages) {
          if (m.channel) channels.add(m.channel);
        }
        chatCount = channels.size > 0 ? channels.size : hist.messages.length;
      }
    } catch (e) { _wphDegraded.report("chatHistory.parse", e); }
  }
  return chatCount;
}

function _countMemFiles(ctx) {
  const dciCorpusFiles = wfs.countIn(ctx.getPath("dciCorpus", ctx.dataDir), (f) => f.endsWith(".jsonl") || f.endsWith(".json"));
  return (
    wfs.walk(ctx.memoriesPath, {
      mode: "files",
      extensions: [".json", ".md"],
      onError: (e, site) => {
        if (site === "stat") _wphDegraded.report("memFiles.stat", e);
        else _wphDegraded.report("memFiles.readdir", e);
      },
    }) + dciCorpusFiles
  );
}

// [P2 2026-08-23] Emotional + Relationship state for Memory Tab display.
// Read both DCI long-term files (canonical per-agent path) and expose a
// compact summary so the Memory Tab can show YOY's current feeling +
// relationship stage alongside storage stats.
function _readEmotionalState() {
  try {
    const EmotionalEngine = require("../runtime/sdk/memory/emotional-engine.js");
    const es = EmotionalEngine.load();
    return {
      emotion: es?.currentEmotion || "calm",
      intensity: es?.emotionIntensity ?? 0,
      lastUpdate: es?.lastUpdate || null,
    };
  } catch (e) { _wphDegraded.report("emotional.load", e); return null; }
}

function _readRelationshipState() {
  try {
    const RelationshipEngine = require("../runtime/sdk/memory/relationship-engine.js");
    const rs = RelationshipEngine.load();
    if (rs) {
      const stage = RelationshipEngine.getStage(rs.sessionCount || 0);
      return {
        sessionCount: rs.sessionCount || 0,
        stageId: stage?.id || null,
        stageName: stage?.name || null,
        lastSeen: rs?.lastSeen || null,
      };
    }
  } catch (e) { _wphDegraded.report("relationship.load", e); }
  return null;
}

module.exports = { registerWorkspaceProjectHandlers };
