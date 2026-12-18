/**
 * executor-code-intel-family.js - AME Cycle 107 verbatim extraction from tool-executor.js
 *
 * Band B of _executeToolCore switch(toolName) moved byte-for-byte into
 * applyCodeIntelFamily: analyze_project / query_project / impact_analysis /
 * search_code / check_syntax / edit_file / module_map / project_report
 * (code-intelligence family, 8 arms; zone pinned by sha256 in the r106 test).
 *
 * Contract (locked by src/tests/unit/r106-tool-executor-bandB-code-intel-split.test.js):
 *   - the switch zone is pinned by sha256 (the pre-split .bak the old byte-pin
 *     compared against was pruned by backups/ retention, which had silently
 *     degraded that guard to test.skip; a hash pin cannot age out)
 *   - every case label ALSO stays in tool-executor.js dispatch - r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - deps._getProjectIntel / deps._getReportEngine are the live module-scope
     helpers from tool-executor, passed by reference - never duplicated here
 */

const path = require("path");
const { getPath: _getPath, expandUserPath } = require("../runtime/paths");
// [P3-189] shrink-guard advice lives outside the pinned arm bodies (see wrapper below)
const { shrinkGuardHint } = require("./shrink-guard-hint");
const boundary = require("../runtime/util/boundary-fs");

/**
 * [P3-24 2026-10-27] Argument keys that carry a filesystem path in this family.
 * analyze_project/search_code: dirPath|path|directory — check_syntax/edit_file:
 * filePath|path|file. "~" is expanded on whichever one the arm actually reads.
 */
const _PATH_ARG_KEYS = ["dirPath", "filePath", "path", "directory", "file"];

// ── fs single owners (debt 5.0, beat 2026-11-16T1014; #3232 idiom) ────────
// Every fs touch in the pinned C107 zone routes through these owners: NUL-
// byte reject (_noNul) + one documented suppression per owner instead of 9
// scattered ones. Paths are tool-arg-derived (args.path/dirPath/file) already
// "~"-expanded above and resolved inside each arm before use; the NUL throw
// is unreachable for well-formed paths and surfaces as "<tool> failed:" for
// the rest.
const _noNul = (v, op) => {
  if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(op + ": unsafe path");
  return v;
};
const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
const _fsRead = (v) => boundary.read(_noNul(v, "read"), "utf8");
const _fsMkdir = (v) => boundary.mkdir(_noNul(v, "mkdir"), { recursive: true });
const _fsReaddir = (v) => boundary.readdir(_noNul(v, "readdir"));
const _fsUnlink = (v) => boundary.remove(_noNul(v, "unlink"));
const _fsWrite = (v, data) => boundary.write(_noNul(v, "write"), data, "utf8");
const _fsAppend = (v, data) => boundary.append(_noNul(v, "append"), data, "utf8");

function applyCodeIntelFamily(ToolExecutor, deps = {}) {
  const _getProjectIntel = deps._getProjectIntel;
  const _getReportEngine = deps._getReportEngine;

  // Single owner for the "Project Intelligence not available" refusal. The same
  // 5-line literal was copy-pasted into six arms (analyze_project, query_project,
  // impact_analysis, search_code, check_syntax, module_map) — six places to drift.
  // A factory, not a shared constant: each refusal still gets its own object.
  const _piUnavailable = () => ({
    success: false,
    error: "Project Intelligence not available",
  });

  // Single owner for the "call Project Intelligence, report failures as
  // '<label> failed: <msg>'" body that five read-only arms hand-copied
  // (analyze_project / query_project / impact_analysis / search_code /
  // check_syntax). The copies differed only in label and call, so the refusal
  // check and the error shape had to be kept in step by hand. Order is
  // preserved: the pi refusal still precedes every arm-specific path check,
  // because those checks live inside the callback.
  const _piCall = async (label, fn) => {
    try {
      const pi = _getProjectIntel();
      if (!pi) return _piUnavailable();
      return await fn(pi);
    } catch (e) {
      return { success: false, error: label + " failed: " + e.message };
    }
  };

  // Single owner for "this optional step failed". edit_file used to swallow
  // four of these with a bare no-op catch plus a prose comment, so a real fault
  // (EACCES, ENOSPC, a broken advisory check) was indistinguishable from the
  // expected one and left no trace in the field. Bounded warn, never throws,
  // and never changes the result of the write.
  const _opt = (label, fn) => {
    const note = (e) =>
      console.warn("[edit_file] " + label + " skipped:", String((e && e.message) || e).slice(0, 100));
    try {
      const v = fn();
      return v && typeof v.then === "function" ? v.catch(note) : v;
    } catch (e) {
      return note(e);
    }
  };

  // -- Code Intelligence family (verbatim arms, AME C107) --
  // eslint-disable-next-line sonarjs/cognitive-complexity -- switch body is sha256-pinned verbatim by r106 G1 (C107 lineage); complexity 105 is inherent to 8 tool arms × arg-validation/backup/prune/diff logic, and extracting sub-functions would rewrite the pinned zone; #3238/#3256 suppression precedent
  ToolExecutor.prototype._caseCodeIntelFamily = async function (toolName, args) {
    // [P3-24 2026-10-27] Expand a leading "~" BEFORE the arms run. They treat the
    // value as a path (path.resolve / path.join(projectRoot, …)), so "~/YOY/x.js"
    // became "<cwd>/~/YOY/x.js" — a path that can never exist. edit_file was
    // blocked outright by that (3 fleet ENOENT blocks in 4h on 2026-10-27, one on
    // a file that really existed) while read_file/save_file/list_directory had
    // always expanded "~". Normalising here keeps the C107 arm bodies verbatim.
    if (args && typeof args === "object") {
      let normalized = null;
      for (const key of _PATH_ARG_KEYS) {
        const value = args[key];
        if (typeof value === "string" && value.startsWith("~")) {
          if (!normalized) normalized = { ...args };
          normalized[key] = expandUserPath(value);
        }
      }
      if (normalized) args = normalized;
    }

    switch (toolName) {
      case "analyze_project": {
        const dirPath = args.dirPath || args.path || args.directory;
        if (!dirPath) return { success: false, error: "dirPath is required" };
        return _piCall("analyze_project", (pi) => {
          const resolved = path.resolve(dirPath);
          if (!_fsExists(resolved))
            return { success: false, error: "Directory not found: " + resolved };
          return pi.analyze(resolved, {
            projectName: args.projectName,
            maxFiles: args.maxFiles || 5000,
          });
        });
      }
      case "query_project": {
        const { projectId, query } = args;
        if (!projectId || !query) return { success: false, error: "projectId and query are required" };
        return _piCall("query_project", (pi) => pi.query(projectId, query));
      }
      case "impact_analysis": {
        const { projectId, filePath } = args;
        if (!projectId || !filePath) return { success: false, error: "projectId and filePath are required" };
        return _piCall("impact_analysis", (pi) => pi.impactAnalysis(projectId, filePath));
      }
      case "search_code": {
        const dirPath = args.dirPath || args.path || args.directory;
        const pattern = args.pattern || args.query || args.regex;
        if (!dirPath) return { success: false, error: "dirPath is required" };
        if (!pattern) return { success: false, error: "pattern is required" };
        return _piCall("search_code", (pi) =>
          pi.searchCode(dirPath, pattern, {
            regex: args.regex !== false,
            caseSensitive: args.caseSensitive || false,
            maxResults: args.maxResults || 50,
            context: args.context !== undefined ? args.context : 2,
          }),
        );
      }
      case "check_syntax": {
        const filePath = args.filePath || args.path || args.file;
        if (!filePath) return { success: false, error: "filePath is required" };
        return _piCall("check_syntax", (pi) => pi.checkSyntax(filePath));
      }
      case "edit_file": {
        const filePath = args.filePath || args.path || args.file;
        if (!filePath) return { success: false, error: "filePath is required" };
        // ── Inline edit mode: oldText + newText → surgical search-and-replace ──
        // This is the game-changer for coding UX. Instead of rewriting the whole
        // file, the LLM provides oldText (exact match) and newText (replacement).
        // Falls back to whole-file write if content is provided instead.
        if (args.oldText && args.newText) {
          try {
            // Inline edit — always available (no developer lock needed)
            // YOY source protection still applies via devMode check below
            const resolved = path.isAbsolute(filePath)
              ? filePath
              : path.join(this.projectRoot || process.cwd(), filePath);
            // Block YOY source modification for non-devMode users (always protect app files)
            if (!this.devMode) {
              const yoyInstall = process.platform === "win32" ? "C:\\Program Files\\YOY AI" : "/Applications/yoyai.app";
              if (resolved.startsWith(yoyInstall)) {
                return { success: false, error: "🛡️ YOY app files are protected and cannot be modified." };
              }
            }
            return await this._patchSourceFile(
              filePath,
              args.oldText,
              args.newText,
              args.reason || "Inline edit via edit_file tool",
            );
          } catch (e) {
            return { success: false, error: "Inline edit failed: " + e.message };
          }
        }
        if (!args.content && args.content !== "") return { success: false, error: "content is required" };
        try {
          const resolved = path.resolve(filePath);
          // Read original content (for diff)
          let original = "";
          // Missing file is the create path; the failure is reported, bounded.
          _opt("read-original", () => (original = _fsRead(resolved)));
          // ── SAFETY GUARDS (parity with _patchSourceFile) ──
          // Guard 1: shrink protection — overwriting a substantially larger existing
          // file with much smaller content is almost always a truncated-payload bug.
          if (original.length > 0 && args.content.length < original.length * 0.5) {
            return {
              success: false,
              error:
                `🛑 Shrink guard: file has ${original.length} chars but new content is only ${args.content.length} chars ` +
                `(<50%). This usually means truncated content. ` +
                `If intentional, use edit_file with oldText/newText to replace the section, ` +
                `or write to a new file first.`,
            };
          }
          // Guard 2: timestamped backup before overwrite (parity with patch path)
          if (original.length > 0) {
            try {
              const backupDir = _getPath("backups", this.dataDir);
              _fsMkdir(backupDir);
              const bak = path.join(backupDir, `${path.basename(resolved)}.${Date.now()}.bak`);
              boundary.copy(resolved, bak);
              // Prune: keep only 20 most recent backups per filename
              const base = path.basename(resolved);
              const all = _fsReaddir(backupDir)
                .filter((f) => f.startsWith(base) && f.endsWith(".bak"))
                .sort();
              if (all.length > 20) {
                for (const f of all.slice(0, all.length - 20)) _fsUnlink(path.join(backupDir, f));
              }
            } catch (bakErr) {
              console.warn("[edit_file] Backup warning:", bakErr.message?.slice(0, 100));
            }
          }
          // Write new content
          _fsWrite(resolved, args.content);
          // Auto syntax check if JS/TS
          let syntaxResult = null;
          const ext = path.extname(resolved).toLowerCase();
          if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"].includes(ext)) {
            // Advisory only — never blocks the write; a broken check is logged.
            syntaxResult =
              (await _opt("syntax-check", () => {
                const pi = _getProjectIntel();
                return pi ? pi.checkSyntax(resolved) : null;
              })) || null;
          }
          // Generate simple diff
          const origLines = original.split("\n");
          const newLines = args.content.split("\n");
          const diff = [];
          const maxDiff = Math.max(origLines.length, newLines.length);
          for (let i = 0; i < maxDiff; i++) {
            if (origLines[i] !== newLines[i]) {
              if (i < origLines.length) diff.push("- " + (i + 1) + ": " + origLines[i]);
              if (i < newLines.length) diff.push("+ " + (i + 1) + ": " + newLines[i]);
            }
          }
          // Change log (parity with _patchSourceFile)
          _opt("change-log", () => {
            const changeLogDir = _getPath("operational", this.dataDir);
            if (!_fsExists(changeLogDir)) _fsMkdir(changeLogDir);
            const changeLogPath = path.join(changeLogDir, "change-log.md");
            const logEntry =
              `\n## ${new Date().toISOString()} [WRITE]\n` +
              `- **File:** \`${resolved}\`\n` +
              `- **Lines:** ${origLines.length} → ${newLines.length}\n`;
            _fsAppend(changeLogPath, logEntry);
          });
          return {
            success: true,
            file: filePath,
            written: true,
            linesChanged: diff.length,
            diff: diff.slice(0, 100), // limit diff size
            syntaxValid: syntaxResult ? syntaxResult.valid : null,
            syntaxError: syntaxResult && !syntaxResult.valid ? syntaxResult.error : null,
          };
        } catch (e) {
          // [P3-15] same path-miss advice as read_file/list_directory: an ENOENT
          // here means the agent guessed the filename, not that the edit failed.
          let _suggest = "";
          if (e && e.code === "ENOENT") {
            _suggest =
              _opt("path-suggest", () => {
                const { suggestForMissingPath } = require("../runtime/path-suggest");
                return suggestForMissingPath(args.filePath || args.path || "");
              }) || "";
          }
          return {
            success: false,
            error: "edit_file failed: " + e.message + _suggest,
          };
        }
      }
      case "module_map": {
        const { projectId } = args;
        if (!projectId) return { success: false, error: "projectId is required" };
        try {
          const pi = _getProjectIntel();
          if (!pi) return _piUnavailable();
          return await pi.getModuleMap(projectId);
        } catch (e) {
          return { success: false, error: "module_map failed: " + e.message };
        }
      }
      case "project_report": {
        const { projectId, template, options } = args;
        if (!projectId || !template)
          return {
            success: false,
            error: "projectId and template are required",
          };
        try {
          const re = _getReportEngine();
          if (!re) return { success: false, error: "Report Engine not available" };
          return await re.generate(projectId, template, options || {});
        } catch (e) {
          return {
            success: false,
            error: "project_report failed: " + e.message,
          };
        }
      }
      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };

  // ── [P3-189 2026-11-02] shrink-guard advice, fixed up OUTSIDE the pinned zone ──
  // r106 G1 locks the eight arm bodies byte-for-byte against the C107 .bak snapshot
  // (plus the two pinned P3-15 deltas), so the edit_file arm's guard sentence cannot
  // be rewritten in place. That sentence told the model to "use edit_file with
  // oldText/newText" — a field pair edit_file does not advertise (its schema is
  // filePath + content), so the retry resent the same section and re-fired the guard
  // (10 white turns in 3 days, both minis + this Mac). The arm still emits the legacy
  // text; this wrapper replaces it with the advice from shrink-guard-hint.js, which
  // names patch_source_file — the tool that really takes oldText/newText.
  if (!ToolExecutor.prototype._p3189ShrinkGuardWrapped) {
    const _rawCaseCodeIntelFamily = ToolExecutor.prototype._caseCodeIntelFamily;
    ToolExecutor.prototype._caseCodeIntelFamily = async function (toolName, args) {
      const result = await _rawCaseCodeIntelFamily.call(this, toolName, args);
      if (
        toolName === "edit_file" &&
        result &&
        result.success === false &&
        typeof result.error === "string" &&
        result.error.includes("Shrink guard: file has")
      ) {
        const m = /file has (\d+) chars but new content is only (\d+) chars/.exec(result.error);
        let existingChars = NaN;
        let incomingChars = NaN;
        if (m) {
          existingChars = Number(m[1]);
          incomingChars = Number(m[2]);
        } else if (args && typeof args.content === "string") {
          incomingChars = args.content.length;
        }
        return {
          ...result,
          error: shrinkGuardHint({ existingChars, incomingChars, toolName: "edit_file" }),
        };
      }
      return result;
    };
    ToolExecutor.prototype._p3189ShrinkGuardWrapped = true;
  }
}

module.exports = { applyCodeIntelFamily };
