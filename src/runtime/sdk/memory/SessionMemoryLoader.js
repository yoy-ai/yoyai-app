/**
 * SessionMemoryLoader.js
 * Loads relevant memories at session start
 * Part of Phase 3: Cross-Conversation Continuity
 * Author: Brian Lee
 * Interface fix: Charles Hill — uses real file-based memory + MemoryMetadata (PR #162)
 * P2 FIX: Reads .md (current format) with .json fallback (legacy)
 * DEEP-176 FIX: per-file stat (one vanishing file no longer drops every lesson)
 *               + reject path-traversal keys in _readMemoryFile
 */

const fs = require("fs");
const path = require("path");
const { getPath, getDciLearningDir } = require("../../paths");

class SessionMemoryLoader {
  /**
   * @param {string}   dataDir          - YOY user data directory
   * @param {Function} recallFn         - recall(queryString, limit) → string (from memory-keeper)
   * @param {object}   [memoryMetadata] - MemoryMetadata instance for domain/priority filtering (PR #162)
   */
  constructor(dataDir, recallFn, memoryMetadata = null) {
    this.dataDir = dataDir;
    this.recallFn = recallFn;
    this.memoryMetadata = memoryMetadata;
  }

  async loadSessionStart(context = {}) {
    const memories = [];

    // 1. Critical memories — use MemoryMetadata priority index if available
    if (this.memoryMetadata) {
      const criticalKeys = this.memoryMetadata.getByPriority("critical").slice(0, 5);
      for (const entry of criticalKeys) {
        const content = this._readMemoryFile(entry.key);
        if (content) memories.push(`[critical] ${entry.key}: ${content}`);
      }
    } else if (this.recallFn) {
      const result = await this.recallFn("identity rules mission critical", 5);
      if (result) memories.push(result);
    }

    // 2. Domain memories — use MemoryMetadata domain index if available
    if (context.currentDomain) {
      if (this.memoryMetadata) {
        const domainKeys = this.memoryMetadata.getByDomain(context.currentDomain).slice(0, 5);
        for (const entry of domainKeys) {
          const content = this._readMemoryFile(entry.key);
          if (content) memories.push(`[${context.currentDomain}] ${entry.key}: ${content}`);
        }
      } else if (this.recallFn) {
        const result = await this.recallFn(context.currentDomain, 5);
        if (result) memories.push(result);
      }
    }

    // 3. Recent lessons — scan DCI learning directory for latest .md files
    if (this.dataDir) {
      const lessons = this._loadRecentLessons();
      if (lessons.length > 0) memories.push(lessons.join("\n"));
    }

    return memories;
  }

  /**
   * Scan DCI learning directory for recent lesson files.
   * Returns brief hints (first line only) — LLM uses read_file() for full text.
   */
  _loadRecentLessons() {
    try {
      const dciLearnDir = getDciLearningDir(this.dataDir);
      if (!fs.existsSync(dciLearnDir)) return [];

      // Stat each file inside its own try: a file removed between readdir and
      // stat (routine on Windows while the DCI writer prunes) must not wipe the
      // whole lesson list. One bad file is skipped, the rest survive.
      const files = [];
      for (const name of fs.readdirSync(dciLearnDir).filter((f) => f.endsWith(".md"))) {
        try {
          files.push({ name, mtime: fs.statSync(path.join(dciLearnDir, name)).mtimeMs });
        } catch {
          /* file vanished mid-scan — skip this one, keep the others */
          console.debug("[SessionMemoryLoader] lesson vanished mid-scan:", name);
        }
      }
      files.sort((a, b) => b.mtime - a.mtime);

      const recent = files.slice(0, 5);
      const hints = [];
      for (const f of recent) {
        try {
          const content = fs.readFileSync(path.join(dciLearnDir, f.name), "utf8");
          const firstLine = content.split("\n").find((l) => l.trim().startsWith("#")) || f.name;
          hints.push(`- ${firstLine.trim()} (dci-memory/learning/${f.name})`);
        } catch {
          /* unreadable lesson — skip, keep the rest */
          console.warn("[SessionMemoryLoader] unreadable lesson skipped:", f.name);
        }
      }
      return hints;
    } catch {
      return [];
    }
  }

  /** Read a memory file by key — tries .md first, then .json (legacy) */
  _readMemoryFile(key) {
    if (!this.dataDir || !key) return null;
    // Keys are indexed metadata, never paths: a separator or ".." means the key
    // would escape the memories directory (path traversal into arbitrary files).
    if (typeof key !== "string" || key.includes("/") || key.includes("\\") || key.includes("..")) {
      return null;
    }
    try {
      const memDir = getPath("memories", this.dataDir);
      // Try .md first (current format), then .json (legacy)
      const mdPath = path.join(memDir, `${key}.md`);
      if (fs.existsSync(mdPath)) return fs.readFileSync(mdPath, "utf8");
      const jsonPath = path.join(memDir, `${key}.json`);
      if (fs.existsSync(jsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
        return typeof parsed === "string" ? parsed : JSON.stringify(parsed);
      }
      return null;
    } catch {
      return null;
    }
  }
}

module.exports = SessionMemoryLoader;
