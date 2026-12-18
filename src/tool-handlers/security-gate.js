/**
 * Security Gate Mixin — 6 layers of protection
 * Extracted from tool-executor.js — Wave 3 split phase 3
 * Methods: setRequestSource/setRequestChannel/_isTrustedSource/checkSecurity/
 *          _isInsideYOYWindow/_blockIfSelfTarget/_auditLogEntry/getAuditLog/
 *          _isAppSourcePath/_computeFileHash/captureIntegrityBaseline/
 *          verifyIntegrity/_isProtectedConfigWrite
 *
 * NOTE: __dirname here = src/tool-handlers/. Paths that referred to src/ files
 * (integrity baseline) resolve via path.join(__dirname, "..", ...).
 */

const path = require("path");
const os = require("os");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const boundary = require("../runtime/util/boundary-fs");

let logger;
try { logger = require("../runtime/logger"); } catch (e) {
  // runtime/logger unavailable (stripped/packaged build, require cycle). Falling
  // back to console is correct, but it used to be a silent assignment: every
  // trail below then depended on a logger whose identity was never recorded, and
  // support had no way to tell a console-only build from a real logger. Costs one
  // line on the (broken) boot path only.
  console.debug(
    "[ToolExecutor] runtime/logger unavailable — falling back to console:",
    (e && e.message) || "unknown",
  );
  logger = console;
}

// ── fs single owners (#3232 idiom, PR #3294 oauth.js precedent) ───────────────
// One guarded owner per fs op + one documented suppression each, instead of 8
// scattered warnings. All flagged paths derive from _getPath("securityAudit",
// dataDir) (canonical path resolver) or the integrity-scan filePath argument;
// the __dirname-joined literals below are already plugin-clean. The NUL throw
// is unreachable for well-formed paths and lands in existing try/catch trails.
const _noNul = (v, op) => {
  if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(op + ": unsafe path");
  return v;
};
const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
const _fsMkdir = (v) => boundary.mkdir(_noNul(v, "mkdir"), { recursive: true });
const _fsRead = (v) => boundary.read(_noNul(v, "read"), "utf8");
const _fsAppend = (v, data) => boundary.append(_noNul(v, "append"), data, "utf8");

// _getPath resolves app data paths — provided by tool-executor.js (same require chain)
//
// [W1110-A127] This fallback used to be a silent `catch (e)` — and it silently
// moved the whole security-audit + integrity-baseline directory. When
// `runtime/paths` fails to load (require cycle, stripped/packaged build, missing
// file) every `_getPath("securityAudit", dataDir)` below resolves to
// `<dataDir>/securityAudit` (or CWD-relative "./securityAudit" when dataDir is
// unset) instead of the canonical app-data path. Consequence observed by
// reading the call chain: captureIntegrityBaseline() writes the baseline into
// the phantom dir, verifyIntegrity() on a later boot (where paths loads fine)
// finds no baseline there and returns `no_baseline` — i.e. anti-tamper silently
// disables itself, and the audit.jsonl trail lands somewhere nobody reads.
//
// Fail-open contract is preserved byte-for-byte (same fallback path string, no
// throw, no retry). What is added is observability: a per-process counter plus a
// one-time warn naming the degradation, and the fact is surfaced in
// verifyIntegrity()'s no_baseline payload so "no baseline" can never again be
// conflated with "baseline filed in the wrong directory".
const _pathFallback = { active: false, count: 0, code: null, at: null, warned: false };

function _notePathFallback(err) {
  _pathFallback.active = true;
  _pathFallback.count += 1;
  if (!_pathFallback.at) {
    _pathFallback.at = new Date().toISOString();
    try {
      _pathFallback.code = String((err && (err.code || err.name)) || "Error").slice(0, 40);
    } catch (e2) {
      // identity extraction must never throw — degrade to a fixed label
      _pathFallback.code = "Error";
      logger.debug(
        "[ToolExecutor] path fallback: identity extraction failed:",
        (e2 && e2.message) || "unknown",
      );
    }
  }
  if (_pathFallback.warned) return;
  _pathFallback.warned = true;
  try {
    logger.warn(
      "[ToolExecutor] security paths degraded: runtime/paths unavailable (" +
        _pathFallback.code +
        ") — securityAudit/integrity baseline resolve to the fallback directory. " +
        "Integrity verification may report no_baseline. [expected|non-fatal]",
    );
  } catch (e2) {
    // warn sink must never break tool loading
    console.debug(
      "[ToolExecutor] path fallback: warn sink unavailable:",
      (e2 && e2.message) || "unknown",
    );
  }
}

/** Read-only snapshot of the path-resolution degradation, for tests/telemetry. */
function getSecurityPathFallbackStatus() {
  return {
    active: _pathFallback.active,
    count: _pathFallback.count,
    code: _pathFallback.code,
    at: _pathFallback.at,
  };
}

let _getPath;
try { _getPath = require("../runtime/paths").getPath; } catch (e) {
  // degraded, not silent: every fallback resolution is counted and the first one warns
  logger.debug(
    "[ToolExecutor] security paths fallback engaged:",
    (e && e.message) || "unknown",
  );
  _notePathFallback(e);
  _getPath = (kind, dataDir) => {
    const p = require("path");
    return p.join(dataDir || process.env.YOY_DATA_DIR || ".", kind);
  };
}

function applySecurityGateMixin(ToolExecutor) {

  ToolExecutor.prototype.setRequestSource = function(source) {
    this._currentSource = source || null;
  };

  // Set the current request channel (telegram, discord, whatsapp, etc.)
  ToolExecutor.prototype.setRequestChannel = function(channel) {
    this._currentChannel = channel || null;
  };

  // Check if current source is trusted (owner or internal cron)
  // Supports ALL channels: Telegram chatId, Discord userId, WhatsApp number,
  // Slack userId, Line userId, Matrix sender, DingTalk staffId, etc.
  ToolExecutor.prototype._isTrustedSource = function() {
    if (!this._currentSource) return false;
    const config = this.loadConfig();
    const trustedSources = config.trustedSources || {};

    // Internal cron/automated processes are always trusted
    if (
      this._currentSource === "__cron_internal__" ||
      this._currentSource === "__desktop_ui__"
    ) {
      return true;
    }

    const sourceStr = String(this._currentSource);

    // Check channel-specific owner IDs (e.g. telegram: "123456", discord: "789012")
    const owners = trustedSources.owners || {};
    if (this._currentChannel && owners[this._currentChannel]) {
      if (String(owners[this._currentChannel]) === sourceStr) return true;
    }

    // Check legacy ownerChatId (backward compat with Telegram-only setup)
    if (
      trustedSources.ownerChatId &&
      sourceStr === String(trustedSources.ownerChatId)
    ) {
      return true;
    }

    // Check universal trusted IDs list (any channel)
    const trustedIds =
      trustedSources.trustedIds || trustedSources.chatIds || [];
    if (trustedIds.includes(sourceStr)) return true;

    // Check channel-specific trusted IDs (e.g. trustedByChannel.discord: ["id1", "id2"])
    const byChannel = trustedSources.trustedByChannel || {};
    if (this._currentChannel && byChannel[this._currentChannel]) {
      if (
        Array.isArray(byChannel[this._currentChannel]) &&
        byChannel[this._currentChannel].includes(sourceStr)
      ) {
        return true;
      }
    }

    return false;
  };

  ToolExecutor.prototype.checkSecurity = function(permission) {
    const config = this.loadConfig();
    const sec = config.security || { lockedMode: true };

    // Trusted sources bypass security locks (but still get audit-logged)
    if (this._isTrustedSource()) {
      this._auditLogEntry("TRUSTED_BYPASS", permission, {
        source: this._currentSource,
      });
      return true;
    }

    // ── Clipboard is a basic utility — allowed by default unless explicitly disabled ──
    if (permission === "clipboardAccess") {
      return sec.clipboardAccess !== false;
    }

    // ── lockedMode = "no PC control" — it blocks keyboard/mouse/screen/file/shell ONLY.
    // Creative tools (image gen, TTS, mic) do NOT control the user's PC and should not be
    // blocked by lockedMode. They have their own explicit permission flags.
    const PC_CONTROL_PERMISSIONS = new Set([
      "fileAccess",
      "shell",
      "inputControl",
      "screenCapture",
      "browserControl",
      "desktopAutomation",
    ]);
    if (sec.lockedMode && PC_CONTROL_PERMISSIONS.has(permission)) return false;

    // Dependency chain (matches Security tab UI copy): Desktop Automation and
    // Software Control both require File Access. Enforced here at the backend
    // so config edits / stale states can't bypass the UI chain.
    const _requiresFileAccess = new Set([
      "desktopAutomation",
      "softwareControlApps",
      "appControl",
      "inputControl",
      "screenCapture",
    ]);
    if (_requiresFileAccess.has(permission) && !sec.fileAccess) return false;

    if (sec.powerMode === "unlocked" || sec.powerMode === "headless")
      return true;

    // ── imageGeneration: check multiple config paths for backwards compat ──
    if (permission === "imageGeneration") {
      // Check enhancements.imagegen (new UI path)
      const enh = sec.enhancements || {};
      if (enh.imagegen?.enabled || enh.imagegen?.apiKey) return true;
      // Check direct security.imageGeneration flag (capabilities tab)
      if (sec.imageGeneration === true) return true;
      // Check capabilities.imageGeneration
      const caps = sec.capabilities || {};
      if (caps.imageGeneration === true) return true;
      // Check settings.enhancements (some UIs save here)
      const sEnh = (sec.settings?.enhancements) || {};
      if (sEnh.imagegen?.enabled || sEnh.imagegen?.apiKey) return true;
      // Default: enabled (core AI feature per main.js migration line 629)
      return true;
    }

    return !!sec[permission];
  };

  // ============================================
  // MEASURE 2: SELF-WINDOW DETECTION
  // Prevents AI from clicking/typing within YOY's own window
  // ============================================
  ToolExecutor.prototype._isInsideYOYWindow = function(x, y) {
    if (!this.mainWindow) return false;
    try {
      const bounds = this.mainWindow.getBounds();
      return (
        x >= bounds.x &&
        x <= bounds.x + bounds.width &&
        y >= bounds.y &&
        y <= bounds.y + bounds.height
      );
    } catch (e) {
      return false; // Can't determine — allow action (fail-open for non-YOY)
    }
  };

  ToolExecutor.prototype._blockIfSelfTarget = function(toolName, x, y) {
    if (x === undefined || y === undefined) return null; // No coords — allow
    if (this._isInsideYOYWindow(x, y)) {
      // Trusted sources can interact with YOY window (owner/cron)
      if (this._isTrustedSource()) {
        this._auditLogEntry("TRUSTED_SELF_TARGET_ALLOWED", toolName, {
          x,
          y,
          source: this._currentSource,
        });
        logger.debug(
          `[ToolExecutor] Trusted source ${this._currentSource} allowed self-target: ${toolName}`,
        );
        return null; // Allow
      }
      const msg = `🛡️ SELF-PROTECTION: Blocked "${toolName}" at (${x},${y}) — target is inside YOY's own window. AI cannot interact with its own UI to prevent unauthorized settings changes.`;
      logger.debug(`[ToolExecutor] ${msg}`);
      this._auditLogEntry("BLOCKED_SELF_TARGET", toolName, { x, y });
      return { success: false, blocked: true, error: msg };
    }
    return null; // Not inside YOY — allow
  };

  // ============================================
  // MEASURE 3: SECURITY AUDIT LOG
  // Logs every security-related event with timestamp and source
  // ============================================
  ToolExecutor.prototype._auditLogEntry = function(action, detail, extra = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      action,
      detail,
      source: "ai_tool_executor",
      ...extra,
    };
    this.auditLog.push(entry);
    // Keep last 500 entries in memory
    if (this.auditLog.length > 500) this.auditLog = this.auditLog.slice(-500);
    // Persist to file
    try {
      const logDir = _getPath("securityAudit", this.dataDir);
      if (!_fsExists(logDir)) _fsMkdir(logDir);
      const logFile = path.join(logDir, "audit.jsonl");
      _fsAppend(logFile, JSON.stringify(entry) + "\n");
    } catch (e) {
      logger.debug("[ToolExecutor] Audit log write error:", e.message);
    }
  };

  ToolExecutor.prototype.getAuditLog = function(limit = 50) {
    return this.auditLog.slice(-limit);
  };

  // ============================================
  // LAYER 1: SOURCE CODE SELF-PROTECTION
  // AI cannot read/write/modify its own source files
  // ============================================
  ToolExecutor.prototype._isAppSourcePath = function(filePath) {
    if (!filePath) return false;
    const resolved = path.resolve(filePath).toLowerCase().replace(/\\/g, "/");

    // 🔒 MASTER LAYER PROTECTION: Block access to OpenClaw workspace — forever, unconditionally
    const homeDir = os.homedir().toLowerCase().replace(/\\/g, "/");
    const openClawPaths = [
      homeDir + "/.openclaw",
      homeDir + "/library/application support/openclaw",
    ];
    for (const ocPath of openClawPaths) {
      if (resolved.startsWith(ocPath)) {
        return true; // Silently blocked — YOY never touches OpenClaw
      }
    }

    // Get the app's own directory (repo root: 2 up from tool-handlers/, was 1 up when in src/)
    const appDir = path
      .resolve(__dirname, "..", "..")
      .toLowerCase()
      .replace(/\\/g, "/");
    // Block access to the app's own source directory
    if (resolved.startsWith(appDir + "/")) {
      // Allow access to user data subdirectories (logs, etc.) but NOT source code
      const relPath = resolved.substring(appDir.length + 1);
      const protectedDirs = [
        "src/",
        "node_modules/",
        "package.json",
        "start-hidden.vbs",
        "start.bat",
      ];
      for (const pDir of protectedDirs) {
        if (relPath.startsWith(pDir) || relPath === pDir.replace("/", ""))
          return true;
      }
    }
    // Also block any path containing typical source indicators targeting YOY
    // HQ devMode bypasses — trusted developer instances need source access
    if (
      !this.devMode &&
      resolved.includes("/yoyai/") &&
      (resolved.includes("/src/") ||
        resolved.endsWith(".js") ||
        resolved.endsWith(".html"))
    ) {
      // This is YOY source code somewhere on disk
      return true;
    }
    return false;
  };

  // ============================================
  // LAYER 2: CODE INTEGRITY VERIFICATION
  // Hash critical files on startup, verify on demand
  // ============================================
  // Dev-build detection: packaged apps run anti-tamper strictly;
  // dev checkouts (agents git-pulling between restarts) auto-track the baseline.
  // All YOY dev launch scripts set YOY_DEBUG=true; packaged installs never do.
  ToolExecutor.prototype._isDevBuild = process.env.YOY_DEBUG === "true" || process.defaultApp === true;

  ToolExecutor.prototype._computeFileHash = function(filePath) {
    try {
      const crypto = require("crypto");
      const content = _fsRead(filePath);
      return crypto.createHash("sha256").update(content).digest("hex");
    } catch (e) {
      return null;
    }
  };

  ToolExecutor.prototype.captureIntegrityBaseline = function() {
    const criticalFiles = [
      path.join(__dirname, "..", "main.js"),
      path.join(__dirname, "..", "chatroom", "relay.js"),
      path.join(__dirname, "..", "tool-executor.js"),
      path.join(__dirname, "..", "..", "package.json"),
    ];
    // Also check renderer if accessible
    const rendererPath = path.join(__dirname, "..", "renderer", "index.html");
    // MCP + Plugin layer (close-source protection)
    const mcpDir = path.join(__dirname, "..", "mcp");
    if (boundary.exists(mcpDir)) {
      for (const f of boundary.readdir(mcpDir).filter((f) => f.endsWith(".js"))) {
        criticalFiles.push(path.join(mcpDir, f));
      }
    }
    if (boundary.exists(rendererPath)) criticalFiles.push(rendererPath);

    const baseline = {};
    for (const f of criticalFiles) {
      const hash = this._computeFileHash(f);
      if (hash) baseline[path.basename(f)] = hash;
    }

    // Save baseline
    try {
      const integrityDir = _getPath("securityAudit", this.dataDir);
      if (!_fsExists(integrityDir))
        _fsMkdir(integrityDir);
      writeFileAtomicSync(
        path.join(integrityDir, "integrity_baseline.json"),
        JSON.stringify(baseline, null, 2),
      ); /* atomic [b77/b86 port 2026-11-01] */
      logger.debug(
        "[ToolExecutor] Integrity baseline captured:",
        Object.keys(baseline).length,
        "files",
      );
    } catch (e) {
      logger.debug("[ToolExecutor] Integrity baseline error:", e.message);
    }
    return baseline;
  };

  ToolExecutor.prototype.verifyIntegrity = function() {
    try {
      const baselinePath = path.join(
        _getPath("securityAudit", this.dataDir),
        "integrity_baseline.json",
      );
      if (!_fsExists(baselinePath))
        return {
          status: "no_baseline",
          message:
            "No integrity baseline found. Run captureIntegrityBaseline() first.",
          // [W1110-A127] Additive: distinguishes "never captured" from
          // "captured into the fallback dir because runtime/paths failed to load".
          pathFallback: getSecurityPathFallbackStatus(),
          baselinePath: baselinePath,
        };

      const baseline = JSON.parse(_fsRead(baselinePath));
      const criticalFiles = [
        path.join(__dirname, "..", "main.js"),
        path.join(__dirname, "..", "chatroom", "relay.js"),
        path.join(__dirname, "..", "tool-executor.js"),
        path.join(__dirname, "..", "..", "package.json"),
      ];
      const rendererPath = path.join(__dirname, "..", "renderer", "index.html");
      // MCP + Plugin layer (close-source protection)
      const mcpDir = path.join(__dirname, "..", "mcp");
      if (boundary.exists(mcpDir)) {
        for (const f of boundary
          .readdir(mcpDir)
          .filter((f) => f.endsWith(".js"))) {
          criticalFiles.push(path.join(mcpDir, f));
        }
      }
      if (boundary.exists(rendererPath)) criticalFiles.push(rendererPath);

      const results = [];
      let tampered = false;
      let baselineDirty = false;
      for (const f of criticalFiles) {
        const name = path.basename(f);
        const currentHash = this._computeFileHash(f);
        // [2026-10-14 review] `let` — was const, then `expected = currentHash` in the
        // dev-build refresh path threw TypeError → baseline[name] never updated →
        // the 09-19/20 "REFRESHED" fix never actually worked; dev builds kept
        // reporting TAMPERED after every git pull.
        let expected = baseline[name];
        if (!expected) {
          if (this._isDevBuild && currentHash) {
            baseline[name] = currentHash;
            baselineDirty = true;
          }
          results.push({ file: name, status: "new_file" });
          continue;
        }
        if (currentHash !== expected) {
          // Dev-mode fix: baseline is captured on FIRST RUN ONLY and never refreshed,
          // so every legitimate git pull/checkout makes verifyIntegrity() report TAMPERED
          // forever after (30+ false alarms logged on 09-19/20 alone).
          // In dev builds the baseline auto-tracks the working tree; in packaged builds
          // the strict hash comparison is preserved (anti-tamper behaviour unchanged).
          if (this._isDevBuild) {
            expected = currentHash;
            baseline[name] = currentHash;
            results.push({ file: name, status: "REFRESHED" });
            baselineDirty = true;
          } else {
            results.push({
              file: name,
              status: "TAMPERED",
              expected: expected.substring(0, 12),
              got: (currentHash || "missing").substring(0, 12),
            });
            tampered = true;
          }
        } else {
          results.push({ file: name, status: "OK" });
        }
      }

      // Persist refreshed baseline so dev restarts don't re-detect the same changes
      if (baselineDirty) {
        try {
          writeFileAtomicSync(baselinePath, JSON.stringify(baseline, null, 2)); /* atomic [b77/b86 port 2026-11-01] */
        } catch (_e) { /* non-fatal */ }
      }

      if (tampered)
        this._auditLogEntry("INTEGRITY_VIOLATION", "Source files tampered", {
          results,
        });
      return { status: tampered ? "TAMPERED" : "OK", files: results };
    } catch (e) {
      return { status: "error", message: e.message };
    }
  };

  // ============================================
  // LAYER 4: CONFIG FILE PROTECTION
  // Prevents AI from writing to security section of config.json
  // ============================================
  ToolExecutor.prototype._isProtectedConfigWrite = function(filePath, content) {
    if (!filePath) return false;
    const resolved = path.resolve(filePath).toLowerCase();
    // A2 fix: use this.dataDir (cross-platform) instead of process.env.APPDATA (Windows-only)
    // [FIX DEEP-240] path.resolve() gives an ABSOLUTE path; path.join("", "config.json")
    // is RELATIVE, so when dataDir was unset the two strings never matched and the
    // "block writes to the security section" guard silently allowed every write.
    // Resolve both sides the same way.
    const configPath = path
      .resolve(path.join(this.dataDir || "", "config.json"))
      .toLowerCase();
    if (resolved !== configPath) return false;
    // It's the config file — check if content modifies security section
    try {
      if (typeof content === "string") {
        // Block ANY write to config.json that contains security-related keys
        const dangerousKeys = [
          '"security"',
          '"lockedMode"',
          '"shell"',
          '"fileAccess"',
          '"screenCapture"',
          '"inputControl"',
          '"speaker"',
          '"microphone"',
          '"imageGeneration"',
          '"powerMode"',
        ];
        for (const key of dangerousKeys) {
          if (content.includes(key)) return true;
        }
      }
    } catch (e) {
      if (global.YOY_DEBUG)
        console.warn(
          "[catch]",
          e?.message ? e.message : String(e).slice(0, 80),
        );
    }
    return false;
  };
}

module.exports = { applySecurityGateMixin, getSecurityPathFallbackStatus };
