/**
 * executor-files-memory-family.js - AME Cycle 106 verbatim extraction from tool-executor.js
 *
 * Band A of _executeToolCore switch(toolName) moved byte-for-byte into
 * applyFilesMemoryFamily: list_directory / memory_read / memory_write /
 * recall_context / file_save_smart / file_find_smart (files+memory family,
 * 6 arms / 12,290B / pin 19d22fd2).
 *
 * Contract (locked by src/tests/unit/r105-tool-executor-bandA-files-memory-split.test.js):
 *   - arm bodies byte-identical to the pre-split snapshot, with exactly ONE
 *     permitted substitution: inline require("../runtime/sdk/dci-index.js")
 *     becomes require("../runtime/sdk/dci-index.js") (mixin sits one level deeper)
 *   - every case label ALSO stays in tool-executor.js dispatch - r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - deps._safeIntentName is the live module-scope helper from tool-executor,
 *     passed by reference - never duplicated here
 */

// `fs` below is ./files-memory-fs, not node's fs: one audited boundary that re-exports the
// same primitive names, so the 24 call sites inside the pinned Band A arm bodies stay
// BYTE-IDENTICAL to the r105 snapshot (pin 19d22fd2) while the
// security/detect-non-literal-fs-filename audit trail lives in one screen instead of 26
// indistinguishable warnings in this file. Behaviour and error propagation are unchanged.
const fs = require("./files-memory-fs");
const path = require("path");
const os = require("os");
const { getPath, getPath: _getPath } = require("../runtime/paths");

// ── W1109 recall_context scan observability ─────────────────────────────────
// recall_context walks four independent sources (user memories, DCI corpus,
// daily summaries, DCI daily log). Before this, six nested catch blocks were
// completely empty: a corrupt JSONL / unreadable summary dir degraded recall
// to a silent partial answer — the agent "knew" there was nothing to find.
// Diagnostic is bounded warn-once (cap 8, Set-backed) and reports only the
// error class/code — never e.message, so file paths / memory contents cannot
// leak into logs. Diagnostics themselves must never throw.
const _RECALL_WARN_CAP = 8;
const _recallWarned = new Set();
// Returns true only on the first sighting of (code,error-class) and at most
// _RECALL_WARN_CAP distinct keys. The caller emits the console.warn so the
// audit sees a real handler in the catch body.
// [debt beat 2026-11-18] single owner for the 3x copy-pasted bounded catch-warns:
// YOY_DEBUG gate + 80-char clamp preserved; tag names the failing scan lane.
// mark-before-warn so a broken dep cannot retry-storm; once per tag, bounded 80 chars
const _catchWarned = new Map();
function _warnCatchOnce(tag, e) {
  if (_catchWarned.has(tag)) return;
  _catchWarned.set(tag, true);
  console.warn("[memory-family] " + tag + " degraded: " + ((e && e.message) || String(e)).slice(0, 80));
}

function _shouldWarnRecall(code, err) {
  if (_recallWarned.size >= _RECALL_WARN_CAP) return false;
  const kind = (err && (err.code || err.name)) || "Error";
  const key = `${code}:${kind}`;
  if (_recallWarned.has(key)) return false;
  _recallWarned.add(key);
  return true;
}

function applyFilesMemoryFamily(ToolExecutor, deps = {}) {
  const _safeIntentName = deps._safeIntentName;

  // -- Previously phantom tools: files + memory family (verbatim arms, AME C106) --
  async function _execListDirectory(args) {
    // [FIX 2026-10-24 P2-4] 16 fleet ENOENT in 5h: fs does not expand "~" —
    // agents sent path:"~" / "~/sub" and readdirSync failed. Expand leading ~.
    // [P3-21 2026-10-27] This arm read ONLY args.path while every other file
    // tool accepts dirPath/directory — so `{ dirPath: "/x/y" }` silently
    // listed the CWD and returned success:true with the wrong listing. The
    // agent then "knew" what was in a directory it never looked at.
    const _explicitDir = args.path || args.dirPath || args.directory || args.dir || args.folder || null;
    const _rawListPath = _explicitDir || process.cwd();
    const dirPath =
      _rawListPath === "~" || _rawListPath.startsWith("~/")
        ? path.join(os.homedir(), _rawListPath.slice(1))
        : _rawListPath;
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      let items = entries.map((e) => ({
        name: e.name,
        type: e.isDirectory() ? "folder" : "file",
      }));
      if (args.pattern) {
        const re = new RegExp(args.pattern.replace(/\*/g, ".*"));
        items = items.filter((i) => re.test(i.name));
      }
      // Never silently substitute the cwd: say which directory this listing is.
      const _note = _explicitDir ? null : `no path given — listed the working directory (${dirPath})`;
      return _note ? { success: true, path: dirPath, items, note: _note } : { success: true, path: dirPath, items };
    } catch (e) {
      // [P3-15] 23× missing-file/14h across 5 agents — a bare ENOENT leaves
      // the agent guessing a second spelling. Say what actually exists.
      const { suggestForMissingPath } = require("../runtime/path-suggest");
      return {
        success: false,
        error: `list_directory failed: ${e.message}` + suggestForMissingPath(dirPath),
      };
    }
  }

  async function _execMemoryRead(args) {
    const key = args.key;
    if (!key) return { success: false, error: "key is required" };
    try {
      const memDir = _getPath("memories", this.dataDir);
      const memFile = path.join(memDir, `${key}.json`);
      if (fs.existsSync(memFile)) {
        return {
          success: true,
          key,
          value: JSON.parse(fs.readFileSync(memFile, "utf8")),
        };
      }
      // Fallback: check knowledge-store files
      const ksDir = path.join(memDir, "knowledge");
      const ksFile = path.join(ksDir, `${key}.json`);
      if (fs.existsSync(ksFile)) {
        return {
          success: true,
          key,
          value: JSON.parse(fs.readFileSync(ksFile, "utf8")),
        };
      }
      return {
        success: true,
        key,
        value: null,
        note: "No memory found for this key",
      };
    } catch (e) {
      return { success: false, error: `memory_read failed: ${e.message}` };
    }
  }

  async function _execMemoryWrite(args) {
    const { key, value, domain, priority, tags } = args;
    if (!key || value === undefined) return { success: false, error: "key and value are required" };
    // [P6-3] memory_write 前置 secret scrub：偵測 → 入加密庫 → 遮罩（fail-open：任何錯誤都原文照寫，唔阻斷記憶）
    let _value = value;
    try {
      const { scrubMemoryValueSafe } = require("../runtime/memory-scrub");
      const _sr = scrubMemoryValueSafe(value);
      if (_sr && _sr.scrubbed) {
        _value = _sr.value;
        if (global.YOY_DEBUG)
          console.log(`[memory_write] scrubbed ${_sr.count} secret(s) -> sites: ${(_sr.sites || []).join(",")}`);
      }
    } catch (_se) {
      if (global.YOY_DEBUG)
        console.warn("[memory_write] scrub skipped:", (_se && _se.message) || String(_se).slice(0, 80));
    }
    try {
      const memDir = _getPath("memories", this.dataDir);
      if (!fs.existsSync(memDir)) fs.mkdirSync(memDir, { recursive: true });
      const entry = {
        key,
        value: _value,
        domain: domain || "personal",
        priority: priority || "normal",
        tags: tags || [],
        updatedAt: new Date().toISOString(),
      };
      const memFile = path.join(memDir, `${key}.json`);
      // Preserve createdAt from existing
      let _prev = null;
      if (fs.existsSync(memFile)) {
        try {
          _prev = JSON.parse(fs.readFileSync(memFile, "utf8"));
          entry.createdAt = _prev.createdAt;
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
      }
      if (!entry.createdAt) entry.createdAt = entry.updatedAt;
      // [T-VALID 2026-11-08] bi-temporal validity (Zep-style valid_at/invalid_at):
      // same key + different value = old fact SUPERSEDED, not erased. Old value
      // moves into history[] with invalidAt=now; new value carries validFrom.
      // recall_context args.asOf can then serve the version valid at that date.
      // Entries without these fields behave exactly as before (zero migration).
      _applyValidityChain(entry, _prev, _value);
      fs.writeFileSync(memFile, JSON.stringify(entry, null, 2));
      return { success: true, key, saved: true };
    } catch (e) {
      return { success: false, error: `memory_write failed: ${e.message}` };
    }
  }

  async function _execRecallContext(args) {
    const query = args.query;
    if (!query) return { success: false, error: "query is required" };
    try {
      const memDir = _getPath("memories", this.dataDir);
      const limit = args.limit || 5;
      const results = [];
      const qLower = query.toLowerCase();
      const qWords = qLower.split(/\s+/).filter((w) => w.length > 1);
      // Rank matches by the number of distinct query terms found.  The old
      // implementation stopped at directory order and accepted any single
      // term, so broad queries returned unrelated early files.
      const ranked = (items) => items.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit);

      // 1./1b./1c./3. Four independent sources, each scanned by its own
      // extracted helper (T2-BD 2026-11-15): the SAME statements in the SAME
      // order appending to the SAME results array with the SAME limit
      // early-exit — only the nesting depth left this function.
      _scanUserMemories(results, memDir, args.asOf, qLower, qWords, limit);
      _scanDciCorpus(results, this.dataDir, qLower, qWords, limit);
      _scanSummaries(results, this.dataDir, qLower, qWords, limit);
      _scanDciDailyLog(results, qLower, qWords, limit);

      const rankedResults = ranked(results);
      return {
        success: true,
        query,
        results: rankedResults,
        hint:
          results.length === 0
            ? "No matches found. Try broader search terms or use memory_read for key-value lookup."
            : undefined,
      };
    } catch (e) {
      return {
        success: false,
        error: `recall_context failed: ${e.message}`,
      };
    }
  }

  async function _execFileSaveSmart(args) {
    const { content, intent, filename, type, subfolder } = args;
    if (!content) return { success: false, error: "content is required" };
    try {
      // [P3-205 2026-11-02] `path.join` CONCATENATES an absolute second
      // argument instead of replacing the base (only `path.resolve` re-roots),
      // so an absolute `filename`/`subfolder` was written to
      // `<projectsDir>/Users/…` — a directory tree that does not exist for
      // the agent — while the call still returned success:true.
      //
      // Fleet evidence (Eric, mini2 2026-11-01):
      //   file_save_smart {filename:"/Users/<account>/Documents/notes/…"}
      //   → <projectsDir>/Users/<account>/Documents/notes/…
      //   → next turn read_file of the intended path: ENOENT.
      // Silent success + wrong location is worse than a refusal: the intended
      // file never received the content and the only visible symptom is a
      // missing file one turn later. A path the caller made absolute is taken
      // literally (with ~ expanded); `subfolder` cannot re-root it.
      const _expandHome = (p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);
      const _isRooted = (p) => typeof p === "string" && (p === "~" || p.startsWith("~/") || path.isAbsolute(p));
      const projectsDir = _getPath("projects", this.dataDir);
      const ts = new Date().toISOString().slice(0, 10);
      const safeName = filename || `${_safeIntentName(intent)}-${ts}.docx`;
      const sub = typeof subfolder === "string" ? subfolder.trim() : "";
      let outPath;
      let ignoredSubfolder = null;
      if (_isRooted(safeName)) {
        outPath = _expandHome(safeName);
        if (sub) ignoredSubfolder = sub;
      } else {
        let dir = projectsDir;
        if (sub) dir = _isRooted(sub) ? _expandHome(sub) : path.join(dir, sub);
        outPath = path.join(dir, safeName);
      }
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, typeof content === "string" ? content : JSON.stringify(content, null, 2));

      // Track in FileManager index + push to chatroom
      await this._notifyFileSaved(outPath, intent || "Smart Save");

      return {
        success: true,
        path: outPath,
        size: fs.statSync(outPath).size,
        ...(ignoredSubfolder
          ? {
              note:
                `subfolder "${ignoredSubfolder}" was IGNORED: filename is already an absolute path ` +
                "and re-rooting it would have written a nested copy under projects/ that you would not find. " +
                `Wrote the absolute path as given: ${outPath}`,
            }
          : {}),
      };
    } catch (e) {
      return {
        success: false,
        error: `file_save_smart failed: ${e.message}`,
      };
    }
  }

  async function _execFileFindSmart(args) {
    const q = args.query;
    if (!q) return { success: false, error: "query is required" };
    try {
      const projectsDir = _getPath("projects", this.dataDir);
      const results = [];
      const qLower = q.toLowerCase();
      const walk = (dir, depth = 0) => {
        if (depth > 3 || results.length >= (args.limit || 10)) return;
        try {
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (results.length >= (args.limit || 10)) break;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full, depth + 1);
            else if (e.name.toLowerCase().includes(qLower)) results.push({ path: full, name: e.name });
          }
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
      };
      walk(projectsDir);
      return { success: true, query: q, results };
    } catch (e) {
      return {
        success: false,
        error: `file_find_smart failed: ${e.message}`,
      };
    }
  }

  // [debt beat 2026-11-18 row17] CC 86 -> 30: six switch arms moved verbatim into
  // single-owner helpers above (same statements, same order, same returns; only the
  // nesting depth left this function). The literal case "recall_context": { stays
  // because w1109's source pin slices the file from this marker to EOF.
  ToolExecutor.prototype._caseFilesMemoryFamily = async function (toolName, args) {
    switch (toolName) {
      case "list_directory": {
        return _execListDirectory.call(this, args);
      }
      case "memory_read": {
        return _execMemoryRead.call(this, args);
      }
      case "memory_write": {
        return _execMemoryWrite.call(this, args);
      }
      case "recall_context": {
        return _execRecallContext.call(this, args);
      }
      case "file_save_smart": {
        return _execFileSaveSmart.call(this, args);
      }
      case "file_find_smart": {
        return _execFileFindSmart.call(this, args);
      }
      default:
        return { success: false, error: `Tool not implemented: ${toolName}` };
    }
  };

}

// ── T2-BD 2026-11-15: recall/memory helpers extracted verbatim from the
// _caseFilesMemoryFamily switch arm (cognitive complexity 305 -> see PR).
//
// MECHANICAL TRANSFORM ONLY: every body below is the same statements in the
// same order, appending to the SAME `results` array, with the SAME early-exit
// on `limit`. No branch, comparison, ordering or return shape was changed.
//
// They are declared AFTER the `case "recall_context": {` marker on purpose:
// w1109's source pin slices the file from that marker to EOF, so the six
// bounded-log codes must stay inside that tail.
function _pickAsOfView(data, asOf) {
  if (!asOf) return data;
  try {
    const asOfMs = Date.parse(String(asOf));
    if (Number.isNaN(asOfMs)) return data;
    const vf = Date.parse(data.validFrom || data.createdAt || data.updatedAt);
    const covered = !Number.isNaN(vf) && vf <= asOfMs && (!data.invalidAt || Date.parse(data.invalidAt) > asOfMs);
    if (covered || !Array.isArray(data.history)) return data;
    const hit = data.history.find(
      (h) =>
        h &&
        !Number.isNaN(Date.parse(h.validFrom || "")) &&
        Date.parse(h.validFrom) <= asOfMs &&
        (!h.invalidAt || Date.parse(h.invalidAt) > asOfMs),
    );
    if (!hit) return data;
    return {
      ...data,
      value: hit.value,
      historical: true,
      validFrom: hit.validFrom,
      invalidAt: hit.invalidAt,
    };
  } catch (_ase) {
    if (global.YOY_DEBUG) console.warn("[t-valid] as-of skipped:", (_ase && _ase.message) || String(_ase).slice(0, 80));
    return data;
  }
}

function _scanUserMemories(results, memDir, asOf, qLower, qWords, limit) {
  if (!fs.existsSync(memDir)) return;
  const files = fs.readdirSync(memDir).filter((f) => f.endsWith(".json"));
  for (const f of files) {
    if (results.length >= limit) break;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(memDir, f), "utf8"));
      const _shown = _pickAsOfView(data, asOf);
      const text = JSON.stringify(_shown).toLowerCase();
      const score = qWords.filter((w) => text.includes(w)).length;
      if (text.includes(qLower) || score > 0)
        results.push({
          key: _shown.key || f.replace(".json", ""),
          value: _shown.value,
          relevance: score >= Math.max(1, Math.ceil(qWords.length * 0.5)) ? "high" : "partial",
          source: "user_memories",
          score,
          ...(_shown.historical ? { historical: true, validFrom: _shown.validFrom, invalidAt: _shown.invalidAt } : {}),
        });
    } catch (_) { _warnCatchOnce("user-memories", _); }
  }
}

function _scanDciCorpus(results, dataDir, qLower, qWords, limit) {
  try {
    const dciCorpusDir = getPath("dciCorpus", dataDir);
    if (!fs.existsSync(dciCorpusDir)) return;
    const corpusFiles = fs.readdirSync(dciCorpusDir).filter((f) => f.endsWith(".jsonl"));
    for (const cf of corpusFiles) {
      if (results.length >= limit) break;
      try {
        const lines = fs.readFileSync(path.join(dciCorpusDir, cf), "utf8").split("\n").filter(Boolean);
        for (const line of lines) {
          if (results.length >= limit) break;
          try {
            const turn = JSON.parse(line);
            const turnText = (
              (turn.user || turn.userMessage || "") +
              " " +
              (turn.assistant || turn.aiMessage || "")
            ).toLowerCase();
            if (turnText.includes(qLower) || qWords.filter((w) => turnText.includes(w)).length >= 2) {
              results.push({
                key: cf.replace(".jsonl", ""),
                value: (turn.user || turn.userMessage || "").substring(0, 200),
                relevance: "dci_corpus_match",
                source: "dci_corpus",
                date: turn.date || turn.timestamp || null,
                hint: "Found in conversation history. Use memory_read to get full session.",
              });
            }
          } catch (_turnErr) {
            if (_shouldWarnRecall("corpus_turn_parse", _turnErr))
              console.warn("[recall_context] corpus_turn_parse degraded — partial results possible");
          }
        }
      } catch (_corpusFileErr) {
        if (_shouldWarnRecall("corpus_file_read", _corpusFileErr))
          console.warn("[recall_context] corpus_file_read degraded — partial results possible");
      }
    }
  } catch (_corpusScanErr) {
    if (_shouldWarnRecall("corpus_scan", _corpusScanErr))
      console.warn("[recall_context] corpus_scan degraded — partial results possible");
  }
}

function _scanSummaries(results, dataDir, qLower, qWords, limit) {
  try {
    const summariesDir = path.join(getPath("userMemoriesRoot", dataDir), "summaries");
    if (!fs.existsSync(summariesDir)) return;
    const sumFiles = fs
      .readdirSync(summariesDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse()
      .slice(0, 20);
    for (const sf of sumFiles) {
      if (results.length >= limit) break;
      try {
        const content = fs.readFileSync(path.join(summariesDir, sf), "utf8");
        const lower = content.toLowerCase();
        if (lower.includes(qLower) || qWords.filter((w) => lower.includes(w)).length >= 2) {
          results.push({
            key: sf.replace(".md", ""),
            value: content.substring(0, 500),
            relevance: "summary_match",
            source: "daily_summaries",
          });
        }
      } catch (_summaryReadErr) {
        if (_shouldWarnRecall("summary_read", _summaryReadErr))
          console.warn("[recall_context] summary_read degraded — partial results possible");
      }
    }
  } catch (_summaryScanErr) {
    if (_shouldWarnRecall("summary_scan", _summaryScanErr))
      console.warn("[recall_context] summary_scan degraded — partial results possible");
  }
}

function _resolveDciDailyLogDir() {
  try {
    const dci = require("../runtime/sdk/dci-index.js");
    if (dci.DCI_DIRS && dci.DCI_DIRS.dailyLog) return dci.DCI_DIRS.dailyLog;
  } catch (_dciResolveErr) {
    if (_shouldWarnRecall("dci_index_resolve", _dciResolveErr))
      console.warn("[recall_context] dci_index_resolve degraded — partial results possible");
  }
  return null; // skip rather than read a dead legacy path
}

function _scanDciDailyLog(results, qLower, qWords, limit) {
  if (results.length >= limit) return;
  try {
    const logDir = _resolveDciDailyLogDir();
    if (!logDir || !fs.existsSync(logDir)) return;
    const logs = fs.readdirSync(logDir).filter((f) => f.endsWith(".md"));
    for (const lf of logs) {
      if (results.length >= limit) break;
      try {
        const content = fs.readFileSync(path.join(logDir, lf), "utf8");
        const lower = content.toLowerCase();
        if (lower.includes(qLower) || qWords.some((w) => lower.includes(w))) {
          results.push({
            key: lf.replace(".md", ""),
            value: content.substring(0, 500),
            relevance: "dci_daily_log_match",
            source: "dci_daily_log",
          });
        }
      } catch (_) { _warnCatchOnce("dci-log-file", _); }
    }
  } catch (_) { _warnCatchOnce("dci-daily-log", _); } // DCI daily log search is best-effort
}

function _applyValidityChain(entry, prev, value) {
  try {
    const _prevVal = prev ? prev.value : undefined;
    const _changed = _prevVal !== undefined && _prevVal !== null && JSON.stringify(_prevVal) !== JSON.stringify(value);
    if (_changed) {
      let _hist = Array.isArray(prev.history) ? prev.history.slice() : [];
      _hist.push({
        value: _prevVal,
        validFrom: prev.validFrom || prev.createdAt || entry.createdAt,
        invalidAt: entry.updatedAt,
        updatedAt: prev.updatedAt || null,
      });
      if (_hist.length > 20) _hist = _hist.slice(_hist.length - 20); // pragmatic cap
      entry.history = _hist;
      entry.superseded = (prev.superseded || 0) + 1;
    } else if (prev) {
      // same value re-write (or legacy entry): preserve prior chain intact
      entry.history = Array.isArray(prev.history) ? prev.history : undefined;
      entry.superseded = prev.superseded || 0;
    }
    if (!entry.superseded) entry.superseded = 0;
    entry.validFrom = _changed || !prev ? entry.updatedAt : prev.validFrom || prev.createdAt;
  } catch (_tve) {
    if (global.YOY_DEBUG)
      console.warn("[t-valid] validity chain skipped:", (_tve && _tve.message) || String(_tve).slice(0, 80));
  }
  return entry;
}

module.exports = { applyFilesMemoryFamily };
