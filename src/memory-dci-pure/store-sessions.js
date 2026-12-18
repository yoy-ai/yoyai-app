// [AME b1/u312] store-sessions.js — sessions/read family carve from store.js (byte-verbatim)
// Zone: _extractSessionId / _sessionIdFromPath / _distinctSubmatchTerms / _readText / listSessions / getSession / wipe / getRecent
// 208 lines, zone sha256 8bfb05e946ee7cd3 (verified against pre-carve store.js)
// [2026-11-09] silent-catch answers added (Bible §5): the sha above refers to
// the original byte-verbatim carve, BEFORE listSessions/getRecent EMPTY catches
// gained count + warn-once voice (audit-silent-catch sweep, 07:27 tick).
// Pattern: DCIStore mixin — methods pasted verbatim into this class wrapper;
// store.js re-binds via Object.assign(DCIStore.prototype, DCIStoreSessions.prototype).
// this.* is dynamically bound at call time => zero behaviour change.
const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");

class DCIStoreSessions {
  _extractSessionId(rgMatch) {
    // [FIX 2026-10-17 DEEP-036] rg --json emits OS-native separators. On Windows
    // path.text is "C:\\...\\desktop.jsonl", so split("/") returned the whole path
    // and the session id became "C:\\...\\desktop" (memory_read then found nothing).
    return this._sessionIdFromPath(rgMatch?.data?.path?.text || "");
  }

  _sessionIdFromPath(filePath) {
    const parts = String(filePath || "").split(/[\\/]/);
    const filename = parts[parts.length - 1];
    return filename ? filename.replace(/\.(jsonl|json)$/, "") : null;
  }

  // Distinct lowercased terms rg reported as matched on one line.
  _distinctSubmatchTerms(submatches) {
    const seen = new Set();
    for (const sm of submatches) {
      const t = String(sm?.match?.text || "").toLowerCase();
      if (t) seen.add(t);
    }
    return [...seen];
  }

  // Read a matched file back as text. Used only for lines that cannot be parsed
  // on their own (pretty-printed .json corpus files). A missing file is not an
  // error here — the match itself already came from rg, so losing the read means
  // one result fewer, not a failed search.
  async _readText(filePath) {
    try {
      return await fsp.readFile(filePath, "utf8");
    } catch (e) {
      this._log.warn(`[MEM:RG] matched file unreadable (${filePath}): ${e?.message || e}`);
      return "";
    }
  }

  // ==================== UTILITIES ====================

  // Single owner for every path this class hands to fs. Session ids arrive from
  // tool arguments (tools.js -> args.session_id), so a bare path.join lets "../"
  // walk out of the corpus dir. Resolve once here and refuse anything outside.
  _corpusPath(name) {
    const root = path.resolve(this._corpusDir);
    const full = path.resolve(root, String(name));
    if (full !== root && !full.startsWith(root + path.sep)) {
      this._log.warn(`[MEM:SESSIONS] rejected path outside corpus dir: ${String(name).slice(0, 80)}`);
      return null;
    }
    return full;
  }

  // ONE owner for the corpus listing (was copy-pasted into both callers).
  async _listCorpusFiles() {
    try {
      const files = await fsp.readdir(this._corpusDir);
      return files.filter((f) => f.endsWith(".jsonl") || f.endsWith(".json"));
    } catch (e) {
      this._log.warn(`[MEM:SESSIONS] corpus listing unreadable: ${e?.code || e?.message || e}`);
      return [];
    }
  }

  // ONE owner for content -> entries (pinned by store-sessions-silent-catch-fix.test.js).
  _parseSessionContent(file, content) {
    const entries = [];
    let corruptLines = 0;
    let corruptFile = 0;
    let lastErr = "";
    const isJsonl = file.endsWith(".jsonl");
    const take = (text) => {
      try {
        entries.push(JSON.parse(text));
      } catch (e) {
        if (isJsonl) corruptLines += 1;
        else corruptFile += 1;
        lastErr = e?.message || String(e);
      }
    };
    if (isJsonl) {
      for (const line of String(content).split("\n")) if (line.trim()) take(line.trim());
    } else {
      take(content);
    }
    return { entries, corruptLines, corruptFile, lastErr };
  }

  async listSessions(limit = 200) {
    const files = await this._listCorpusFiles();

    const sessions = [];
    // [2026-11-09] silent-catch answers: counters + ONE warn after the loop
    // (convention: tools.js DF-probe 64ca4cae1) — degrades stay fail-open.
    let corruptLines = 0;
    let corruptJsonFiles = 0;
    let failedFiles = 0;
    let lastErr = "";
    for (const file of files) {
      try {
        const filePath = this._corpusPath(file);
        if (!filePath) continue;
        const stat = await fsp.stat(filePath);
        const sessionId = file.replace(/\.(jsonl|json)$/, "");
        const rawContent = await fsp.readFile(filePath, "utf8");
        const parsed = this._parseSessionContent(file, rawContent);
        corruptLines += parsed.corruptLines;
        corruptJsonFiles += parsed.corruptFile;
        if (parsed.lastErr) lastErr = parsed.lastErr;
        const entries = parsed.entries;
        const messageCount = entries.length;
        const firstEntry = entries[0] || {};
        let preview = "";
        for (const e of entries) {
          if (e.user && typeof e.user === "string") {
            preview = e.user.substring(0, 120);
            break;
          }
        }
        sessions.push({
          session_id: sessionId,
          date: firstEntry.date || "",
          relativeTime: this._relativeTime(firstEntry.date),
          size: stat.size,
          messageCount,
          preview,
        });
      } catch (e) {
        failedFiles += 1;
        lastErr = e?.message || String(e);
      }
    }

    if (corruptLines || corruptJsonFiles || failedFiles) {
      // ONE voice for the whole scan (no per-file/per-line spam).
      this._log.warn(
        `[MEM:SESSIONS] listSessions degrade: ${corruptLines} bad line(s), ` +
          `${corruptJsonFiles} corrupt .json file(s), ${failedFiles} unreadable file(s); ` +
          `last error: ${lastErr}`,
      );
    }

    sessions.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    return sessions.slice(0, limit);
  }

  async getSession(sessionId) {
    let filepath = this._corpusPath(sessionId + ".jsonl");
    if (filepath === null) return { sessionId, turns: [] };
    let content = null;
    try {
      content = await fsp.readFile(filepath, "utf8");
    } catch (e) {
      // ENOENT = normal dual-extension probe fall-through (.jsonl absent,
      // try .json below). Anything else means the file exists but cannot be
      // read (perms/EISDIR/...) — the session silently vanishes from recall
      // if we swallow it, so warn (errno-split, same convention as
      // mission-store load(), e82e90390).
      if (e?.code !== "ENOENT") {
        this._log.warn(`[MEM:DCI] getSession: .jsonl probe unreadable (${filepath}): ${e?.code || e?.message || e}`);
      }
    }
    if (content === null) {
      filepath = this._corpusPath(sessionId + ".json");
      if (filepath === null) return { sessionId, turns: [] };
      try {
        content = await fsp.readFile(filepath, "utf8");
      } catch (e) {
        // Double ENOENT = session genuinely absent — normal, stay silent.
        // Non-ENOENT = file exists but is unreadable; returning empty turns
        // would hide a real corpus degrade, so voice it.
        if (e?.code !== "ENOENT") {
          this._log.warn(
            `[MEM:DCI] getSession: session file unreadable, returning empty turns (${filepath}): ${e?.code || e?.message || e}`,
          );
        }
        content = null;
      }
    }
    try {
      let turns = [];
      if (content !== null) {
        const trimmed = content.trim();
        if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
          // .json single object or array
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) turns = parsed;
          else turns = [parsed];
        } else {
          // .jsonl NDJSON
          turns = trimmed
            .split("\n")
            .map((l) => {
              try {
                return JSON.parse(l.trim());
              } catch {
                return null;
              }
            })
            .filter((t) => t !== null);
        }
      }
      return { sessionId, turns };
    } catch {
      return { sessionId, turns: [] };
    }
  }

  async wipe() {
    try {
      // 1. Delete all JSONL corpus files
      if (fs.existsSync(this._corpusDir)) {
        const files = fs.readdirSync(this._corpusDir);
        for (const file of files) {
          if (file.endsWith(".jsonl")) {
            const target = this._corpusPath(file);
            if (target) fs.unlinkSync(target);
          }
        }
      }
      this._sessionCounter = 0;

      // 2. CRITICAL: Also wipe semantic vector index (LanceDB)
      // Without this, stale embeddings from previous conversations pollute search
      if (this._semantic && typeof this._semantic.wipe === "function") {
        await this._semantic.wipe();
      }

      this._log.info("Corpus + vectors wiped");
    } catch (e) {
      this._log.warn("Wipe error:", e.message);
    }
  }

  async getRecent(days = 7) {
    // Return the most recent conversation sessions within N days.
    // Each entry: { sessionId, date, turns, lastTs }
    try {
      const files = await this._listCorpusFiles();
      const cutoff = new Date(Date.now() - days * 86400000).toISOString().split("T")[0];
      const results = [];
      // [2026-11-09] silent-catch answer: corrupt whole-file .json sessions
      // used to vanish from recents with zero voice. Count + warn ONCE.
      let corruptFiles = 0;
      let getRecentLastErr = "";
      for (const f of files) {
        const sid = f.replace(/\.(jsonl|json)$/, "");
        const target = this._corpusPath(f);
        if (!target) continue;
        const content = await fsp.readFile(target, "utf8").catch(() => "");
        const parsed = this._parseSessionContent(f, content);
        if (parsed.corruptFile) {
          corruptFiles += 1;
          getRecentLastErr = parsed.lastErr;
        }
        const turns = parsed.entries;
        if (turns.length === 0) continue;
        const first = turns[0] || {};
        const last = turns[turns.length - 1] || {};
        const date = first.date || first.dateText || "";
        if (date && date < cutoff) continue;
        results.push({
          sessionId: sid,
          date: date || new Date().toISOString().split("T")[0],
          turns,
          lastTs: last.timestamp || first.timestamp || null,
        });
      }
      if (corruptFiles > 0) {
        this._log.warn(
          `[MEM:SESSIONS] getRecent degrade: ${corruptFiles} corrupt session file(s) skipped; ` +
            `last error: ${getRecentLastErr}`,
        );
      }
      results.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      return results;
    } catch (e) {
      this._log.warn("getRecent error:", e.message);
      return [];
    }
  }
}

module.exports = { DCIStoreSessions };
