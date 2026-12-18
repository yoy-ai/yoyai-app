/**
 * Source-File Tools Mixin — devMode/developerMode gated
 * Extracted from tool-executor.js — Wave 3 split phase 3
 * Methods: _readFileChunk, _writeSourceFile, _patchSourceFile
 * Gates: developer-mode check, YOY-install write protection (standard users),
 *        approvalCallback gate (write/patch), git checkpoint before write.
 */
// [P3-189] one source of truth for the shrink-guard advice (shared with edit_file's arm)
const { shrinkGuardHint } = require("./shrink-guard-hint");
// [P3-199] "oldText not found" gets a measurement (divergence point / near-miss cause /
// exact read window) instead of "read the file again" with no numbers.
const { describePatchMismatch } = require("./patch-mismatch");

// ── Single owners ──────────────────────────────────────────────────────────
// Each of these three mechanisms was copy-pasted into both _writeSourceFile and
// _patchSourceFile. The copies drifted: win-review TOOLHA-03 (case-insensitive
// Windows path compare) had to be applied twice, and the two change-log entries
// silently disagreed about their fields. One owner per mechanism now.

/** Error result when `resolved` sits inside YOY's own install, else null. */
function blockedByYoyInstall(resolved) {
  const installDir = process.platform === "win32" ? "C:\\Program Files\\YOY AI" : "/Applications/yoyai.app";
  const norm = (p) => String(p).toLowerCase().replace(/\\/g, "/");
  if (!norm(resolved).startsWith(norm(installDir))) return null;
  return { success: false, error: "\u{1F6E1}\u{FE0F} YOY app files are protected and cannot be modified." };
}

/** Timestamped backup + prune to the 20 newest per filename. Never throws. */
function backupBeforeWrite({ fs, path, logger, getPath, dataDir, resolved, label }) {
  try {
    const backupDir = getPath("backups", dataDir);
    fs.mkdirSync(backupDir, { recursive: true });
    if (!fs.existsSync(resolved)) return;
    const base = path.basename(resolved);
    const bak = path.join(backupDir, `${base}.${Date.now()}.bak`);
    fs.copyFileSync(resolved, bak);
    const all = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith(base) && f.endsWith(".bak"))
      .sort();
    if (all.length > 20) {
      for (const f of all.slice(0, all.length - 20)) fs.unlinkSync(path.join(backupDir, f));
    }
    logger.debug(`[devMode] File backup (${label}): ${base}`);
  } catch (bakErr) {
    console.warn("[devMode] Backup warning:", bakErr.message?.slice(0, 100));
  }
}

/** Append one audit-trail entry to the operational change-log. Never throws. */
function appendChangeLog({ fs, path, getPath, dataDir, resolved, tag, linesNote, reason, includeAgent }) {
  const changeLogDir = getPath("operational", dataDir);
  if (!fs.existsSync(changeLogDir)) fs.mkdirSync(changeLogDir, { recursive: true });
  const changeLogPath = path.join(changeLogDir, "change-log.md");
  const agent = process.env.YOY_BUILD_CONFIG ? path.basename(process.env.YOY_BUILD_CONFIG, ".config.json") : "standard";
  const logEntry =
    `\n## ${new Date().toISOString()}${tag ? ` ${tag}` : ""}\n` +
    `- **File:** \`${resolved}\`\n` +
    `- **Lines:** ${linesNote}\n` +
    `- **Reason:** ${reason || "(no reason given)"}\n` +
    (includeAgent ? `- **Agent:** ${agent}\n` : "");
  try {
    fs.appendFileSync(changeLogPath, logEntry, "utf8");
  } catch (logErr) {
    console.warn("[devMode] change-log append failed:", logErr.message);
  }
  return changeLogPath;
}

function applySourceFileMixin(ToolExecutor) {
  /**
   * Resolve write authority for a single write.
   *
   * 2026-11-16 (T2-AX): devMode and developerMode used to be the ONLY way past the gates below,
   * which is why a delegated worker could never fix a file: its only options were "no" and an
   * all-or-nothing, never-expiring developer switch. A write lease is the missing middle — a
   * signed grant scoped to the exact paths of one task, with maxFiles/maxLines/TTL.
   *
   * A presented lease is evaluated even on a developer instance, so a caller that explicitly
   * asked to act under a lease is actually bounded by it.
   *
   * @returns {{ok:true, via:string}|{ok:false, reason:string, detail?:string}}
   */
  ToolExecutor.prototype._writeAuthority = function (filePath, lines, taskKeyHint) {
    let leaseToken = this.writeLeaseToken;
    if (typeof leaseToken !== "string" || !leaseToken.trim()) {
      leaseToken = process.env.YOY_WRITE_LEASE;
    }
    return require("../runtime/sdk/write-lease-registry").authorizeWrite({
      devMode: this.devMode === true,
      developerMode: this.developerMode === true,
      leaseToken,
      filePath,
      lines: Number.isInteger(lines) && lines > 0 ? lines : 0,
      taskKey: taskKeyHint || this.taskKey || process.env.YOY_TASK_KEY,
    });
  };

  /** One refusal shape for every gate, so a worker can report the reason verbatim. */
  ToolExecutor.prototype._authorityRefusal = function (tool, verdict) {
    const reason = verdict && verdict.reason ? verdict.reason : "NO_WRITE_AUTHORITY";
    const detail = verdict && verdict.detail ? ` ${verdict.detail}` : "";
    return {
      success: false,
      error:
        `${tool}: write refused (${reason}).${detail}` +
        (reason === "NO_WRITE_AUTHORITY"
          ? " Enable Settings → Advanced → Developer Mode, or present a write lease for the files in this task."
          : ""),
    };
  };

  ToolExecutor.prototype._readFileChunk = async function (filePath, startLine, endLine) {
    // [P3-27] A missing path used to fall through to fs.readFileSync(undefined), which
    // threw `The "path" argument must be of type string. Received undefined` — a Node
    // internal that tells the caller nothing (fleet: Brian 2026-10-27T06:53:49Z, white turn).
    if (typeof filePath !== "string" || !filePath.trim())
      return {
        success: false,
        error:
          "read_file_chunk: filePath is required. " +
          `Received ${JSON.stringify(filePath)}. Use filePath (aliases: path, file, filename). ` +
          'Line ranges are 1-based: {filePath: "/abs/f.md", startLine: 1, endLine: 200}.',
      };
    const fs = require("./source-file-fs"); // audited fs boundary (debt 2026-11-16): one owner for the mixin fs traffic, gated upstream by _writeAuthority/blockedByYoyInstall/approvalCallback
    const logger = require("../runtime/logger"); // mixin-local (parent scope not visible)
    // Mixin-local canonical path resolver — parent module scope is NOT visible
    // to mixed-in methods (bug: backups/changelog silently failed since extraction)
    const _getPath = require("../runtime/paths").getPath;
    const path = require("path");
    // FIX 2026-09-14: os was never required in this mixin-local scope, yet
    // os.homedir() is used below for ~ expansion. Every read_file_chunk call
    // on a "~/..." path threw ReferenceError: os is not defined → the step
    // failed → 5 consecutive failures tripped ERROR_LOOP_THRESHOLD and the
    // agent aborted mid-task. Mixin methods cannot see the parent module scope,
    // so every dependency must be required locally (fs/logger/path already are).
    const os = require("os");
    try {
      // B1-FIX: expand ~ before isAbsolute check (~ is not absolute per path.isAbsolute)
      const expandedPath =
        typeof filePath === "string" && (filePath === "~" || filePath.startsWith("~/") || filePath.startsWith("~\\"))
          ? path.join(os.homedir(), filePath.slice(1))
          : filePath;
      // Resolve relative paths against projectRoot
      const resolved = path.isAbsolute(expandedPath)
        ? expandedPath
        : path.join(this.projectRoot || process.cwd(), expandedPath);
      // READ GATE. A delegated worker cannot fix a file it cannot read, so the same authority
      // governs reads — but reads never consume the lease's line budget (lines=0).
      const _readAuth = this._writeAuthority(resolved, 0);
      if (!_readAuth.ok) return this._authorityRefusal("read_file_chunk", _readAuth);
      const content = fs.readFileSync(resolved, "utf8");
      const lines = content.split("\n");
      const totalLines = lines.length;
      const from = Math.max(1, startLine || 1);
      const to = Math.min(totalLines, endLine || totalLines);
      const chunk = lines.slice(from - 1, to).join("\n");
      return {
        success: true,
        filePath: resolved,
        startLine: from,
        endLine: to,
        totalLines,
        content: chunk,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
  ToolExecutor.prototype._writeSourceFile = async function (filePath, content, reason) {
    // [P3-27] Missing/!string filePath used to reach path.isAbsolute(undefined) → raw
    // TypeError "The path argument must be of type string" with no hint. Fail early,
    // name the accepted keys, and report what actually arrived.
    if (typeof filePath !== "string" || !filePath.trim())
      return {
        success: false,
        error:
          "write_source_file: filePath is required. " +
          `Received ${JSON.stringify(filePath)}. Use filePath (aliases: path, file, filename).`,
      };
    if (typeof content !== "string")
      return {
        success: false,
        error:
          `write_source_file: content must be a string — received ${content === null ? "null" : typeof content}. ` +
          "Pass the full file body as one string.",
      };
    const fs = require("./source-file-fs"); // audited fs boundary (debt 2026-11-16): one owner for the mixin fs traffic, gated upstream by _writeAuthority/blockedByYoyInstall/approvalCallback
    const path = require("path");
    const { execSync } = require("child_process");
    const _getPath = require("../runtime/paths").getPath; // mixin-local (parent scope not visible)
    const expandUserPath = require("../runtime/paths").expandUserPath; // [P3-24] "~/x" → /Users/…
    const logger = require("../runtime/logger"); // mixin-local (parent scope not visible)
    try {
      // [P3-24 2026-10-27] Expand "~" first: path.join(projectRoot, "~/x") produced
      // "<projectRoot>/~/x", so the write failed with a path that cannot exist.
      const expandedPath = expandUserPath(filePath);
      const resolved = path.isAbsolute(expandedPath)
        ? expandedPath
        : path.join(this.projectRoot || process.cwd(), expandedPath);
      // THE WRITE GATE (devMode / developerMode / write lease). Authoritative for the whole
      // function: every write below this line has already been permitted exactly once, and the
      // lease's line budget is charged here so a runaway cell cannot rewrite a file repeatedly.
      const _auth = this._writeAuthority(resolved, String(content).split("\n").length);
      if (!_auth.ok) return this._authorityRefusal("write_source_file", _auth);
      // Standard developerMode users cannot write to YOY's own installation (closed source)
      if (!this.devMode && this.developerMode) {
        const blocked = blockedByYoyInstall(resolved);
        if (blocked) return blocked;
      }
      // Build diff for approval preview
      const currentContent = fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "(new file)";
      const currentLines = currentContent === "(new file)" ? [] : currentContent.split("\n");
      const newLines = content.split("\n");
      const added = newLines.filter((l) => !currentLines.includes(l)).length;
      const removed = currentLines.filter((l) => !newLines.includes(l)).length;
      const diffSummary =
        `File: ${path.relative(this.projectRoot || process.cwd(), resolved)}\n` +
        `Lines: ${currentLines.length} → ${newLines.length} (+${added} -${removed})\n` +
        `Reason: ${reason || "(no reason given)"}`;
      // Approval gate — user must explicitly approve before any write
      if (this.approvalCallback) {
        const approved = await this.approvalCallback("write_source_file", {
          filePath: resolved,
          diffSummary,
          reason,
          linesAdded: added,
          linesRemoved: removed,
        });
        if (!approved) return { success: false, error: "Write declined by user." };
      }
      // ── SAFETY GUARD: shrink protection ──
      // Overwriting a substantially larger file with much smaller content is
      // almost always a truncated-payload bug (same guard as _patchSourceFile).
      {
        let _existing = null;
        try {
          _existing = fs.readFileSync(resolved, "utf8");
        } catch (readErr) {
          // bounded: a pre-read miss only weakens the shrink guard, it is not a write failure
          logger.debug(`[devMode] shrink-guard pre-read unavailable: ${readErr.message?.slice(0, 100)}`);
        }
        if (_existing && _existing.length > 0 && content.length < _existing.length * 0.5) {
          return {
            success: false,
            error: shrinkGuardHint({
              existingChars: _existing.length,
              incomingChars: content.length,
              toolName: "write_source_file",
            }),
          };
        }
      }
      // Timestamped backup checkpoint before write (no git commits on main)
      backupBeforeWrite({ fs, path, logger, getPath: _getPath, dataDir: this.dataDir, resolved, label: "write" });
      // Write the file
      if (!fs.existsSync(path.dirname(resolved))) {
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
      }
      fs.writeFileSync(resolved, content, "utf8");
      // Permanent audit trail
      const changeLogPath = appendChangeLog({
        fs,
        path,
        getPath: _getPath,
        dataDir: this.dataDir,
        resolved,
        tag: "",
        linesNote: `${currentLines.length} → ${newLines.length} (+${added} -${removed})`,
        reason,
        includeAgent: true,
      });
      return {
        success: true,
        filePath: resolved,
        linesAdded: added,
        linesRemoved: removed,
        changeLogPath,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
  ToolExecutor.prototype._patchSourceFile = async function (filePath, oldText, newText, reason) {
    // [P3-27] Same class as _writeSourceFile: a missing path / missing oldText reached
    // fs + String.prototype APIs and surfaced as a raw TypeError or a bogus
    // "oldText not found in <garbage path>". Fail early with the real contract.
    if (typeof filePath !== "string" || !filePath.trim())
      return {
        success: false,
        error:
          "patch_source_file: filePath is required. " +
          `Received ${JSON.stringify(filePath)}. Use filePath (aliases: path, file, filename).`,
      };
    if (typeof oldText !== "string" || !oldText)
      return {
        success: false,
        error: "patch_source_file: oldText is required (non-empty string) — the exact text to replace.",
      };
    if (typeof newText !== "string")
      return {
        success: false,
        error: `patch_source_file: newText must be a string — received ${newText === null ? "null" : typeof newText}.`,
      };
    const fs = require("./source-file-fs"); // audited fs boundary (debt 2026-11-16): one owner for the mixin fs traffic, gated upstream by _writeAuthority/blockedByYoyInstall/approvalCallback
    const path = require("path");
    const { execSync } = require("child_process");
    const _getPath = require("../runtime/paths").getPath; // mixin-local (parent scope not visible)
    const expandUserPath = require("../runtime/paths").expandUserPath; // [P3-24] "~/x" → /Users/…
    const logger = require("../runtime/logger"); // mixin-local (parent scope not visible)
    try {
      // [P3-24 2026-10-27] Expand "~" first: path.join(projectRoot, "~/x") produced
      // "<projectRoot>/~/x", so the patch failed "File not found" on a file the agent
      // was looking straight at (edit_file inline mode + apply_patch).
      const expandedPath = expandUserPath(filePath);
      const resolved = path.isAbsolute(expandedPath)
        ? expandedPath
        : path.join(this.projectRoot || process.cwd(), expandedPath);
      // THE WRITE GATE (devMode / developerMode / write lease) — charged with the number of
      // lines this patch adds, so maxLines means what it says.
      const _auth = this._writeAuthority(resolved, String(newText).split("\n").length);
      if (!_auth.ok) return this._authorityRefusal("patch_source_file", _auth);
      // Standard developerMode users cannot patch YOY's own installation (closed source)
      if (!this.devMode && this.developerMode) {
        const blocked = blockedByYoyInstall(resolved);
        if (blocked) return blocked;
      }
      if (!fs.existsSync(resolved)) return { success: false, error: `File not found: ${resolved}` };
      const currentContent = fs.readFileSync(resolved, "utf8");
      // Exact match required — no fuzzy matching
      // [P3-199] When the exact match misses, the bytes already in memory can say WHY
      // (stale line / CRLF / NFC vs NFD / trailing space / indentation / wrong file) and
      // where the match died — cheaper and more accurate than "re-read an 18KB ledger".
      if (!currentContent.includes(oldText)) {
        const _rel = path.relative(this.projectRoot || process.cwd(), resolved);
        const _diag = describePatchMismatch(currentContent, oldText);
        return {
          success: false,
          error: _diag
            ? `oldText not found in ${_rel}. ${_diag}`
            : `oldText not found in ${_rel}. ` +
              `Read the file again with read_file_chunk to get the exact current text.`,
        };
      }
      // Count occurrences — warn if more than one (ambiguous patch)
      const occurrences = currentContent.split(oldText).length - 1;
      if (occurrences > 1) {
        return {
          success: false,
          error: `oldText matches ${occurrences} locations in the file — too ambiguous. Make oldText longer/more unique so it matches exactly once.`,
        };
      }
      const newContent = currentContent.replace(oldText, () => newText);
      const currentLines = currentContent.split("\n").length;
      const newLines = newContent.split("\n").length;
      const diffSummary =
        `File: ${path.relative(this.projectRoot || process.cwd(), resolved)}\n` +
        `Lines: ${currentLines} → ${newLines} (Δ${newLines - currentLines})\n` +
        `Patch: replacing ${oldText.split("\n").length} lines with ${newText.split("\n").length} lines\n` +
        `Reason: ${reason || "(no reason given)"}`;
      // Approval gate
      if (this.approvalCallback) {
        const approved = await this.approvalCallback("write_source_file", {
          filePath: resolved,
          diffSummary,
          reason,
          linesAdded: newText.split("\n").length,
          linesRemoved: oldText.split("\n").length,
        });
        if (!approved) return { success: false, error: "Patch declined by user." };
      }
      // Timestamped backup checkpoint before patch (no git commits on main)
      backupBeforeWrite({ fs, path, logger, getPath: _getPath, dataDir: this.dataDir, resolved, label: "patch" });
      fs.writeFileSync(resolved, newContent, "utf8");
      appendChangeLog({
        fs,
        path,
        getPath: _getPath,
        dataDir: this.dataDir,
        resolved,
        tag: "[PATCH]",
        linesNote: `${currentLines} → ${newLines}`,
        reason,
        includeAgent: false,
      });
      return {
        success: true,
        filePath: resolved,
        linesBefore: currentLines,
        linesAfter: newLines,
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
}
module.exports = { applySourceFileMixin };
