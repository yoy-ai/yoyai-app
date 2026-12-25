// [AME C554] tool-executor.js _executeToolCore PRELUDE BAND — verbatim lift (2026-11-02).
// Pipeline (order frozen by r144 G1): master abort gate (P3-180 per-run signal first) →
// write-alias (P3-28) → tilde expand (P3-9) → source-alias (P3-27) → renderer broadcast →
// desktop access guard → entitlement gate → permission map → dynamic registry → safety
// delay → source/attachment/config self-protection layers → TOOL_EXECUTED audit.
// Contract: return { __pass:true, args } to hand (possibly rewritten) args to
// _executeToolDispatch in the host; any other return IS the final tool result.
// Deps injected as module requires (no closures over host locals).
// [CC-debt 2026-11-18] G1-pinned stages stay inline; the 4 tail gate bands
// (entitlement → permission → safety → self-protection) live in _prelude*
// helpers below — verbatim bodies, null = continue, same pass order.

const logger = require("../runtime/logger");
const { expandTildeArgs, normalizeSourceToolArgs, normalizeFileWriteArgs } = require("../runtime/path-args");
const capabilityProbe = require("../capability-probe");
const { ERROR_SOURCE } = capabilityProbe;

function applyPreludeFamily(ToolExecutor) {
  Object.assign(ToolExecutor.prototype, {
    async _executeToolPrelude(toolName, args) {
      // ── Master Abort Gate ────────────────────────────────────────────────
      // Checks both AbortSignal (Phase 1) and _missionKilled (legacy flag).
      // Attribution + message live in ./runtime/sdk/abort-gate (P3-136: the gate
      // used to blame the user for aborts the runtime performed itself).
      // [P3-180 2026-11-01] Ask the CALLING run first. `_abortSignal` is one slot
      // on a shared executor, so with two runs in flight it names whichever run
      // wrote it last: a healthy run got blocked by another run's abort (mini2 Fay
      // 12:47Z, 5 blocked calls in 17 s) while an aborted run kept stepping because
      // the slot held a healthy signal. The tool binding in run-signal.js puts the
      // call's own `abortSignal` (AI SDK v6 hands one to every execute) in scope;
      // only when nothing is in scope — desktop-agent, autoloop probes, direct
      // executeTool() calls — does the gate fall back to the shared slot.
      const _runSignal = require("../runtime/sdk/run-signal").currentRunSignal();
      // [P3-241 2026-11-22] STALE-SLOT RULE. `_abortSignal` is written once per
      // run start and a finished turn used to leave its (possibly aborted)
      // signal in it forever, so a tool call that runs outside the SDK stream
      // binding — engine._callProvider's own tool loop, post-turn continuations,
      // a directly-called executeTool — was blocked by an abort belonging to a
      // turn that was already over. Measured on :9280 (main 0ea305d90): tokens
      // logged for a finished turn, then 6 s later `list_directory blocked —
      // reason=user_stop` with nobody pressing Stop.
      // A slot whose run has ended has no authority: ignore it (and say so in
      // the log) instead of blocking on it.
      const _slotMeta = this._abortSignalMeta;
      const _slotStale = !_runSignal && !!(_slotMeta && _slotMeta.active === false);
      const _gateSignal = _runSignal || (_slotStale ? null : this._abortSignal);
      if (_slotStale && this._abortSignal && this._abortSignal.aborted) {
        try {
          const _staleReason = require("../runtime/sdk/abort-event").reasonFor(this._abortSignal);
          logger.warn(
            `[ToolExecutor] ABORT GATE: stale shared slot ignored for ${toolName}` +
              ` — reason=${String(_staleReason || "unknown")} signalAgeMs=${Date.now() - (_slotMeta.at || 0)}` +
              ` clearedAt=${_slotMeta.clearedAt || 0} (that run has ended; not blocking this call)`,
          );
        } catch (e) {
          // The stale-slot notice must never block the call it is clearing, but
          // it must not vanish either (a silent catch is the blind spot P3-241
          // closes): one bounded line on stderr when the logger is unusable.
          if (process.env.YOY_DEBUG) {
            console.warn("[P3-241] stale-slot notice failed:", (e && e.message) || e);
          }
        }
      }
      if (_gateSignal?.aborted || this._missionKilled) {
        return require("../runtime/sdk/abort-gate").blockedToolResult(
          require("../runtime/sdk/abort-event").reasonFor(_gateSignal),
          this._missionKilled,
          toolName,
          { signal: _gateSignal, slotMeta: _slotMeta, ownSignal: !!_runSignal },
        );
      }
      // [P3-28] SDK advertises save_file({content,intent,filename,subfolder}) but _writeFile reads
      // `path` — alias first, BEFORE the `~` pass below so an aliased `~/x` still gets expanded.
      {
        const _w = normalizeFileWriteArgs(toolName, args);
        if (_w.error) return { success: false, error: _w.error };
        args = _w.args;
      }
      // P3-9: Node does not expand `~` (path.resolve → cwd + "/~/…"). Expand once
      // here so every downstream tool (edit_file, git_*, run_tests, read/write…) agrees.
      args = expandTildeArgs(args);
      // [P3-27] The source-file trio takes `filePath` while its siblings take `path`; alias it and,
      // when the path is still missing, return an actionable message instead of a raw TypeError.
      {
        const _src = normalizeSourceToolArgs(toolName, args);
        if (_src.error) return { success: false, error: _src.error };
        args = _src.args;
      }
      logger.debug(`[ToolExecutor] Executing: ${toolName}`, args);
      // Broadcast tool-running status to renderer — shows inside typing indicator so
      // user can see EXACTLY what the AI is doing at all times (transparency)
      try {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.webContents.send("tool-running", { tool: toolName });
        }
      } catch (_) {
        /* non-fatal */
      }

      // ── Desktop Access Guard (Privacy Gate — PR #202) ────────────────────────
      // Blocks Tier-1 hardware tools (screenshot, mic, mouse, keyboard) when the AI
      // is acting proactively (no user message triggered this turn).
      // Audit-logs Tier-2 filesystem/shell tools during proactive turns.
      // isProactiveTurn defaults to false — normal user conversations are never affected.
      if (this._accessGuard) {
        const _guardResult = this._accessGuard.checkAccess(toolName, this.isProactiveTurn);
        if (!_guardResult.allowed) {
          console.warn(`[DesktopAccessGuard] BLOCKED: ${toolName} — ${_guardResult.reason}`);
          return { success: false, blocked: true, error: _guardResult.reason };
        }
        if (_guardResult.auditOnly) {
          logger.debug(`[DesktopAccessGuard] AUDIT: ${toolName} — ${_guardResult.reason}`);
        }
      }

      // ── Entitlement Gate → _preludeEntitlementGate (band-out, see helper) ──
      const _ent = await this._preludeEntitlementGate(toolName);
      if (_ent) {
        return _ent;
      }
      // ── Permission gate (core set / permission map / no-perm set) → _preludePermissionGate ──
      const _perm = await this._preludePermissionGate(toolName, args);
      if (_perm) {
        return _perm;
      }
      // ── MEASURE 1.5 desktop safety pause → _preludeSafetyPause ──
      const _safety = await this._preludeSafetyPause(toolName);
      if (_safety) {
        return _safety;
      }
      // ── MEASURE 2 + LAYERS 1-4 self-protection → _preludeSelfProtection ──
      const _self = await this._preludeSelfProtection(toolName, args);
      if (_self) {
        return _self;
      }

      // Audit log successful tool execution
      this._auditLogEntry("TOOL_EXECUTED", toolName, {
        args: JSON.stringify(args).substring(0, 200),
      });

      return { __pass: true, args };
    },

    // [CC-debt band-out 2026-11-18] entitlement gate band — lifted verbatim from
    // _executeToolPrelude (queue row 162: sonarjs CC 68 -> sub-30). Returns
    // null to continue the pipeline; any other return IS the final result.
    async _preludeEntitlementGate(toolName) {
      // ── Entitlement Gate (Free/Pro Deep Task quota — Launch Bible v2.0 §4) ───
      // Free tier: unlimited chat/read/create, 5 billable "Deep Tasks" per day
      // after the 14-day full-access window. Default mode is OBSERVE (log only,
      // never block) until billing goes live; set YOY_ENTITLEMENTS_MODE=enforce.
      // Fails open: any error here must never break the user's task.
      if (toolName && this.entitlementsEnabled !== false) {
        try {
          const gate = this._getEntitlementGate();
          if (gate) {
            const decision = gate.checkTool(toolName, { taskKey: this._currentTaskKey || undefined });
            // 14-day login wall (Boss 2026-12-06): the clock starts on the first
            // Deep Task, never on app-open. This only RECORDS that YOY acted —
            // the ask itself lives in login-wall.js and can never block a task.
            if (decision.allow === true && decision.deep === true) {
              try {
                require("../account/login-wall.js").getSharedLoginWall().noteDeepTask();
              } catch (e) {
                logger.debug(`[LoginWall] clock tick failed (task unaffected): ${e.message}`);
              }
            }
            if (decision.allow === false) {
              const notice = decision.notice || {};
              logger.info(`[EntitlementGate] BLOCKED ${toolName} — ${decision.reason}`);
              return {
                success: false,
                blocked: true,
                entitlement: true,
                deepTaskBlocked: true,
                error: notice.message || "今日免費任務額度用完。",
                notice,
                // The agent MUST relay `notice.message` — never answer with silence.
                mustRespond: true,
              };
            }
            if (decision.metered) {
              try {
                if (this.mainWindow && !this.mainWindow.isDestroyed?.()) {
                  this.mainWindow.webContents.send("entitlement-meter", gate.getMeter());
                }
              } catch (e) {
                logger.debug(`[EntitlementGate] meter push failed: ${e.message}`);
              }
            }
          }
        } catch (e) {
          logger.warn(`[EntitlementGate] check skipped (non-fatal): ${e.message}`);
        }
      }
      return null;
    },

    // [CC-debt band-out 2026-11-18] permission gate band — lifted verbatim from
    // _executeToolPrelude (queue row 162: sonarjs CC 68 -> sub-30). Returns
    // null to continue the pipeline; any other return IS the final result.
    async _preludePermissionGate(toolName, args) {
      // Core agent tools that are always available (no security risk — read-only / no PC access)
      const coreTools = new Set([
        "web_search",
        "get_weather",
        "get_news",
        "web_fetch",
        "manage_schedule",
        "situation_record", // 2026-12-22 usr write-back — always safe (local ledger write)
        "request_secure_login", // 2026-12-23 secure input card — local form, no PC access
        "request_secure_code", // 2026-12-24 OTP / 2FA code card — same local form
        "request_secure_details", // 2026-12-24 secure details card — same local form
        // v1.6.4: Video/Music self-gate via API key check
        "generate_video",
        "edit_video",
        "generate_music",
        "transcribe_audio",
        "watch_video",
        "watch_screen",
        "tts",
        // v1.6.7: YOY App Control / Local tools — self-gate via availability check
        // [Wave 3 Cleanup] Removed: run_local_ai, list_local_models
        "create_document",
        "create_chart",
        "create_presentation",
        "create_spreadsheet",
        "create_qrcode",
        "read_qrcode",
        "todo_write",
        "todo_read",
        "create_diagram",
        "edit_image",
        "yoy_health_check",
        "request_user_confirmation", // HITL: always available — AI can pause for explicit approval
        "create_svg",
        // NOTE: Playwright web browser tools are NOT core — gated by browserControl permission
      ]);

      // Check if this is a core tool that's always available
      if (coreTools.has(toolName)) {
        // Skip permission check for core tools - they're always available
      } else {
        const permissionMap = {
          take_screenshot: "screenCapture",
          run_command: "shell",
          shell_exec: "shell", // SDK alias for run_command (cross-platform)
          read_file: "fileAccess",
          write_file: "fileAccess",
          save_file: "fileAccess",
          clipboard_read: "clipboardAccess",
          clipboard_write: "clipboardAccess",
          type_text: "inputControl",
          keyboard_type: "inputControl",
          move_mouse: "inputControl",
          mouse_click: "inputControl",
          mouse_scroll: "inputControl",
          press_key: "inputControl",
          file_dialog: "desktopAutomation",
          find_local_file: "desktopAutomation",
          focus_window: "inputControl",
          get_windows: "inputControl",
          fill_field: "inputControl",
          get_mouse_position: "inputControl",
          mouse_drag: "inputControl",
          // Desktop automation tools — gated by desktopAutomation permission
          perceive: "desktopAutomation",
          a11y_snapshot: "desktopAutomation",
          get_system_overview: "desktopAutomation",
          a11y_find: "desktopAutomation",
          a11y_click: "desktopAutomation",
          desktop_agent: "desktopAutomation",
          // 2026-12-25 [desktop-lane wire] read-only desktop verification (window geometry + pixel diff / OCR)
          desktop_verify: "desktopAutomation",
          // [Wave 5 Cleanup] speak, list_voices, set_volume, get_volume removed — dead tools
          generate_image: "imageGeneration",
          // [Wave 5 Cleanup] set_volume, get_volume removed — dead tools (volume/brightness handled by system tools)
          set_brightness: "screenCapture",
          get_brightness: "screenCapture",
          // v1.6.8: Playwright web browser automation — gated by browserControl
          web_navigate: "browserControl",
          web_screenshot: "browserControl",
          web_get_text: "browserControl",
          web_get_html: "browserControl",
          web_click: "browserControl",
          web_type: "browserControl",
          web_select: "browserControl", // [re-anchor 2026-12-24] dropdown primitive — Your Browser (OS) lane
          web_upload: "browserControl", // [2026-12-24 WEB-UPLOAD] file input attach
          web_drag_drop: "browserControl", // [2026-12-24 WEB-DRAGDROP] trusted drag & drop
          web_search_google: "browserControl",
          web_extract_links: "browserControl",
          web_wait_for: "browserControl",
          web_get_page_representation: "browserControl",
          browser_trusted_input: "browserControl",
          browser_render_control: "browserControl",
          browser_bridge: "browserControl",
          // Browser Agent — same browserControl gate
          web_agent_start: "browserControl",
          web_agent_navigate: "browserControl",
          web_agent_screenshot: "browserControl",
          web_agent_click: "browserControl",
          web_agent_autofill: "browserControl",
          web_agent_type: "browserControl",
          web_agent_confirm: "browserControl",
          web_agent_status: "browserControl",
          web_agent_stop: "browserControl",
          web_agent_check_captcha: "browserControl",
          web_agent_downloads: "browserControl",
          web_agent_extract: "browserControl",
          web_agent_batch: "browserControl",
          web_agent_fill_profile: "browserControl",
          web_agent_checkpoint: "browserControl",
          web_agent_resume: "browserControl",
          web_agent_smart_fill: "browserControl",
          web_agent_select: "browserControl",
          web_agent_scroll: "browserControl",
          web_agent_price_monitor: "browserControl",
          // [Fleet audit 2026-10-24] W4 (2026-10-23) shipped definitions + switch
          // cases + enabled-set entries but MISSED this map: every call fell
          // through to "Unknown tool" (57 failures/14h on Brian+Grace+Hugo).
          // safari/firefox drive the user's REAL browser — same gate as web_*.
          safari_control: "browserControl",
          firefox_control: "browserControl",
          // [Fleet audit 2026-10-24] same omission class, input family:
          // record/replay drive input exactly like a11y_click/perceive.
          a11y_record: "inputControl",
          a11y_replay: "inputControl",
        };

        // Tools that don't require a security permission but are valid (local/creative)
        const noPermRequired = new Set([
          // [P0 FIX 2026-08-11] Advertised to LLM but blocked at dispatch —
          // execTool-routed tools missing from all buckets hit 'Unknown tool' at the fallthrough.
          // These are read-only / local / dev tools — safe to bypass the security gate.
          "open_url",
          "list_directory", // read-only local tool — has switch case, was missing from all routing buckets
          // [P0 FIX 2026-08-31] memory tools were in the always-safe enabled set + had
          // switch cases (1915/1948) but missing from this dispatch bucket → fell through
          // to 'Unknown tool'. Always-safe per getEnabledToolDefinitions design.
          "memory_read",
          "memory_write",
          "recall_context",
          "case_file",
          // [2026-12-05 block_run W8-followup] memory/KB query trio: read-only consults with real executor arms
          // (tool-executor.js) that had no dispatch bucket — the exact "Unknown tool at the fallthrough" class this
          // list exists for. Adding them here is what makes block_run legal AND direct calls work.
          "memory_query",
          "query_knowledge",
          "list_knowledge",
          // [P0 FIX 2026-11-14] switch `case` arms with no dispatch bucket return
          // "Unknown tool" at the fallthrough. Both read-only; record_screen self-gates (sensitive).
          "recall_original",
          "memory_status",
          "record_screen",
          "create_pdf",
          "create_diagram_drawio",
          "search_code",
          "check_syntax",
          "edit_file",
          "run_tests",
          "git_status",
          "git_commit",
          "git_log",
          "git_diff",
          "analyze_project",
          "query_project",
          "module_map",
          "impact_analysis",
          "project_report",
          "review_code",
          "lint_code",
          "analyze_structure",
          // [Wave 3 Cleanup] Removed: run_local_ai, list_local_models, local_ai
          // devMode / developerMode coding tools — switch handler enforces mode check internally
          "read_file_chunk",
          "write_source_file",
          "patch_source_file",
          "build_and_deploy",
          // AI Email & Calendar Assistant tools — gated internally by approval-gateway
          "email_read",
          "email_summary",
          "email_search",
          "email_classify",
          "email_extract_actions",
          "email_contact_insights",
          "email_draft_reply",
          "email_draft_new",
          "email_refine_draft",
          "email_submit_draft",
          "email_approve_draft",
          "email_reject_draft",
          "email_get_queued",
          "email_get_draft",
          "calendar_today",
          "calendar_upcoming",
          "calendar_meeting_prep",
          "calendar_find_free_slots",
          "calendar_check_conflicts",
          "calendar_create_event",
          // [Tools Fix 2026-09-15] 6 more tools had definitions + switch cases but
          // were missing from ALL routing buckets → fell through to 'Unknown tool'.
          "file_save_smart",
          "file_find_smart",
          "duplicate_to_desktop",
          "create_3d_model",
          "edit_media",
          "research_topic",
          // [Fleet audit 2026-10-24] same W4 omission, read-only side:
          // arbitrate reads tab state, identity reads login memory — the
          // enabled-set comments already call them "safe even locked".
          // read_attachment resolves YOY-managed attachments (guardrail at L1540
          // explicitly directs models here as the SAFE path) — it must dispatch.
          "browser_tab_arbitrate",
          "browser_identity",
          // [GraceRoy 2026-12-13] browser_site_consent records the user's own
          // per-site decision (always/once/deny) — a governance recorder, same
          // read-only-safe class as arbitrate/identity. Without this entry the
          // tool has a switch case but no gate route (fleet-tool-gate W4 class).
          "browser_site_consent",
          "read_attachment",
          // [Fleet audit 2026-10-24] planner/meta + document tools with switch
          // cases and SDK wiring (tools.js) but no gate entry — same class.
          // Planner family is "always available" per the enabled-core list;
          // failure-memory + recipes documented always-available in tools.js;
          // spreadsheet read/update are YOY-managed document ops (create_* are core).
          "plan_project",
          "challenge_decision",
          "track_progress",
          "get_active_plan",
          "list_action_recipes",
          "search_failures",
          "read_spreadsheet",
          "update_spreadsheet",
        ]);
        const requiredPermission = permissionMap[toolName];
        if (!requiredPermission) {
          // ── Skip permission gate for local/creative tools ────────────
          if (noPermRequired.has(toolName)) {
            // Fall through to switch below — no security check needed
          } else if (this._dynamicRegistry?.has(toolName)) {
            // ── AppControl: gated by appControl security flag ──
            if (!this.checkSecurity("appControl")) {
              logger.debug(`[ToolExecutor] BLOCKED: ${toolName} — App Control disabled in YOY app Security settings`);
              return {
                success: false,
                blocked: true,
                error: "🔒 App Control is disabled. Enable it in YOY app Settings → 🔐 Security.",
              };
            }
            logger.debug(`[ToolExecutor] AppControl dispatch (perm-gate): ${toolName}`);
            return await this._dynamicRegistry.execute(toolName, args);
          } else {
            return { success: false, error: `Unknown tool: ${toolName}` };
          }
        } else if (!this.checkSecurity(requiredPermission)) {
          const config = this.loadConfig();
          const sec = config.security || {};
          const reason = sec.lockedMode
            ? "🔒 LOCKED MODE is ON. All PC access is blocked. The user must disable Locked Mode in YOY app Settings → 🔐 Security."
            : `🔒 "${requiredPermission}" permission is disabled. Enable it in YOY app Settings → 🔐 Security (in-app toggle, NOT macOS System Settings).`;
          logger.debug(`[ToolExecutor] BLOCKED: ${toolName} — ${reason}`);
          return {
            success: false,
            blocked: true,
            error: reason,
            errorSource: ERROR_SOURCE.PERMISSION_SECURITY,
            failCode: capabilityProbe.FAIL.PERMISSION_DENIED,
          };
        }
      }
      return null;
    },

    // [CC-debt band-out 2026-11-18] desktop safety pause band — lifted verbatim from
    // _executeToolPrelude (queue row 162: sonarjs CC 68 -> sub-30). Returns
    // null to continue the pipeline; any other return IS the final result.
    async _preludeSafetyPause(toolName) {
      // MEASURE 1.5: Desktop Safety — pause check for input tools
      const desktopInputTools = [
        "mouse_click",
        "move_mouse",
        "mouse_scroll",
        "mouse_drag",
        "keyboard_type",
        "type_text",
        "press_key",
        "fill_field",
        "take_screenshot",
      ];
      if (desktopInputTools.includes(toolName) && this._safetyManager) {
        if (this._safetyManager.isPaused()) {
          const reason = this._safetyManager.getPauseReason() || "Paused by user";
          logger.debug(`[ToolExecutor] ⏸️ BLOCKED BY SAFETY: ${toolName} — ${reason}`);
          return {
            success: false,
            blocked: true,
            error: `⏸️ Automation is paused: ${reason}. Will auto-resume shortly, or press Cmd+Shift+Esc.`,
            errorSource: "safety_pause",
          };
        }
        // Enforce speed limiter
        await this._safetyManager.enforceDelay();
      }
      return null;
    },

    // [CC-debt band-out 2026-11-18] self-protection band — lifted verbatim from
    // _executeToolPrelude (queue row 162: sonarjs CC 68 -> sub-30). Returns
    // null to continue the pipeline; any other return IS the final result.
    async _preludeSelfProtection(toolName, args) {
      // MEASURE 2: Self-window detection — block mouse/keyboard inside YOY's own window
      const selfTargetTools = ["mouse_click", "double_click", "move_mouse", "mouse_drag"];
      if (selfTargetTools.includes(toolName)) {
        const checkX = args.x ?? args.fromX;
        const checkY = args.y ?? args.fromY;
        const blocked = this._blockIfSelfTarget(toolName, checkX, checkY);
        if (blocked) return blocked;
      }
      // Block focus_window if targeting YOY itself
      if (toolName === "focus_window" && args.title) {
        const yoyTitles = ["yoy", "yoyai", "yoy - ai agent"];
        if (yoyTitles.some((t) => args.title.toLowerCase().includes(t))) {
          const msg = "🛡️ SELF-PROTECTION: Cannot focus YOY's own window via tools. AI cannot interact with its own UI.";
          this._auditLogEntry("BLOCKED_SELF_FOCUS", toolName, {
            title: args.title,
          });
          return { success: false, blocked: true, error: msg };
        }
      }

      // LAYER 1: Source code self-protection — block read/write to app's own source
      // HQ devMode bypasses — trusted developer instances need full source access
      if (
        (toolName === "write_file" || toolName === "save_file" || toolName === "read_file") &&
        this._isAppSourcePath(args.path) &&
        !this.devMode
      ) {
        const msg = `🛡️ SOURCE PROTECTION: Cannot ${toolName === "write_file" || toolName === "save_file" ? "modify" : "read"} YOY's own source code via tools. Source files are read-only and protected from AI modification.`;
        this._auditLogEntry("BLOCKED_SOURCE_ACCESS", toolName, {
          path: args.path,
        });
        return { success: false, blocked: true, error: msg };
      }

      if (toolName === "read_file" && this._looksLikeBareAttachedFilename(args.path)) {
        const msg =
          "🛡️ ATTACHMENT GUARDRAIL: Bare attachment filenames must not be read via local file tools. Use read_attachment(id or filename) instead — it resolves YOY-managed attachments safely.";
        this._auditLogEntry("BLOCKED_BARE_ATTACHMENT_FILENAME", toolName, {
          path: args.path,
        });
        return { success: false, blocked: true, error: msg };
      }

      // LAYER 4: Config file protection — block write_file to security config
      // HQ devMode bypasses — trusted developer instances can modify their own config
      if (
        (toolName === "write_file" || toolName === "save_file") &&
        this._isProtectedConfigWrite(args.path, args.content) &&
        !this.devMode
      ) {
        const msg =
          "🛡️ CONFIG PROTECTION: Cannot write security settings to config.json via tools. Security changes must be made by the user through the Settings UI.";
        this._auditLogEntry("BLOCKED_CONFIG_WRITE", toolName, {
          path: args.path,
        });
        return { success: false, blocked: true, error: msg };
      }
      return null;
    },
  });
}

module.exports = { applyPreludeFamily };
