/**
 * file-ops-read.js — [AME C495] read + clipboard band extracted from file-ops-tools.js
 *
 * Methods moved verbatim (no logic changes):
 *   - _readFile        (binary-doc extract routing, path aliases [P3-38], line windows,
 *                       ENOENT near-match suggester [P2-21], daily-log alias [P3-93])
 *   - _clipboardRead   (approval gate + pbpaste / Get-Clipboard)
 *   - _clipboardWrite  (pbcopy / Set-Clipboard)
 *
 * Host file-ops-tools.js remains the wiring facade.
 * Cross-cutting deps stay this.* (this._normalizeLocalFilePath, this._checkFileSandbox,
 * this._execPS, this.approvalCallback) — mixin-local requires only fs/path/exec.
 * Lazy requires inside _readFile (document-extractor, path-suggest) untouched —
 * same directory, relative paths unchanged.
 */
const boundary = require("../runtime/util/boundary-fs");
const path = require("path");
const { exec } = require("child_process");

// bounded once-log — ONE owner for every swallowed failure in this band. Both
// sites below used to discard the error outright (extractor crash fell through
// silently; alias lookup was a bare `catch (_) {}`). Warn on the FIRST failure
// per process, then stay quiet — no spam, no retry, no new control flow.
let _swallowedWarned = false;
const _warnSwallowed = (op, e) => {
  if (_swallowedWarned) return;
  _swallowedWarned = true;
  console.warn?.(`[file-ops-read] ${op} failed (once): ${(e && e.message) || e}`);
};

// Single owner for the darwin clipboard pipes — pbpaste/pbcopy were two
// hand-copied new Promise(exec) blocks differing only in command + result shape.
function _clipboardExec(cmd, { input = null, ok }) {
  return new Promise((resolve) => {
    const proc = exec(cmd, { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve({ success: false, error: err.message });
      resolve(ok(stdout));
    });
    if (input != null) {
      proc.stdin.write(input);
      proc.stdin.end();
    }
  });
}

// Binary-document extensions routed through the text extractor (utf8 reads
// yield mojibake) — hoisted verbatim from _readFile to a single named owner.
const _BINARY_DOC_EXTS = [".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".odt", ".ods", ".odp", ".epub"];

function applyReadOpsMixin(ToolExecutor) {
  const MAX_CHARS = 20000;

  /**
   * [ROOT FIX 2026-11-18, port of window #797 — provenance at source]
   * Internal documents carry no marker once read; read_file now wraps
   * internal-zone content in [[INTERNAL-FILE-CONTEXT]] so the single registry
   * (runtime/leak-markers.js) can strip ANY echo at transport chokepoints.
   */
  const _INTERNAL_DOC_PATH_RE = (() => {
    const parts = [
      "[\\\\/]system[\\\\/]",
      "[\\\\/]profile[\\\\/]memories[\\\\/]",
      "[\\\\/]legacy-memory[\\\\/]",
      "[\\\\/]topics[\\\\/][^\\\\]*(?:history|meta)[.]json",
      "[\\\\/]internal-docs[\\\\/]",
      "[\\\\/]watchdog-state[\\\\/]",
      "[\\\\/]sync-gate[\\\\/]",
      "[\\\\/]governor[\\\\/]",
    ];
    return new RegExp(parts.join("|"), "i");
  })();
  function _isInternalDocPath(p) {
    return typeof p === "string" && !!p && _INTERNAL_DOC_PATH_RE.test(p.replace(/\//g, "\\"));
  }
  function _wrapInternalDoc(absPath, content) {
    if (!_isInternalDocPath(absPath) || typeof content !== "string" || !content) return content;
    const tag = `[[INTERNAL-FILE-CONTEXT path="${path.basename(absPath)}"]]\n`;
    return tag + content + "\n[[/INTERNAL-FILE-CONTEXT]]";
  }

  // [debt row file-ops-read.js CC34] Binary-doc probe extracted verbatim from
  // _readFile into a single owner: returns the tool result when it owns the read,
  // or null to fall through to the legacy utf8 path (sandbox miss / no text /
  // extractor crash). _readFile keeps only the cheap ext gate — behaviour identical.
  async function _tryBinaryDocRead(self, filePath, _ext) {
    const _normalized = self._normalizeLocalFilePath(filePath);
    if (!self._checkFileSandbox(_normalized) || !boundary.exists(_normalized)) return null;
    try {
      const { extractDocumentAsset } = require("../ai/document-extractor");
      const _extracted = await extractDocumentAsset(
        { path: _normalized, name: path.basename(_normalized), assetType: _ext.slice(1) },
        { maxChars: 20000 },
      );
      if (_extracted && _extracted.text && _extracted.text.trim().length > 0) {
        const _meta = `[Extracted from ${path.basename(_normalized)} (${_ext.slice(1).toUpperCase()}, ${_extracted.truncated ? "truncated" : "full text"}) — use read_document for full content]\n`;
        return {
          success: true,
          content: _wrapInternalDoc(_normalized, _meta + _extracted.text),
          extracted: true,
          truncated: !!_extracted.truncated,
          totalLines: undefined,
        };
      }
      // Extractor produced no text (e.g. scanned/image PDF) — fall through to
      // standard utf8 read which will yield mojibake, but the meta line below
      // would be misleading, so return a clear message instead.
      return {
        success: false,
        error: `${path.basename(_normalized)} is a binary document (${_ext.slice(1).toUpperCase()}) but no text could be extracted — it may be a scanned/image-only file. Ask the user to send it via chat attachment (which uses vision OCR), or use read_document.`,
      };
    } catch (_extractErr) {
      // Extraction crashed — fall through to legacy utf8 read as last resort
      _warnSwallowed("document extract", _extractErr);
    }
    return null;
  }

  // [debt row 191 file-ops-read.js CC22] Daily-log alias owner, extracted verbatim
  // from _readFile. [P3-93 2026-10-30] The "daily log" phrase is a habit, not a
  // path: P3-64 put the real filename IN the error and 5 identical calls still
  // landed in the next 14h (Brian ×2, HugoDay ×3). Resolving here means the habit
  // costs zero round-trips, and the note keeps the substitution visible. Only
  // fires for that alias shape, only when nothing exists at the requested path,
  // so every other read behaves exactly as before.
  // Returns the (possibly rewritten) path + three result decorations; a lookup
  // crash is swallowed (best-effort: must never break a normal read).
  async function _resolveReadAlias(self, filePath, normalizedPath) {
    let note = "";
    let resolved = null;
    let missNote = "";
    try {
      const { resolveDailyLogAlias } = require("../runtime/path-suggest");
      const _alias = resolveDailyLogAlias(normalizedPath, { dataDir: self.dataDir });
      if (_alias && _alias.path) {
        normalizedPath = _alias.path;
        note = `[${_alias.note}]\n`;
        resolved = { requested: filePath, resolved: _alias.path };
      } else if (_alias) {
        // Recognised the alias but has nothing to serve (a day that has no log):
        // answer with the real directory + the logs that exist, not the cwd dump.
        missNote = _alias.note;
      }
    } catch (e) {
      /* best-effort: an alias lookup failure must never break a normal read */
      _warnSwallowed("daily-log alias lookup", e);
    }
    return { normalizedPath, note, resolved, missNote };
  }

  // [debt row 191] Line-range mode owner, extracted verbatim from _readFile:
  // owns the window slice + its truncation branch. Every string identical.
  function _readLineRange(normalizedPath, allLines, totalLines, startLine, endLine, aliasNote, aliasField) {
    const s = Math.max(1, Math.round(startLine || 1));
    const e = Math.min(totalLines, Math.round(endLine || totalLines));
    const slice = allLines.slice(s - 1, e).join("\n");
    const meta = `[Lines ${s}–${e} of ${totalLines.toLocaleString()} | file: ${path.basename(normalizedPath)}]\n`;
    const content = aliasNote + meta + slice;
    if (content.length > MAX_CHARS) {
      const truncNote = `\n\n[RANGE TRUNCATED at ${MAX_CHARS.toLocaleString()} chars — reduce the line range to get full content.]`;
      return {
        success: true,
        content: _wrapInternalDoc(normalizedPath, content.substring(0, MAX_CHARS) + truncNote),
        truncated: true,
        ...aliasField,
      };
    }
    return {
      success: true,
      content: _wrapInternalDoc(normalizedPath, content),
      linesReturned: e - s + 1,
      totalLines,
      ...aliasField,
    };
  }

  // [debt row 191] Full-file mode owner, extracted verbatim from _readFile:
  // owns the small-file happy path + the oversized-file guidance note.
  function _readFullFile(normalizedPath, raw, totalLines, totalChars, aliasNote, aliasField) {
    if (totalChars <= MAX_CHARS) {
      return {
        success: true,
        content: _wrapInternalDoc(normalizedPath, aliasNote + raw),
        totalLines,
        ...aliasField,
      };
    }
    // File exceeds limit — return first slice with navigation guidance
    const note =
      `\n\n[FILE TRUNCATED: showing first ${MAX_CHARS.toLocaleString()} of ${totalChars.toLocaleString()} chars (${totalLines.toLocaleString()} lines total). ` +
      `To read a specific section: call read_file again with startLine and endLine params. ` +
      `To find the right line numbers: shell_exec grep -n 'searchTerm' '${normalizedPath}']`;
    return {
      success: true,
      content: _wrapInternalDoc(normalizedPath, aliasNote + raw.substring(0, MAX_CHARS) + note),
      truncated: true,
      totalChars,
      totalLines,
      ...aliasField,
    };
  }

  // [debt row 191] Read-failure owner, extracted verbatim from _readFile's catch:
  // [P2-21 2026-10-27] ENOENT no longer wastes a blind round-trip: agents guess
  // file names (fleet audit 2026-10-27: an agent read sites/example.com.json
  // — the real file was www.example.com.json; 12× missing-file across 5
  // agents in one 14h window). Suggest near-matches from the same directory so
  // the very next call lands instead of another guess.
  /**
   * [deep-audit w59] A missing path is sometimes not a path at all. Fleet audit (12h): 12 missing-file failures
   * across 4 agents; Brian called read_file with "2026-11-02-prod-cjk-font-tofu-verify dna lesson" — a search
   * phrase. The near-match suggester cannot help there (nothing is near a sentence), so the answer must name the
   * tools that CAN: memory_query, search_code, list_directory. One hint saves the next round-trip.
   */
  function _looksLikeDescription(p) {
    const base =
      String(p || "")
        .split(/[\\/]/)
        .pop() || "";
    if (!base || base === "." || base === "..") return false;
    const hasSpace = /\s/.test(base);
    const hasExt = /\.[a-z0-9]{1,6}$/i.test(base);
    const wordy = base.split(/\s+/).filter(Boolean).length >= 3;
    return hasSpace && !hasExt && wordy;
  }

  function _descriptionHint(normalizedPath) {
    return _looksLikeDescription(normalizedPath)
      ? " This looks like a search phrase, not a file path — use memory_query or search_code to find it, or list_directory to see what exists."
      : "";
  }

  function _readMissError(normalizedPath, aliasMissNote, e) {
    if (e && e.code === "ENOENT") {
      if (aliasMissNote) {
        // [P3-93] The alias was understood but that day has no log — the
        // actionable answer is the directory + the dates that exist.
        return {
          success: false,
          error: e.message + " [" + aliasMissNote + "]" + _descriptionHint(normalizedPath),
        };
      }
      // [P3-15] shared with list_directory + edit_file so every path miss
      // answers with what actually exists (P2-21 logic, extracted).
      const { suggestForMissingPath } = require("../runtime/path-suggest");
      return {
        success: false,
        error: e.message + suggestForMissingPath(normalizedPath) + _descriptionHint(normalizedPath),
      };
    }
    return { success: false, error: e.message };
  }

  // [debt row 191 file-ops-read.js] _readFile is now a thin orchestrator: cheap
  // gates + delegation to the five single owners above (binary-doc probe, alias
  // resolver, line-range mode, full-file mode, miss error). CC 22 -> ~4; every
  // early-return path and error string preserved verbatim.
  ToolExecutor.prototype._readFile = async function (filePath, startLine, endLine) {
    if (!filePath) return { success: false, error: "No file path provided" };
    // ── Binary document detection: route PDF/DOCX/XLSX/PPTX through text extractor ──
    // (utf8 readFileSync on these formats yields mojibake garbage for the LLM)
    const _ext = path.extname(filePath).toLowerCase();
    if (_BINARY_DOC_EXTS.includes(_ext) && startLine == null && endLine == null) {
      const _bin = await _tryBinaryDocRead(this, filePath, _ext);
      if (_bin) return _bin;
    }
    const _alias = await _resolveReadAlias(this, filePath, this._normalizeLocalFilePath(filePath));
    const aliasNote = _alias.note;
    const aliasField = _alias.resolved ? { aliasResolved: _alias.resolved } : {};
    if (!this._checkFileSandbox(_alias.normalizedPath)) {
      return {
        success: false,
        error:
          "File access is currently limited to YOY's own storage because 'Access My Files' is OFF in Security settings. Enable it to access files elsewhere on this computer. YOY data folder: " +
          (this.dataDir || "YOY data directory"),
      };
    }
    try {
      const raw = boundary.read(_alias.normalizedPath, "utf8");
      const allLines = raw.split("\n");
      const totalLines = allLines.length;

      // ── Line-range mode (startLine/endLine provided) ──────────────────────
      if (startLine != null || endLine != null) {
        return _readLineRange(_alias.normalizedPath, allLines, totalLines, startLine, endLine, aliasNote, aliasField);
      }

      // ── Full-file mode ─────────────────────────────────────────────────────
      return _readFullFile(_alias.normalizedPath, raw, totalLines, raw.length, aliasNote, aliasField);
    } catch (e) {
      return _readMissError(_alias.normalizedPath, _alias.missNote, e);
    }
  };

  // CLIPBOARD — cross-platform (pbpaste/pbcopy on Mac, PowerShell on Windows)
  ToolExecutor.prototype._clipboardRead = async function () {
    // Issue #9: Clipboard may contain passwords, API keys, or sensitive data
    if (this.approvalCallback) {
      const approved = await this.approvalCallback("clipboard_read", {
        description: "Read your clipboard contents",
        sensitive: true,
        privacy: "Clipboard may contain passwords, API keys, or private data.",
      });
      if (!approved)
        return {
          success: false,
          error: "Clipboard read cancelled — not approved by user.",
        };
    }
    if (process.platform === "darwin") {
      return _clipboardExec("pbpaste", { ok: (out) => ({ success: true, text: out }) });
    }
    return this._execPS("Get-Clipboard", null, (stdout) => ({
      success: true,
      text: stdout.trim(),
    }));
  };

  ToolExecutor.prototype._clipboardWrite = async function (text) {
    if (!text) return { success: false, error: "No text provided" };
    if (process.platform === "darwin") {
      return _clipboardExec("pbcopy", {
        input: text,
        ok: () => ({ success: true, message: "Copied to clipboard" }),
      });
    }
    const safe = text.replace(/'/g, "''");
    return this._execPS(`Set-Clipboard -Value '${safe}'`, "Copied to clipboard");
  };
}

module.exports = { applyReadOpsMixin };
