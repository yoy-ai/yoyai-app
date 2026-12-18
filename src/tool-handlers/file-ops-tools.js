/**
 * File Operations Tools Mixin
 * Extracted from tool-executor.js — Wave 3 split phase 2
 * Methods: _normalizeLocalFilePath, _checkFileSandbox, _looksLikeBareAttachedFilename,
 *          _readFile, _clipboardRead, _clipboardWrite
 *          (_shouldValidateSyntax, _validateSyntax → ./file-syntax-validation.js [C492])
 *          (_openUrl, _cacheRemoteImageLocally → ./file-ops-url-media.js [C493])
 *          (_createBackup, _duplicateToDesktop, _writeFile → ./file-ops-write.js [C494])
 */

const fs = require("fs");
const _getPath = require("../runtime/paths").getPath; // mixin-local (parent scope not visible)
const path = require("path");
const os = require("os");
const { exec, execFile } = require("child_process");
const crypto = require("crypto");
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  logger = console;
}

// ── [P2-4 2026-10-24] repeated-timeout detector ───────────────────────────────
// Fleet data (5h window): 57 shell_exec timeouts, dominated by agents re-running
// IDENTICAL full-disk scans (find ~ -name X) for targets that don't exist — one
// mini agent retried a single search 27 times. The 120s kill is correct; the
// missing piece was telling the model "this EXACT command already timed out —
// change strategy (mdfind / background / conclude not-found)".
const socialReader = require("../tools/social-readers"); // mixin-local (parent scope not visible)

// [AME C486] _runCommand band + shell-timeout/diag helpers extracted to ./shell-run-command.js
const _shellRun = require("./shell-run-command");
const { applySyntaxValidationMixin } = require("./file-syntax-validation");
const { applyUrlMediaMixin } = require("./file-ops-url-media"); // [AME C493]
const { applyWriteOpsMixin } = require("./file-ops-write"); // [AME C494]
const { applyReadOpsMixin } = require("./file-ops-read"); // [AME C495]

function applyFileOpsMixin(ToolExecutor) {
  ToolExecutor.prototype._normalizeLocalFilePath = function (filePath) {
    if (!filePath || typeof filePath !== "string") return filePath;
    try {
      let normalized = filePath.trim();
      // B1-FIX: expand leading ~/ or ~ to home directory (path.isAbsolute returns false for ~)
      if (normalized === "~" || normalized.startsWith("~/") || normalized.startsWith("~\\")) {
        normalized = path.join(os.homedir(), normalized.slice(1));
      }
      if (/^file:\/\//i.test(normalized)) {
        normalized = decodeURIComponent(normalized.replace(/^file:\/\//i, ""));
        normalized = normalized.replace(/^\/+/, "");
        if (/^[A-Za-z]:/.test(normalized)) {
          return normalized.replace(/\//g, path.sep);
        }
        return path.sep + normalized.replace(/\//g, path.sep);
      }
      return normalized;
    } catch (_) {
      return filePath;
    }
  };

  ToolExecutor.prototype._checkFileSandbox = function (filePath) {
    // A1/C3 fix: use this.dataDir (cross-platform) instead of process.env.APPDATA (Windows-only).
    // process.env.APPDATA is undefined on macOS/Linux — caused sandbox to reject ALL paths including
    // YOY's own files. Design contract: anything inside DATA_DIR is always accessible regardless of
    // the fileAccess security toggle. fileAccess = permission to reach OUTSIDE DATA_DIR only.
    try {
      const config = this.loadConfig ? this.loadConfig() : {};
      const sec = config.security || {};

      // fileAccess ON → full PC access (user explicitly enabled it)
      if (sec.fileAccess) return true;

      const normalizedPath = this._normalizeLocalFilePath(filePath);
      const resolved = path.resolve(normalizedPath);
      const resolvedLower = resolved.toLowerCase();

      // Build allowed roots — everything inside DATA_DIR is always permitted.
      // DATA_DIR covers: memory/, config.json, media/, user_works/, generated_images/,
      // attachments/, managed_media/, skills/, backups/, session.json, etc.
      const allowedRoots = [
        this.dataDir, // primary: all of DATA_DIR
        path.join(__dirname, ".."), // YOY app source/assets (read-only internal)
      ]
        .filter(Boolean)
        .map((p) => path.resolve(p).toLowerCase());

      if (allowedRoots.some((root) => resolvedLower.startsWith(root))) {
        return true;
      }

      // [2026-12-07] A path the user attached to THIS turn is inside the trust boundary for this
      // turn — exact resolved match only. The toggle above keeps meaning "reach anything".
      if (this._isTurnGrantedPath(filePath)) return true;

      return false;
    } catch (e) {
      return true; // fail-open on unexpected errors (better than breaking YOY internals)
    }
  };

  // ── [2026-12-07 Charles] turn-scoped grant for files the user ATTACHED ──────────────────────
  // Found by a keyed E2E run: 7 of 10 attachments came back CANNOT-READ because 'Access My Files'
  // is OFF by default and read_file refused the very path attachment-content.js had just told the
  // model to read. Handing a file over IS the consent to read THAT file. Exact resolved paths only,
  // replaced every turn, read-only (see src/runtime/sdk/turn-attachment-grant.js).
  ToolExecutor.prototype.grantTurnPaths = function (paths) {
    const granted = new Set();
    for (const p of Array.isArray(paths) ? paths : []) {
      if (typeof p !== "string" || !p.trim()) continue;
      try {
        granted.add(path.resolve(this._normalizeLocalFilePath(p)));
      } catch (e) {
        // an unresolvable path grants nothing — said, not swallowed
        console.debug("[sandbox] turn grant: skipped an unresolvable path: " + ((e && e.message) || e));
      }
    }
    this._turnGrantedPaths = granted;
    if (granted.size > 0) console.debug("[sandbox] turn grant: " + granted.size + " attached path(s) readable this turn");
    return granted.size;
  };

  /** True only for an exact resolved match of a path attached THIS turn. Never a prefix, never a sibling. */
  ToolExecutor.prototype._isTurnGrantedPath = function (filePath) {
    const granted = this._turnGrantedPaths;
    if (!granted || granted.size === 0 || typeof filePath !== "string" || !filePath) return false;
    try {
      return granted.has(path.resolve(this._normalizeLocalFilePath(filePath)));
    } catch (_e) {
      return false;
    }
  };

  ToolExecutor.prototype._looksLikeBareAttachedFilename = function (filePath) {
    if (!filePath || typeof filePath !== "string") return false;
    const trimmed = filePath.trim();
    if (!trimmed) return false;
    if (/^[A-Za-z]:[\\/]/.test(trimmed)) return false;
    if (/^file:\/\//i.test(trimmed)) return false;
    if (trimmed.includes("\\") || trimmed.includes("/")) return false;
    // Detects bare attachment filenames: .pdf .docx .txt .png .jpg .webp
    return /\.(pdf|docx?|txt|png|jpe?g|webp)$/i.test(trimmed);
  };

  // [AME C495] _readFile extracted to ./file-ops-read.js
  applyReadOpsMixin(ToolExecutor);

  // ── P0-1: Safe Write with Diff-Preview, Auto-Backup, Syntax Validation ──
  // Prevents blind-write crashes (broken braces, orphaned blocks).
  // Inspired by DesktopCommanderMCP's diff-preview pattern.
  // Layer sits INSIDE _writeFile — transparent to callers, no UI changes needed.
  // Fix 31Aug2026: was bare assignment (implicit global) after mixin extraction —
  // this._SAFE_WRITE_EXTENSIONS was undefined → every _writeFile threw
  // "Cannot read properties of undefined (reading '.ext')". Now on prototype.

  // [AME C492] syntax-validation family extracted → ./file-syntax-validation
  applySyntaxValidationMixin(ToolExecutor);

  // [AME C494] _createBackup + _duplicateToDesktop + _writeFile extracted
  // to ./file-ops-write.js (Save Policy Phase 3 band)
  applyWriteOpsMixin(ToolExecutor);


  // [AME C486] _runCommand moved to ./shell-run-command.js — applied in-place to keep host wiring identical
  _shellRun.applyShellRunMixin(ToolExecutor);

  // [AME C493] _openUrl + _cacheRemoteImageLocally extracted to ./file-ops-url-media.js
  // (also fixes missing turndown/structured extractor requires — closure loss from C481)
  applyUrlMediaMixin(ToolExecutor);
}

module.exports = {
  applyFileOpsMixin,
  _normalizeTimedCmd: _shellRun._normalizeTimedCmd,
  _noteShellTimeout: _shellRun._noteShellTimeout,
  _buildShellTimeoutMessage: _shellRun._buildShellTimeoutMessage,
  _clampDiag: _shellRun._clampDiag,
};

// Fix 25Sep2026: cross-platform python binary — 'python3' does not exist on Windows
