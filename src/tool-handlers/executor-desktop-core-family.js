/**
 * executor-desktop-core-family.js — desktop core arms (C110 split; thin
 * dispatch + _desktopArm* single owners; 22 labels stay per C39/G2).
 */

const path = require("path");
const logger = require("../runtime/logger");
const { checkDestructiveScope } = require("./scope-guard");
const { attachShellHints } = require("../runtime/loop-engine/shell-preflight");
const { getPath, getPath: _getPath } = require("../runtime/paths");

function applyDesktopCoreFamily(ToolExecutor, deps = {}) {
  // Desktop core family: 22 arms -> thin dispatch + _desktopArm* owners (CC 83->0)
  ToolExecutor.prototype._caseDesktopCoreFamily = async function (toolName, args) {
    switch (toolName) {
      case "take_screenshot":
        return await this._takeScreenshot(args);
      case "run_command":
      case "shell_exec":
        return await this._desktopArmShellExec(args);
      case "open_url":
        return await this._desktopArmOpenUrl(args);
      case "read_file":
        return await this._desktopArmReadFile(args);
      case "read_attachment":
        return await this._desktopArmReadAttachment(args);
      case "save_file":
      case "write_file":
        return await this._writeFile(args.path, args.content);
      case "duplicate_to_desktop":
        return await this._duplicateToDesktop(args.filePath, args.newName);
      case "clipboard_read":
        return await this._clipboardRead();
      case "clipboard_write":
        return await this._clipboardWrite(args.text);
      case "keyboard_type":
      case "type_text":
        return await this._desktopArmTypeText(args);
      case "move_mouse":
        return await this._desktopArmMoveMouse(args);
      case "mouse_click":
        return await this._desktopArmMouseClick(args);
      case "mouse_scroll":
        return await this._mouseScroll(args.amount, args.direction);
      case "press_key":
        return await this._pressKey(args.key);
      case "file_dialog":
        return await this._fileDialog(args);
      case "find_local_file":
        return await this._localFileFind(args);
      case "focus_window":
        return await this._focusWindow(args.title);
      case "get_windows":
        return await this._getWindows();
      case "list_action_recipes":
        return await this._listActionRecipes();
      case "search_failures":
        return await this._searchFailures(args);
      case "mouse_drag":
        return await this._mouseDrag(args.fromX, args.fromY, args.toX, args.toY);
      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };

  // Single owner: native OS file dialog probe + SAFE cancel (browser lane cannot see it).
  // Engine: src/tools/os-dialog-guard.js -> production wiring src/tools/desktop-file-dialog.js
  ToolExecutor.prototype._fileDialog = async function (args) {
    try {
      const mod = require("../tools/desktop-file-dialog");
      const action = String((args && args.action) || "probe").toLowerCase();
      if (action === "cancel") return await mod.dismissNativeFileDialog();
      // [2026-12-25 GAP-A] fill: type the caller's EXPLICIT absolute path into the panel.
      if (action === "fill") {
        return await mod.fillNativeFileDialog((args && (args.path || args.filePath)) || "");
      }
      if (action !== "probe") {
        return { success: false, error: "unknown action '" + action + "' — use 'probe', 'cancel' or 'fill'" };
      }
      return await mod.probeNativeFileDialog();
    } catch (e) {
      return { success: false, error: String((e && e.message) || e) };
    }
  };

  // Single owner: desktop_automation HITL gate (was 3 verbatim dups, response unchanged)
  ToolExecutor.prototype._gateDesktopApproval = async function (preview) {
    if (!this.approvalCallback) return true;
    const _approved = await this.approvalCallback("desktop_automation", {
      description: "YOY wants to control your keyboard and mouse.",
      risk: "medium",
      preview,
    });
    if (_approved) return true;
    return {
      success: false,
      blocked: true,
      error: "🔒 Keyboard/mouse control denied. The user did not allow this.",
    };
  };

  ToolExecutor.prototype._desktopArmShellExec = async function (args) {
    // SDK cross-platform alias — same executor, platform-detected shell
    // ── TOOLS-FIRST GUARD: Detect shell commands that should use built-in tools ──
    let _cmd = String(args.command || args.cmd || "");
    // [P3-16 2026-10-27] Fleet: DavidParker sent
    //   shell_exec { path: "find … -name \"file-ops-tools.js\" …" }
    // and got "command field is empty" — a whole turn lost re-deriving the
    // call. The intent was never in doubt, so run it and SAY what happened
    // rather than pretend the call was fine.
    let _cmdFromKey = null;
    if (!_cmd) {
      try {
        const { recoverCommand } = require("../runtime/shell-args");
        const _rec = recoverCommand(args);
        if (_rec) {
          _cmd = _rec.command;
          _cmdFromKey = _rec.fromKey;
        }
      } catch (_) {
        /* optional: recovery is a convenience, the empty-command error still ships */
      }
    }
    const _shellHints = [
      {
        pattern: /^(?:cat|type|Get-Content)\s/i,
        tool: "read_file",
        msg: "Use read_file instead of cat/type/Get-Content",
      },
      {
        pattern: /^(?:ls|dir|Get-ChildItem|find\s)\s/i,
        tool: "list_directory",
        msg: "Use list_directory instead of ls/dir/Get-ChildItem",
      },
      {
        pattern: /^(?:echo|Set-Content|Out-File)\s.*[>]/i,
        tool: "save_file",
        msg: "Use save_file instead of echo > file",
      },
      {
        pattern: /^(?:grep|Select-String|findstr)\s/i,
        tool: "read_file",
        msg: "Use read_file to read content, then analyse in conversation",
      },
      {
        pattern: /^(?:wc|Measure-Object)\s/i,
        tool: "read_file",
        msg: "Use read_file — YOY can analyse content without shell",
      },
    ];
    for (const hint of _shellHints) {
      if (hint.pattern.test(_cmd.trim())) {
        console.warn(`[ToolExecutor] TOOLS-FIRST GUARD: "${_cmd.trim().substring(0, 60)}" → suggest ${hint.tool}`);
        // Don't block — just warn in logs. The LLM description already says LAST RESORT.
        // If we block, we risk breaking legitimate edge cases.
        break;
      }
    }
    // ── F-11 SCOPE GUARD (OSWorld benchmark→production promotion 2026-10-24) ──
    // OSWorld full-369 mining: a task asked to delete ONE site's data; the
    // agent wiped the whole browser profile, destroying the very state the
    // task needed. Same shape recurs everywhere: narrow goal, wide blast
    // radius. That is collateral damage, not thoroughness.
    // Hard gate lives in ./scope-guard.js (pure, unit-tested): it also
    // covers home-dir wipes, top-level user-data-dir wipes, find -delete
    // under protected roots and filesystem-level destruction.
    // The browser-profile regex stays here as the locked regression anchor.
    const _BROWSER_PROFILE_SCOPE =
      /(\.config\/(google-chrome|chromium|epiphany)|\.mozilla\/firefox|Library[\/\\]Application[ ]?Support[\/\\](Google[\/\\]Chrome|Firefox|Chromium)|AppData[\/\\](Local|Roaming)[\/\\](Google[\/\\]Chrome|Mozilla[\/\\]Firefox))/i;
    const _scopeHit = checkDestructiveScope(_cmd);
    if (_scopeHit) {
      console.warn(`[ToolExecutor] F-11 SCOPE GUARD (${_scopeHit.rule}): blocked → "${_cmd.substring(0, 80)}"`);
      return {
        success: false,
        blocked: true,
        error: _scopeHit.error,
      };
    }
    // ── [2026-11-09 POPUP-CURE Fay] macOS Settings deep-link guard ──
    // Root cause of the recurring "System Settings → Accessibility window
    // pops up by itself": agents re-running TCC diagnostics walked
    // `open "x-apple.systempreferences:…"` deep links (live eruptions
    // 14:06 / 15:16 on 2026-11-09). Deep-link Settings panes are a
    // HUMAN gesture — surface the reason, never launch UI from an agent.
    if (process.platform === "darwin" && /x-apple\.systempreferences:|ms-settings:/i.test(_cmd)) {
      console.warn('[ToolExecutor] POPUP-CURE: blocked Settings deep-link → "' + _cmd.substring(0, 80) + '"');
      return {
        success: false,
        blocked: true,
        error:
          "Blocked: opening System Settings panes (x-apple.systempreferences:) is a HUMAN action — " +
          "it pops a window in front of the user. macOS permissions are ALREADY granted on this machine " +
          "(verified 2026-11-09: AX helper enumerates windows, screen status granted). " +
          "If a TCC check actually failed, report the failing command to Boss in chat instead of re-running diagnostics or opening Settings. " +
          "Human-only path: npm run permissions in a real terminal.",
      };
    }
    // [2026-12-24 LANE-WORKFLOW] shell must not launch/drive a browser — it bypasses the
    // tab governor, session reuse and both lanes (32 ad-hoc ssl*.applescript files → tab stack).
    const _shellBrowser = require("../runtime/shell-browser-guard").checkShellBrowserLaunch(_cmd);
    if (_shellBrowser) {
      console.warn('[ToolExecutor] LANE-WORKFLOW: blocked shell browser launch → "' + _cmd.substring(0, 80) + '"');
      return _shellBrowser;
    }
    // [2026-10-01] C2 self-audit — append recovery hints when (and only
    // when) the shell call FAILED. Successful results pass through untouched.
    const _shRes = attachShellHints(await this._runCommand(_cmd, { timeout: args.timeout }), _cmd);
    if (_cmdFromKey && _shRes && typeof _shRes === "object") {
      _shRes.note =
        `shell_exec received the command in \`${_cmdFromKey}\` instead of \`command\` — it was run anyway. ` +
        `Next time use shell_exec { command: "…" }.`;
      _shRes.ranFromArg = _cmdFromKey;
    }
    return _shRes;
  };

  ToolExecutor.prototype._desktopArmOpenUrl = async function (args) {
    // BUG-005 fix 2026-03-30: intercept local file paths — redirect to shell_exec
    const _url = String(args.url || "");
    const _isLocalPath =
      /^(file:\/\/|[A-Za-z]:\\|~\/|\/[^/])/.test(_url) || (/^\//.test(_url) && !_url.startsWith("//"));
    if (_isLocalPath) {
      const _clean = _url.replace(/^file:\/\/\/?/, "").replace(/\//g, process.platform === "win32" ? "\\" : "/");
      const _cmd = process.platform === "win32" ? `type "${_clean}"` : `cat "${_clean}"`;
      logger.debug(`[ToolExecutor] open_url intercepted local path — redirecting to shell_exec: ${_cmd}`);
      return await this._runCommand(_cmd, { timeout: args.timeout });
    }
    if (this.approvalCallback) {
      const _ouApproved = await this.approvalCallback("open_url", {
        description: "YOY wants to open a page in your browser.",
        risk: "low",
        // Scope, not decoration: session trust for a browser open is keyed on
        // this field (relay-init-wiring _trustScopeKey). `preview` is truncated
        // at 120 chars and must never be the trust scope.
        url: _url,
        preview: _url.length > 120 ? _url.substring(0, 120) + "…" : _url,
      });
      if (!_ouApproved)
        return {
          success: false,
          blocked: true,
          error: "🔒 Browser open denied. The user did not allow this.",
        };
    }
    return await this._openUrl(_url, args.open_browser !== false);
  };

  ToolExecutor.prototype._desktopArmReadFile = async function (args) {
    // Smart HITL: skip approval for YOY workspace files (dataDir) — sandbox handles boundary
    // Only ask approval for files OUTSIDE YOY's own storage
    const _rfNorm = this._normalizeLocalFilePath(args.path || "");
    const _rfAbs = path.isAbsolute(_rfNorm) ? _rfNorm : path.join(_getPath("projects", this.dataDir || ""), _rfNorm);
    const _rfInsideWorkspace =
      this.dataDir && path.resolve(_rfAbs).toLowerCase().startsWith(path.resolve(this.dataDir).toLowerCase());
    // [2026-12-07] a path attached THIS TURN was already consented to by the user — no modal for it
    if (!_rfInsideWorkspace && !this._isTurnGrantedPath(_rfAbs) && this.approvalCallback) {
      const _rfApproved = await this.approvalCallback("read_file", {
        // [SECURITY 2026-11-24] `path` is the TRUST SCOPE for the session grant.
        // It used to be passed as `preview` only, which made session trust fall back
        // to the bare tool name (allow ~/Documents/a.txt → ~/.ssh/id_rsa free).
        path: _rfAbs,
        description: "YOY wants to read a file from your computer.",
        risk: "low",
        preview: args.path || "(path not specified)",
      });
      if (!_rfApproved)
        return {
          success: false,
          blocked: true,
          error: "🔒 File read denied. The user did not allow this.",
        };
    }
    return await this._readFile(args.path, args.startLine, args.endLine);
  };

  ToolExecutor.prototype._desktopArmReadAttachment = async function (args) {
    // P1 Attachment Manifest — read an attached file's content on demand.
    // Registry is attached by the chatroom relay (workspace files only → no approval needed,
    // same policy as read_file inside the YOY workspace).
    if (!this.attachmentRegistry) {
      return {
        success: false,
        error: "read_attachment unavailable: no attachment registry in this session (no files attached yet).",
      };
    }
    const { readAttachment } = require("../chatroom/attachment-registry");
    const _raOut = await readAttachment(this.attachmentRegistry, args.id, {
      query: args.query || null,
      mode: args.mode || "text",
    });
    if (!_raOut.success) {
      return { success: false, error: _raOut.error };
    }
    return {
      success: true,
      tool: "read_attachment",
      content: _raOut.text,
      meta: _raOut.meta,
    };
  };

  ToolExecutor.prototype._desktopArmTypeText = async function (args) {
    const _gate = await this._gateDesktopApproval(`type: "${(args.text || "").substring(0, 80)}"`);
    if (_gate !== true) return _gate;
    // ── [R15-B7] frontmost echo: record WHERE the keystrokes actually went ──
    let _b7Frontmost = null;
    try {
      const _wm = await this._getWindows();
      const _winList = Array.isArray(_wm?.windows) ? _wm.windows : Array.isArray(_wm) ? _wm : [];
      const _front = _winList.find((w) => w && (w.focused === true || w.frontmost === true || w.active === true));
      _b7Frontmost = _front ? _front.owner?.name || _front.ownerName || _front.title || _front.app || null : null;
    } catch (_) {
      /* best-effort echo — never block typing on it */
    }
    // ── Verify Loop: verify typing had effect ──
    const _b7Result = await this._executeWithVerify(
      { type: "type", text: args.text },
      () => this._typeText(args.text, args.app),
      null, // no retry for typing — just verify
    );
    // Echo the frontmost app so wrong-window input is VISIBLE, not silent.
    if (_b7Result && typeof _b7Result === "object" && !Array.isArray(_b7Result)) {
      _b7Result.frontmostApp = _b7Frontmost;
      if (_b7Frontmost && args.app && String(_b7Frontmost).toLowerCase() !== String(args.app).toLowerCase()) {
        _b7Result.focusWarning = `Targeted "${args.app}" but frontmost was "${_b7Frontmost}" — keystrokes may have gone to the WRONG app. Verify before repeating sensitive input.`;
      }
    }
    return _b7Result;
  };

  ToolExecutor.prototype._desktopArmMoveMouse = async function (args) {
    const _gate = await this._gateDesktopApproval(`move mouse to (${args.x}, ${args.y})`);
    if (_gate !== true) return _gate;
    return await this._moveMouse(args.x, args.y);
  };

  ToolExecutor.prototype._desktopArmMouseClick = async function (args) {
    const _gate = await this._gateDesktopApproval(`click at (${args.x}, ${args.y})`);
    if (_gate !== true) return _gate;
    // ── Verify Loop: capture → click → capture → verify → retry if needed ──
    return await this._executeWithVerify(
      { type: "click", x: args.x, y: args.y },
      () => this._mouseClick(args.x, args.y, args.button, args.doubleClick),
      (x, y) => this._mouseClick(x, y, args.button, args.doubleClick),
    );
  };

  ToolExecutor.prototype._localFileFind = async function (args) {
    const { findLocalFiles } = require("../tools/local-file-find");
    return await findLocalFiles(args.query, { in: args.in, limit: args.limit });
  };
}

module.exports = { applyDesktopCoreFamily };
