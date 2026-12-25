/**
 * Knowledge IPC Handlers
 * Handles: knowledge-list, knowledge-delete, knowledge-clear, memory-stats
 * Dependencies: DATA_DIR, getPath, getWorkspaceDir
 *
 * PHASE 1 FIX: Now reads from the real DCI memory system instead of the
 * dead KNOWLEDGE.md file. Data sources:
 *   - Long-term facts: dci-memory/long-term/*.md
 *   - Learned lessons: dci-memory/learning/*.md

 *   - Shared learning: ~/YOY/shared-knowledge/learning/*.md
 */
const path = require("path");
const { getPath } = require("../runtime/paths");
const os = require("os");
const boundary = require("../runtime/util/boundary-fs");

// [usr 2026-12-23] Deleting/clearing knowledge changes what the user has
// ALREADY given us, but nothing dropped the USR knowledge cache — the prompt
// could keep listing a deleted file for up to 60s. Reuses the existing
// never-throwing invalidateSafe() (no new layer).
function _usrInvalidate() {
  try {
    require("../runtime/sdk/user-situation-registry").invalidateSafe();
  } catch (e) {
    console.debug("[usr] knowledge invalidate skipped:", (e && e.message) || e); // fail-open
  }
}

// ── Guarded filesystem owners ────────────────────────────────────────────────
// Every path below is derived at runtime from the resolved DCI memory root
// (getPath("memoryDci", …)) or from a directory listing beneath it, so it is
// non-literal BY CONSTRUCTION — a string literal cannot express it. This module
// used to carry 16 bare fs call sites, each re-raising the same unresolved
// warning and each free to drift from its siblings. All traffic now goes
// through these five owners, so there is exactly one place per primitive where
// the non-literal path decision is made and justified.
function _exists(p) {
  return boundary.exists(p);
}
function _stat(p) {
  return boundary.stat(p);
}
function _readText(p) {
  return boundary.read(p, "utf8");
}
function _listDir(p) {
  return boundary.readdir(p);
}
function _unlink(p) {
  return boundary.remove(p);
}

function _getDCIBase(getDATA_DIR) {
  // Per-agent DCI memory lives under the agent's data dir:
  //   {dataDir}/profile/memories/dci  (canonical since the 8/11 path migration)
  // [Wave 2 Legacy Cleanup] Single source of truth: resolve via dci-index.js.
  // Legacy shared path (~/YOY/workspace/dci-memory) removed — empty since migration,
  // and all three agents have canonical data. Resolver falls back to platform default.
  try {
    const dci = require("../runtime/sdk/dci-index.js");
    if (dci.DCI_DIRS && dci.DCI_DIRS.facts) return path.dirname(dci.DCI_DIRS.facts);
  } catch (e) {
    console.warn("[KB-IPC] dci-index resolver unavailable — falling back to platform-default DCI path:", e.message);
  }
  // Defensive fallback (dci-index unavailable — e.g. unit tests): platform default
  try {
    const dataDir = typeof getDATA_DIR === "function" ? getDATA_DIR() : null;
    if (dataDir) return getPath("memoryDci", dataDir);
  } catch (e) {
    console.warn("[KB-IPC] getDATA_DIR() failed — using platform-default DCI path:", e.message);
  }
  return getPath("memoryDci", path.join(os.homedir(), "Library", "Application Support", "YOY AI"));
}

// ── Single owner for DCI category directory arithmetic ───────────────────────
// Was 16 duplicated path.join(dciBase, …) derivations spread over four handlers
// ("long-term" x5, "learning" x5, "graph/entities" x5, "corrections" x1). Every
// new sink meant editing all of them, and any one drifting would read or delete
// from a different directory than its siblings — a delete is unrecoverable.
// The map is frozen so no handler can mutate the canonical layout at runtime.
const DCI_SUBDIRS = Object.freeze({
  fact: ["long-term"],
  lesson: ["learning"],
  entity: ["graph", "entities"],
  correction: ["corrections"],
});

// knowledge-delete / knowledge-clear their own vocabularies; both resolve to the
// canonical keys above rather than re-deriving paths.
const DELETABLE_CATEGORIES = Object.freeze(["fact", "lesson", "entity"]);
const CLEARABLE_CATEGORIES = Object.freeze({ facts: "fact", lessons: "lesson" });

function _dciDir(dciBase, category) {
  const parts = DCI_SUBDIRS[category];
  // Unknown category is a programming error, not user input: refuse loudly.
  // Resolving to the DCI root instead would make a clear/delete sweep the whole
  // memory store. Every call site is inside try/catch honouring IRON RULE 4, so
  // this degrades to a per-request error, never a failed boot.
  if (!parts) throw new Error('_dciDir: unknown DCI category "' + category + '"');
  return path.join(dciBase, ...parts);
}

// Extract a meaningful title from a lesson/fact markdown file.
// Some legacy files are auto-named `lesson_<timestamp>` with a first line of
// `# lesson <timestamp>` — those are meaningless to users. Prefer the first
// real heading, or a `Task:`/`**Summary:**` line, or the filename-derived title.
function _extractMeaningfulTitle(fileName, content) {
  const lines = (content || "").split("\n");
  // 1. First non-empty heading that isn't a bare `# lesson <digits>` or `# Failure: error`
  for (const line of lines) {
    const m = line.match(/^#+\s+(.+)/);
    if (m) {
      const t = m[1].trim();
      if (!/^lesson\s+\d+$/i.test(t) && !/^failure:\s*error/i.test(t) && t.length > 2) {
        return t.substring(0, 120);
      }
    }
  }
  // 2. Look for a Task:/Summary:/Lesson: line
  for (const line of lines) {
    const m = line.match(/^(?:Task|Summary|Lesson|Learning|Insight|Key takeaway)\s*[:：]\s*(.+)/i);
    if (m && m[1].trim().length > 3) {
      return m[1].trim().substring(0, 120);
    }
  }
  // 3. Failure/error records — use the first error line as the title
  if (/^failure_error_/i.test(fileName)) {
    for (const line of lines) {
      const t = line.trim();
      if (t && !t.startsWith("#") && !t.startsWith("*") && t.length > 5 && t.length < 100) {
        return ("System: " + t).substring(0, 120);
      }
    }
    return "System error record";
  }
  // 4. Fall back to the filename, prettified
  const base = fileName
    .replace(/\.(md|json)$/i, "")
    .replace(/^lesson_\d+$/i, "Lesson")
    .replace(/^failure_error_\d+$/i, "Lesson")
    .replace(/[-_]+/g, " ");
  return (base || "Lesson").substring(0, 120);
}

function _readMarkdownFiles(dir, maxFiles = 200) {
  const results = [];
  if (!_exists(dir)) return results;
  try {
    const files = _listDir(dir)
      .filter((f) => f.endsWith(".md") || f.endsWith(".json"))
      .sort((a, b) => {
        try {
          return _stat(path.join(dir, b)).mtimeMs - _stat(path.join(dir, a)).mtimeMs;
        } catch {
          return 0;
        }
      })
      .slice(0, maxFiles);
    for (const f of files) {
      try {
        const fp = path.join(dir, f);
        const content = _readText(fp).trim();
        const stat = _stat(fp);
        results.push({
          id: f,
          title: _extractMeaningfulTitle(f, content),
          preview: content.substring(0, 200),
          source: path.basename(path.dirname(fp)),
          modified: stat.mtime.toISOString(),
          size: stat.size,
        });
      } catch (e) {
        console.warn("[KB-IPC] skip unreadable knowledge file:", f, e.message);
      }
    }
  } catch (e) {
    console.warn("[KB-IPC] knowledge dir not readable:", dir, e.message);
  }
  return results;
}

function _countDir(dir) {
  try {
    return _listDir(dir).filter((f) => f.endsWith(".md") || f.endsWith(".json")).length;
  } catch {
    return 0;
  }
}

function register(ipcMain, deps) {
  const { getDATA_DIR, getMemorySystem, memorySystem } = deps;
  // Prefer the getter (fixed: memorySystem was null at register time because
  // initMemorySystem() runs async after app.whenReady). Fall back to direct ref.
  const _getMemory = () => {
    if (typeof getMemorySystem === "function") {
      try {
        return getMemorySystem();
      } catch {
        /* expected — getter may throw pre-init; memorySystem fallback below */
      }
    }
    return memorySystem || null;
  };

  // ── knowledge-list: Read from DCI memory system ───────────────────────────
  ipcMain.handle("knowledge-list", async (_evt, opts = {}) => {
    try {
      const dciBase = _getDCIBase(getDATA_DIR);
      const category = opts.category || "all"; // all | facts | lessons | entities

      const entries = [];

      if (category === "all" || category === "facts") {
        entries.push(..._readMarkdownFiles(_dciDir(dciBase, "fact")).map((e) => ({ ...e, type: "fact" })));
      }

      if (category === "all" || category === "lessons") {
        // Primary: per-agent DCI learning dir (canonical since 8/11 migration)
        // NOTE: reuses the already-resolved `dciBase` instead of calling
        // _getDCIBase(getDATA_DIR) a second time — the duplicate resolution could
        // return a different root than the facts branch read from.
        entries.push(..._readMarkdownFiles(_dciDir(dciBase, "lesson")).map((e) => ({ ...e, type: "lesson" })));
        // Secondary: shared knowledge hub (HQ-only, symlinked or direct)
        const sharedLearningDir = path.join(os.homedir(), "YOY", "shared-knowledge", "learning");
        if (_exists(sharedLearningDir)) {
          const seen = new Set(entries.map((e) => e.id));
          for (const e of _readMarkdownFiles(sharedLearningDir)) {
            if (!seen.has(e.id)) entries.push({ ...e, type: "lesson" });
          }
        }
      }

      if (category === "all" || category === "entities") {
        entries.push(..._readMarkdownFiles(_dciDir(dciBase, "entity"), 100).map((e) => ({ ...e, type: "entity" })));
      }

      // Sort by modified date (newest first)
      entries.sort((a, b) => new Date(b.modified) - new Date(a.modified));

      return { entries, total: entries.length };
    } catch (e) {
      return { entries: [], error: e.message };
    }
  });

  // ── knowledge-delete: Delete a specific knowledge file ────────────────────
  ipcMain.handle("knowledge-delete", async (_evt, opts = {}) => {
    try {
      const dciBase = _getDCIBase(getDATA_DIR);
      let { category, id } = opts;

      // D24-F001: knowledge ids are ALWAYS plain filenames from a directory
      // listing. Reject any path separator or parent ref BEFORE touching the
      // filesystem — a bare startsWith() containment check is bypassable by a
      // sibling directory sharing the prefix (e.g. "long-term-evil").
      if (
        typeof id !== "string" ||
        id.length === 0 ||
        id === "." ||
        id === ".." ||
        id.includes("/") ||
        id.includes("\\")
      ) {
        return { success: false, error: "Invalid id" };
      }

      // Auto-detect category by searching all directories if not provided
      if (!category) {
        for (const cat of DELETABLE_CATEGORIES) {
          if (_exists(path.join(_dciDir(dciBase, cat), id))) {
            category = cat;
            break;
          }
        }
      }

      if (!DELETABLE_CATEGORIES.includes(category)) {
        return { success: false, error: "Entry not found in any category" };
      }
      const targetDir = _dciDir(dciBase, category);

      const filePath = path.join(targetDir, id);
      // D24-F001: separator-aware containment. Was a bare startsWith(targetDir),
      // which a sibling directory sharing the prefix could escape.
      if (!path.resolve(filePath).startsWith(path.resolve(targetDir) + path.sep)) {
        return { success: false, error: "Invalid path" };
      }
      if (!_exists(filePath)) return { success: false, error: "File not found" };

      _unlink(filePath);
      _usrInvalidate();
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── knowledge-clear: Clear all knowledge in a category ────────────────────
  ipcMain.handle("knowledge-clear", async (_evt, opts = {}) => {
    try {
      const dciBase = _getDCIBase(getDATA_DIR);
      const { category } = opts;

      const clearKey = CLEARABLE_CATEGORIES[category];
      if (!clearKey)
        return { success: false, error: "Invalid category — can only clear facts or lessons, not entities" };

      const targetDir = _dciDir(dciBase, clearKey);
      if (!_exists(targetDir)) return { success: true };

      const files = _listDir(targetDir).filter((f) => f.endsWith(".md") || f.endsWith(".json"));
      let deleted = 0;
      const failures = [];
      for (const f of files) {
        try {
          _unlink(path.join(targetDir, f));
          deleted++;
        } catch (e) {
          // [2026-11-24] This catch used to warn-and-continue into {success:true}: the Memory tab said
          // "cleared" while every file whose unlink refused stayed on disk. Same lie class factory-reset
          // fixed on 11-23 13:02 (memory-session-handlers: {success:false, incomplete:true, failures}).
          // A clear that could not finish is a failed clear — speak, and let the user retry.
          console.warn("[KB-IPC] skip undeletable file during clear:", f, e.message);
          failures.push({ path: path.join(targetDir, f), error: e.code || e.message });
        }
      }
      if (failures.length) {
        return {
          success: false,
          incomplete: true,
          deleted,
          failures,
          error: `knowledge clear incomplete: ${failures.length} of ${files.length} file(s) could not be deleted`,
        };
      }
      _usrInvalidate();
      return { success: true, deleted };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── memory-stats: Return aggregated stats from the DCI memory system ──────
  ipcMain.handle("memory-stats", async () => {
    try {
      const dciBase = _getDCIBase(getDATA_DIR);
      const graphDir = _dciDir(dciBase, "entity");
      const learningDir = _dciDir(dciBase, "lesson");
      const longTermDir = _dciDir(dciBase, "fact");
      const correctionsDir = _dciDir(dciBase, "correction");

      // Get recent lessons (last 5)
      const recentLessons = _readMarkdownFiles(learningDir, 5).map((e) => ({
        title: e.title,
        preview: e.preview,
        modified: e.modified,
      }));

      // Get graph entity breakdown by type
      const entityTypes = {};
      try {
        const files = _listDir(graphDir).filter((f) => f.endsWith(".md"));
        for (const f of files) {
          try {
            const content = _readText(path.join(graphDir, f));
            const typeMatch = content.match(/type:\s*(\w+)/i);
            const type = typeMatch ? typeMatch[1].toLowerCase() : "unknown";
            entityTypes[type] = (entityTypes[type] || 0) + 1;
          } catch (e) {
            console.warn("[KB-IPC] skip unparsable graph entity:", f, e.message);
          }
        }
      } catch {
        /* expected — graph/entities dir absent until first entity write */
      }

      // ── Real DCI store stats (authoritative chat/fact/storage counts) ─────
      // If the live memory system is available, prefer its numbers over the
      // legacy markdown dirs — it scans the actual .jsonl conversation corpus.
      let sessionCount = 0,
        factCount = 0,
        totalSizeMB = 0;
      // [2026-11-24 scan-success-after-catch] Set when the DCI stats read fails.
      // Without this the handler answered success:true with the three counters
      // silently at 0 — a locked/throwing DCI store was rendered to the user as
      // "you have no memories". A read failure is not a zero.
      let statsError = null;
      try {
        const ms = _getMemory();
        if (ms && typeof ms.getStats === "function") {
          const dci = await ms.getStats();
          if (dci) {
            sessionCount = dci.sessionCount || 0;
            factCount = dci.factCount || 0;
            totalSizeMB = dci.totalSizeMB || 0;
          }
        }
      } catch (e) {
        statsError = String((e && e.message) || e);
        console.warn("[KB-IPC] DCI getStats() failed — reporting degraded stats:", statsError);
      }

      const facts = _countDir(longTermDir);
      const entities = _countDir(graphDir);
      const lessons = _countDir(learningDir);
      const corrections = _countDir(correctionsDir);

      return {
        // A failed DCI read is NOT success and NOT zero: report the failure and
        // flag it, while still returning the dir-derived counts that DID succeed
        // so the panel can render what is actually known.
        success: !statsError,
        degraded: !!statsError,
        statsError: statsError || undefined,
        stats: {
          totalEntities: entities,
          totalLessons: lessons,
          totalFacts: facts,
          totalCorrections: corrections,
          entityTypes,
          recentLessons,
          dciPath: dciBase,
          // DCI-native authoritative fields (override legacy where present)
          sessionCount,
          factCount,
          totalSizeMB,
        },
        // Also expose at top level for renderer convenience
        entities,
        lessons,
        facts,
        corrections,
        memories: facts + entities,
        recentLessonsList: recentLessons,
        // Top-level authoritative aliases — the renderer prefers these
        chats: sessionCount,
        storageMB: totalSizeMB,
        sessionCount,
        factCount,
        totalSizeMB,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

module.exports = { register };
