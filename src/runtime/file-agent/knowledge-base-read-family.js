// carved from knowledge-base.js (read/getter family) - byte-verbatim method bodies, c643
// attached via Object.assign(KnowledgeBase.prototype, ...) in knowledge-base.js
const { getPath } = require("../../runtime/paths");
// [sync-fix 2026-11-06] carved bodies use path.* verbatim — bring the require.
const path = require("path");
const _tok = require("../sdk/multilingual-tokenizer.js");
const logger = require("../logger.js");
const boundary = require("../util/boundary-fs");

// [W1110-A65] single owner for the read-record shape (was 3 hand-copies in
// getById: direct fileId / exact filename / substring branches). Loads the
// full record JSON for a fid; on torn/unparsable disk state (expected —
// record files are user-written) leaves a bounded debug trail and returns
// null so the caller falls back to the thin index entry (citation still
// resolves).
function _readRecordFull(kb, fid, via) {
  const rp = path.join(kb._filesDir, `${fid}.json`);
  if (!boundary.exists(rp)) return null;
  try {
    return JSON.parse(boundary.read(rp, "utf8"));
  } catch (e) {
    // expected: record files are user-written disk, torn writes possible —
    // safe to ignore; null makes the caller serve the index-entry fallback.
    logger.debug(
      `[KnowledgeBase] record read failed for "${fid}"${via ? ` (${via})` : ""} — falling back to index entry (${e && e.message ? e.message : String(e)})`,
    );
    return null;
  }
}

module.exports = {
  list(opts = {}) {
    if (!this._ready) return [];
    const { type, tags, limit = 100 } = opts;

    return (
      Object.values(this._index)
        .filter((r) => !type || r.type === type)
        .filter((r) => !tags?.length || tags.some((t) => r.tags?.includes(t)))
        // [R13-F001] citation safety — never list a source that cannot be opened
        .filter((r) => !this._sourceMissing(r))
        .sort((a, b) => (b.ingestedAt || "").localeCompare(a.ingestedAt || ""))
        .slice(0, limit)
    );
  },
  getSourceStats(extraPaths = [], knowledgeDir = null, workspaceZones = []) {
    const records = Object.values(this._index);
    const sourceMap = {}; // path -> { fileCount, types, totalSizeKb, lastUpdated }

    for (const r of records) {
      const sp = r.sourcePath || "unknown";
      if (!sourceMap[sp])
        sourceMap[sp] = { fileCount: 0, types: {}, totalSizeKb: 0, lastUpdated: null, status: "active" };
      sourceMap[sp].fileCount++;
      const t = r.type || "unknown";
      sourceMap[sp].types[t] = (sourceMap[sp].types[t] || 0) + 1;
      sourceMap[sp].totalSizeKb += r.size_kb || 0;
      if (r.ingestedAt && (!sourceMap[sp].lastUpdated || r.ingestedAt > sourceMap[sp].lastUpdated)) {
        sourceMap[sp].lastUpdated = r.ingestedAt;
      }
    }

    // Build source list including folders with no indexed files yet
    const allFolders = [knowledgeDir, ...extraPaths, ...workspaceZones.map((z) => z.path)].filter(Boolean);
    const sources = [];
    const seen = new Set();

    for (const folder of allFolders) {
      const resolved = folder.replace("~", process.env.HOME || process.env.USERPROFILE || "");
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      const stats = sourceMap[resolved] || { fileCount: 0, types: {}, totalSizeKb: 0, lastUpdated: null };
      const label = resolved.split("/").pop() || resolved;
      const isKnowledgeDir = resolved === (knowledgeDir || "").replace("~", process.env.HOME || "");
      // Check if this is a workspace zone
      const wsZone = workspaceZones.find((z) => z.path.replace("~", process.env.HOME || "") === resolved);
      sources.push({
        path: resolved,
        label: isKnowledgeDir ? "Knowledge Folder" : wsZone ? wsZone.label : label,
        isDefault: isKnowledgeDir,
        isWorkspaceZone: !!wsZone,
        removable: wsZone ? wsZone.removable !== false : true,
        fileCount: stats.fileCount,
        types: stats.types,
        totalSizeKb: Math.round(stats.totalSizeKb),
        lastUpdated: stats.lastUpdated,
        status: stats.fileCount > 0 ? "active" : "empty",
      });
    }

    // Add any orphaned sources (files indexed but source folder was removed)
    for (const [sp, stats] of Object.entries(sourceMap)) {
      if (seen.has(sp)) continue;
      sources.push({
        path: sp,
        label: sp.split(/[\\/]/).pop() || sp, // [RUNTIM-07] Windows backslash paths
        isDefault: false,
        fileCount: stats.fileCount,
        types: stats.types,
        totalSizeKb: Math.round(stats.totalSizeKb),
        lastUpdated: stats.lastUpdated,
        status: stats.fileCount > 0 ? "active" : "empty",
      });
    }

    return sources;
  },
  _activityLogPath() {
    if (!this._dataDir) return null;
    return path.join(getPath("knowledge", this._dataDir), "activity-log.json");
  },
  getActivityLog(limit = 20) {
    const logPath = this._activityLogPath();
    if (!logPath || !boundary.exists(logPath)) return [];
    try {
      const log = JSON.parse(boundary.read(logPath, "utf8"));
      return log.slice(0, limit);
    } catch (e) {
      // [W1110] activity log is best-effort telemetry — torn/unparsable log
      // must not break the read; bounded debug trail replaces silent catch.
      logger.debug(
        `[KnowledgeBase] activity log unreadable — returning empty (${e && e.message ? e.message : String(e)})`,
      );
      return [];
    }
  },
  getStatus() {
    const records = Object.values(this._index);
    const typeCounts = {};
    let totalKb = 0;

    for (const r of records) {
      typeCounts[r.type] = (typeCounts[r.type] || 0) + 1;
      totalKb += r.size_kb || 0;
    }

    const types = Object.entries(typeCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([t, n]) => `${t}(${n})`)
      .join(", ");

    return {
      totalFiles: records.length,
      totalSizeMb: (totalKb / 1024).toFixed(1),
      types,
      typeCounts,
      ready: this._ready,
    };
  },
  getIndexedSummary() {
    if (!this._ready) return null;
    const records = Object.values(this._index);
    if (records.length === 0) return null;

    const byType = {};
    const recentFiles = [];
    const allSubjects = [];

    for (const r of records) {
      // Group by type
      const t = r.type || "unknown";
      if (!byType[t]) byType[t] = [];
      byType[t].push(r.filename || r.filePath || "unknown");

      // Collect subjects/summaries for topic extraction
      if (r.summary) allSubjects.push(r.summary);
      if (r.subject) allSubjects.push(r.subject);
    }

    // Recent files (last 10 by ingestion date)
    const sorted = [...records].sort((a, b) => (b.ingestedAt || "").localeCompare(a.ingestedAt || ""));
    for (const r of sorted.slice(0, 10)) {
      recentFiles.push(r.filename || r.filePath || "unknown");
    }

    // Build concise summary
    const typeSummary = Object.entries(byType)
      .map(([type, files]) => `${type}: ${files.length} files`)
      .join(", ");

    // Extract top keywords from subjects (simple frequency)
    const wordFreq = {};
    for (const s of allSubjects) {
      const words = _tok.tokenize(s.toLowerCase());
      for (const w of words) {
        if (
          w.length > 4 &&
          ![
            "about",
            "which",
            "their",
            "there",
            "would",
            "could",
            "should",
            "these",
            "those",
            "other",
            "being",
            "because",
          ].includes(w)
        ) {
          wordFreq[w] = (wordFreq[w] || 0) + 1;
        }
      }
    }
    const topTopics = Object.entries(wordFreq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([w]) => w)
      .join(", ");

    return {
      totalFiles: records.length,
      typeSummary,
      topTopics,
      recentFiles,
    };
  },
  getById(fileIdOrName) {
    // Try direct fileId lookup first
    const rec = this._index[fileIdOrName];
    if (rec) {
      return _readRecordFull(this, fileIdOrName, "direct") || rec;
    }
    // R13-F001 fix: exact filename match FIRST (full scan — deterministic),
    // before any substring fallback.
    for (const [fid, r] of Object.entries(this._index)) {
      if (r.filename === fileIdOrName) {
        return _readRecordFull(this, fid, "filename") || r;
      }
    }
    // R13-F001 fix: substring fallback — require >=3 chars (a 1-2 char query
    // matches nearly every filename = guaranteed wrong-citation), and pick the
    // SHORTEST matching filename (closest to the query), not the first
    // inserted record. Insertion order must never decide citations.
    if (typeof fileIdOrName === "string" && fileIdOrName.length >= 3) {
      let bestFid = null;
      let bestName = null;
      for (const [fid, r] of Object.entries(this._index)) {
        if (r.filename && r.filename.includes(fileIdOrName)) {
          if (bestName === null || r.filename.length < bestName.length) {
            bestFid = fid;
            bestName = r.filename;
          }
        }
      }
      if (bestFid !== null) {
        return _readRecordFull(this, bestFid, "substring") || this._index[bestFid];
      }
    }
    return null;
  },
};
