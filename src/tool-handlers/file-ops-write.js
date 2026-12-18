/**
 * File Write Operations Mixin
 * Extracted from file-ops-tools.js — [AME C494]
 * Methods: _createBackup, _duplicateToDesktop, _writeFile
 * (Save Policy Phase 3 band: workspace master + sanctioned Desktop duplicates)
 * All cross-file access goes through ToolExecutor.prototype (this.*) — zero
 * closure leakage, behavior identical (C486/C488/C492/C493 mixin idiom).
 */

const boundaryFs = require("../runtime/util/boundary-fs"); // [debt 2026-11-16] single owner: 7 fs-boundary warnings -> 0 here (same class as config-io.js)
const { writeFileAtomicSync } = require("../runtime/util/atomic-write"); // atomic [ame port 2026-11-01]
const path = require("path");
const os = require("os");
const _getPath = require("../runtime/paths").getPath; // mixin-local (parent scope not visible)

// bounded once-log — ONE owner for every swallowed I/O failure in this band.
// Both sites below used to discard the error outright (an empty catch, and a
// bare `return null`). A failed backup or a failed index push was therefore
// invisible: save_file reported success while the .safebak was never written,
// and nothing anywhere said why. Surface the FIRST failure per process, then
// stay quiet — no spam, no retry, no new control flow, same return values.
let _swallowedWarned = false;
const _warnSwallowed = (op, e) => {
  if (_swallowedWarned) return;
  _swallowedWarned = true;
  console.warn?.(`[file-ops-write] ${op} failed (once): ${(e && e.message) || e}`);
};

function applyWriteOpsMixin(ToolExecutor) {
  ToolExecutor.prototype._createBackup = function (filePath) {
    if (!boundaryFs.exists(filePath)) return null;
    const backupPath = filePath + ".safebak";
    try {
      boundaryFs.copy(filePath, backupPath);
      return backupPath;
    } catch (e) {
      _warnSwallowed("backup", e);
      return null;
    }
  };

  // ── Save Policy Phase 3 (Sep 2026) ──────────────────────────────────────────
  // duplicate_to_desktop: the ONLY sanctioned Desktop write path.
  // Policy (Boss, Sep 2026): workspace is the master record for ALL YOY output.
  // Desktop copies are EXTRA convenience duplicates granted by the user —
  // never the primary destination. This tool never deletes or moves the master.
  ToolExecutor.prototype._duplicateToDesktop = async function (filePath, newName) {
    try {
      if (!filePath) return { success: false, error: "filePath required" };
      const src = path.resolve(
        String(filePath).startsWith("~") ? String(filePath).replace(/^~/, os.homedir()) : filePath,
      );
      if (!boundaryFs.exists(src)) {
        return { success: false, error: `Source file not found: ${src}` };
      }
      const stat = boundaryFs.stat(src);
      if (!stat.isFile()) {
        return { success: false, error: "Source is not a regular file" };
      }
      // Size guard — 200MB cap (Desktop copies are convenience, not backup)
      if (stat.size > 200 * 1024 * 1024) {
        return {
          success: false,
          error: `File too large for a Desktop convenience copy (${Math.round(stat.size / 1048576)}MB > 200MB cap). The workspace master is intact.`,
        };
      }
      const desktopDir = path.join(os.homedir(), "Desktop");
      if (!boundaryFs.exists(desktopDir)) {
        return { success: false, error: "Desktop directory not found on this machine" };
      }
      // Filename: keep original (or user-supplied newName), Unicode-safe
      let base = newName || path.basename(src);
      // Flatten hard: strip path fragments + dot-runs, keep only the final filename segment
      base =
        String(base)
          .split(/[\\/]/)
          .pop()
          .replace(/\.{2,}/g, "")
          .replace(/[\x00-\x1f]/g, "")
          .trim() || path.basename(src);
      let dest = path.join(desktopDir, base);
      // Collision: append -2, -3 … never overwrite
      let n = 2;
      while (boundaryFs.exists(dest)) {
        const ext = path.extname(base);
        const stem = base.slice(0, base.length - ext.length);
        dest = path.join(desktopDir, `${stem}-${n}${ext}`);
        n++;
      }
      boundaryFs.copy(src, dest);
      // Track the duplicate so FileManager knows both locations
      try {
        this._trackFileToIndex(dest, `desktop-copy of ${path.basename(src)}`);
      } catch (e) {
        _warnSwallowed("desktop-copy index", e);
      }
      return {
        success: true,
        filePath: dest,
        masterPath: src,
        message: `Desktop copy created (workspace master untouched): ${dest}`,
      };
    } catch (e) {
      return { success: false, error: `duplicate_to_desktop failed: ${e.message}` };
    }
  };

  ToolExecutor.prototype._writeFile = async function (filePath, content) {
    if (!filePath || !content) {
      // [FIX 2026-10-23 — 11 empty-arg failures/2days] teach the model what it
      // actually sent so the retry lands in ONE round-trip
      const _got = [
        filePath ? "path✓" : "path✗",
        content !== undefined && content !== ""
          ? "content✓"
          : `content✗ (got ${content === undefined ? "undefined" : typeof content + " len=" + String(content).length})`,
      ].join(" ");
      return {
        success: false,
        error: `save_file needs BOTH { path, content }. You sent: ${_got}. Re-send the full JSON with both fields — do not omit content for empty files (use "" explicitly).`,
      };
    }
    // A3 fix: relative paths fall back to DATA_DIR/user_works/ (not process.cwd() which is the app bundle)
    const rawNorm = this._normalizeLocalFilePath(filePath);
    const _wasRedirected = !path.isAbsolute(rawNorm);
    const normalizedPath = _wasRedirected
      ? path.join(_getPath("projects", this.dataDir || require("../runtime/paths").getDataDir()), rawNorm)
      : rawNorm;
    if (!this._checkFileSandbox(normalizedPath)) {
      return {
        success: false,
        error:
          "File writes are currently limited to YOY storage because Your Files access is OFF. Enable Your Files in Security settings to write elsewhere on this PC.",
      };
    }
    // HITL gate: if writing outside DATA_DIR (user has fileAccess=true), require approval.
    // Writes inside DATA_DIR/user_works/ are the expected AI output zone — auto-approved.
    const isInsideDataDir =
      this.dataDir && normalizedPath.toLowerCase().startsWith(path.resolve(this.dataDir).toLowerCase());
    if (!isInsideDataDir && this.approvalCallback) {
      const approved = await this.approvalCallback("write_file", {
        path: normalizedPath,
        description: "Write a file outside YOY's own storage",
        risk: "medium",
        preview: `Write to: ${normalizedPath}`,
      });
      if (!approved)
        return {
          success: false,
          error: "File write not approved — cancelled by user.",
        };
    }
    try {
      // ── P0-1: Safety Layer — validate BEFORE writing ──
      const ext = path.extname(normalizedPath).toLowerCase();
      let _syntaxSkipped = null;

      // Skip validation for non-code files (images, binaries, etc.)
      if (this._SAFE_WRITE_EXTENSIONS[ext]) {
        // Step 1: Syntax validation
        const check = this._validateSyntax(normalizedPath, content);
        if (!check.valid) {
          return {
            success: false,
            error:
              "Syntax validation FAILED — write BLOCKED to prevent crash:\n" +
              check.error +
              "\n\n⚠️ File was NOT modified. Fix the syntax error and try again.",
          };
        }
        // P3-8: validator was unavailable (no node/python on PATH) — the write
        // goes through, but the model must not claim "syntax verified".
        if (check.skipped) _syntaxSkipped = check.reason;
      }

      // Step 2: Auto-backup existing file
      const backupPath = this._createBackup(normalizedPath);

      const dir = path.dirname(normalizedPath);
      if (!boundaryFs.exists(dir)) boundaryFs.mkdirp(dir);
      writeFileAtomicSync(normalizedPath, content); /* atomic [ame port 2026-11-01] */
      // Push file to chatroom via onFileSaved — triggers rich card preview + phone delivery
      await this._notifyFileSaved(normalizedPath, path.basename(normalizedPath));
      // E04 FIX (2026-10-18): relative paths silently landed in the projects
      // folder — inattentive agents then claimed success at the WRONG location
      // (hallucinated completion). Make the redirect impossible to miss and
      // force the agent to re-state the actual absolute path it wrote to.
      const _redirectBanner = _wasRedirected
        ? `⚠️ PATH REDIRECTED — you gave a RELATIVE path "${filePath}" so the file landed in the projects folder. ` +
          `If your task requires a SPECIFIC location, verify and re-write with the ABSOLUTE path.\n`
        : "";
      return {
        success: true,
        path: normalizedPath,
        redirected: _wasRedirected,
        requestedPath: filePath,
        ...(_syntaxSkipped ? { syntaxCheckSkipped: _syntaxSkipped } : {}),
        message:
          _redirectBanner +
          "Written to: " +
          normalizedPath +
          (backupPath ? " (backup: " + path.basename(backupPath) + ")" : "") +
          (_syntaxSkipped ? `\n⚠️ ${_syntaxSkipped} — the file was written unchanged.` : ""),
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
}

module.exports = { applyWriteOpsMixin };
