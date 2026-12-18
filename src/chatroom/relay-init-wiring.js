/**
 * relay-init-wiring.js
 * [AME C485] init() boot-stages band extracted from relay.js — monster-file campaign.
 * Fourth-generation async factory. Lineage: C86 wireYarDelivery -> C87
 * wireRuntimeControllers -> C88 wireCoreWiring -> C485 wireInitBootStages.
 *
 * Zone relay.js L300..L632 (333 lines): shared.* injection +
 * SessionManager auto-create + midnight brief callback + telemetry logger +
 * session trusted-tools gate + HITL approval closure (PC-confirmation +
 * browser auto-approve) + safeStorage API-key rehydration + Wave 9 ROAL +
 * Ollama bridge + slack/discord channel wiring + YAR delivery/controllers
 * factory calls + ToolExecutor creation + universal file-delivery handler.
 *
 * Manual dep audit (full band read L285-637, AME C485): module-scope symbols
 * = fs, BrowserWindow, safeStorage, logger, getPath, SessionManager,
 * createTelemetryLogger (lazy try/catch — packaged-app fallback copied verbatim),
 * OllamaBridge, setExecutor, wireYarDelivery, wireRuntimeControllers;
 * params = config/dataDir/shared/_resolveRelayConfig; inline requires unchanged
 * (../tool-executor, path, fs, form-data, ../runtime/routine-agent — all relative,
 * same depth from src/chatroom/). Zero entry-copy, zero let-rebind.
 * Host keeps: _relayReady gate promise + prologue + finally resolve (byte-exact).
 */

// [W1116] Single owner for the bounded HITL-trail warn (once per process).
let _hitlTrailWarned = false;

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const { BrowserWindow, safeStorage } = require("electron");
const logger = require("../runtime/logger"); // MUST be early — used throughout module scope
const { getPath } = require("../runtime/paths"); // canonical path map
const { SessionManager } = require("../ai/session-manager");
const { OllamaBridge } = require("../runtime/ollama-bridge");
const { setExecutor } = require("../runtime/sdk/tools");
const { wireYarDelivery } = require("./relay-yar-delivery-wiring"); // AME C86 factory
const { wireRuntimeControllers } = require("./relay-runtime-controllers"); // AME C87 factory
const { noteOnce } = require("../runtime/once-log"); // bounded once-per-site swallow trace (single owner)
const { takeAndApplyPendingSdkConfig } = require("./pending-sdk-config"); // [Debt 31.1] apply key saved pre-init
let createTelemetryLogger;
try {
  createTelemetryLogger = require("../qa/telemetry").createTelemetryLogger;
} catch {
  createTelemetryLogger = () => null; // telemetry unavailable in packaged app
}

// [debt 2026-11-17] single bounded owner for non-fatal init/approval failures (3 per tag, then quiet)
// [W1110 lane-a 2026-11-20] Bounded swallow trace, single owner. Was a private
// per-tag Map + n<=3 guard (own bounded-log mechanism #4, unreachable to the
// auditor); now forwards to src/runtime/once-log — same bounded semantics
// (first occurrence per site, MAX_SITES ceiling), one owner for the whole repo.
function _nonFatal(e, tag) {
  noteOnce("relay-init-wiring:" + tag, e);
}

// [SECURITY 2026-11-24, row security:always-allow-scope-is-tool-not-path]
// Session trust used to be keyed by BARE toolName, so granting "this session" for
// ~/Documents/a.txt also trusted ~/.ssh/id_rsa — the path only ever reached the
// modal as `preview`, never as trust scope. Scope the session-trust key to the
// NORMALIZED absolute path for file tools; every other tool keeps bare toolName.
// Clicking "Always Allow" still writes a bare toolName into approvedTools (that is
// config-wide BY DESIGN) — the persisted config format is deliberately unchanged.
const _FILE_SCOPED_TOOLS = new Set([
  "read_file",
  "read_file_chunk", // ranged read, same safety class as read_file (src/tools/block-run.js)
  "write_file",
  "save_file",
  "append_file",
  "append",
  "edit",
  "edit_file",
  "write_source_file",
  "patch_source_file",
]);

// [SECURITY 2026-11-24] The other half of the same row. A file tool can reuse the
// same tool name for a harmless path and a dangerous one, and so can a shell tool:
// approving `ls -la` for "this session" used to authorise every later command in
// that session (`curl … | sh`, `rm -rf ~/x`) with no dialog at all, because trust
// was keyed on the bare name `shell_exec` / `run_command`. Scope these by the
// exact command text: the grant covers the command you were shown, nothing else.
const _COMMAND_SCOPED_TOOLS = new Set([
  "shell_exec",
  "run_command",
  "run_shell",
  "powershell",
  "exec_command",
]);

// Deterministic, whitespace-normalised fingerprint of the command payload. Not a
// security hash (the key is never compared against an attacker-chosen value at
// runtime) — it only has to be stable within a session and different per command,
// and it keeps the persisted `approvedTools` format unchanged (bare names only).
const _commandScopeKey = (command) => {
  const _c = String(command).replace(/\s+/g, " ").trim();
  let _h = 5381;
  for (let i = 0; i < _c.length; i++) _h = ((_h << 5) + _h + _c.charCodeAt(i)) | 0;
  return (_h >>> 0).toString(36) + "-" + _c.length;
};

// [SECURITY 2026-11-24] Hoisted so the "is this tool argument-scoped?" check and
// the key builder share ONE list. A second copy is how a security list rots.
const _browserScoped = new Set([
  "open_url",
  "web_navigate",
  "web_click",
  "web_type",
  "web_get_text",
  "web_screenshot",
  "web_get_html",
  "web_extract_links",
  "web_wait_for",
  "web_search_google",
]);

// Local mirror of src/shared/approval-scope-tools.isScopeRequired — inline because
// the shipped harnesses extract this file's source text and run it in a sandbox.
// approval-scope-tools-parity.test.js fails if the two ever drift.
const _isScopeRequiredTool = (toolName) =>
  typeof toolName === "string" &&
  (_FILE_SCOPED_TOOLS.has(toolName) ||
    _COMMAND_SCOPED_TOOLS.has(toolName) ||
    _browserScoped.has(toolName) ||
    toolName.startsWith("mcp_"));

const _trustScopeKey = (toolName, args) => {
  if (typeof toolName !== "string" || !_isScopeRequiredTool(toolName)) return toolName;

  // ONE rule, mirrored from src/shared/approval-scope-tools.buildApprovalScopeKey
  // (this file is extracted verbatim by two shipped harnesses, so it cannot
  // require the module). If the family's scope field is present, scope by it;
  // otherwise scope by the canonical serialization of the WHOLE args object so
  // "Always Allow" means "this exact call". Never answer bare for a scoped tool:
  // a bare key is what let one grant cover every payload.
  const _canonicalArgsKey = () => {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return toolName + "|\u0000no-argument";
    }
    const _canon = (v) => {
      if (v === null || typeof v !== "object") return v;
      if (Array.isArray(v)) return v.map(_canon);
      const _o = {};
      Object.keys(v)
        .sort()
        .forEach((k) => {
          _o[k] = _canon(v[k]);
        });
      return _o;
    };
    let _ser;
    try {
      _ser = JSON.stringify(_canon(args));
    } catch (e) {
      _nonFatal(e, "approval trust scope serialize");
      return toolName + "|\\u0000unserialisable:" + ((e && e.name) || "Error");
    }
    if (!_ser || _ser === "{}") return toolName + "|\u0000no-argument";
    return toolName + "|" + _ser;
  };

  if (_COMMAND_SCOPED_TOOLS.has(toolName)) {
    const _cmd = (args && (args.command || args.cmd || args.script)) || "";
    if (!String(_cmd).trim()) return _canonicalArgsKey();
    return toolName + "|cmd:" + _commandScopeKey(_cmd);
  }
  if (_browserScoped.has(toolName)) {
    const _u = (args && (args.url || args.href)) || "";
    if (!String(_u).trim()) return _canonicalArgsKey();
    return toolName + "|" + String(_u).trim();
  }
  if (toolName.startsWith("mcp_")) return _canonicalArgsKey();
  const _raw = (args && (args.path || args.filePath || args.file_path)) || "";
  if (!_raw) return _canonicalArgsKey();
  let _p = String(_raw).trim();
  try {
    const _os = require("os");
    const _path = require("path");
    if (_p === "~") _p = _os.homedir();
    else if (_p.startsWith("~/") || _p.startsWith("~\\")) _p = _path.join(_os.homedir(), _p.slice(2));
    _p = _path.normalize(_path.resolve(_p));
    if (process.platform === "win32") _p = _p.toLowerCase();
  } catch (e) {
    _nonFatal(e, "approval trust scope normalize");
    return toolName + "|" + _p + "\\u0000unnormalised:" + ((e && e.name) || "Error");
  }
  return toolName + "|" + _p;
};

async function wireInitBootStages(config, dataDir, shared, _resolveRelayConfig) {
      if (shared.memorySystem) this.memorySystem = shared.memorySystem;
      if (shared.toolExecutor) this.toolExecutor = shared.toolExecutor;
      // [REMOVED] toolRegistry — dead code
      if (shared.agentRuntime) this.agentRuntime = shared.agentRuntime;
      if (shared.sessionManager) this.sessionManager = shared.sessionManager;
      if (shared.integrationManager) this.integrationManager = shared.integrationManager;
      // Auto-create SessionManager if not provided (e.g., in standalone/test mode)
      if (!this.sessionManager) {
        this.sessionManager = new SessionManager();
      }

      // [Wave 1 Cleanup] Removed: USAPAssembler.update() — merged into relay context assembly

      // [Legacy Cleanup] DomainFactExtractor, DriftDetector, AIRouter consolidation wiring removed.
      // DCI Pure handles all memory operations — no external consolidation subsystems needed.

      // // Midnight Review — removed: schedule-drift module deleted in Phase 5.
      // Stale task detection now handled by LLM-powered scheduled execution.

      // Wire morning brief callback: after Midnight Review, notify user via RoutineAgent
      try {
        if (this.memorySystem && !this.memorySystem._midnightBriefCallback) {
          this.memorySystem._midnightBriefCallback = (brief) => {
            try {
              const { routineAgent } = require("../runtime/routine-agent");
              routineAgent._notify(brief, "normal");
            } catch (_) {
              _nonFatal(_, "midnight-brief notify");
            }
          };
        }
      } catch (_) {
        _nonFatal(_, "midnight-brief wiring");
      }

      this.telemetry = createTelemetryLogger({
        dataDir: this.dataDir,
        releaseVersion: require("../runtime/build-info").releaseTag(),
        qaMode: process.argv.includes("--qa-mode") || process.env.YOY_QA_MODE === "1",
      });

      // Wave 9: Initialize ROAL (Runtime-Owned Agentic Loop) and Ollama Bridge
      // OllamaBridge ALWAYS initializes — local AI is available even on fresh install (free tier).
      // Qwen2.5-3B is the global default (29+ languages). Auto-upgrade to 7B if 16GB+ RAM.
      const configHasLocalModel = config?.localModel || config?.ollamaModel;
      const configHasCloudModel = config?.apiKeys?.length > 0;

      // HITL: shared approvalCallback for both relay ToolExecutor and YAR's internal ToolExecutor.
      // Defined early so it's available when YAR is created (YAR creates its own ToolExecutor).
      // [HITL FIX 2026-11-18, port of window-sandbox #790] Approval config reads had an
      // RC2-class landmine: the dataDir fallback "." made every gate read a CWD-relative
      // phantom config that lacked security/approvedTools — instances then popped approval
      // dialogs despite requirePcConfirmation:false and an Always-Allow history (observed
      // live on the Windows fleet, 2026-11-18 20:33). Resolution order now:
      //   1. this.config — in-memory decrypted config the relay runs on (kept fresh by
      //      save-security's relay.config sync); immune to disk states
      //   2. _resolveRelayConfig(this) — the resolver the fallback executor uses
      //   3. raw disk read at the RESOLVED dataDir only — never a CWD fallback
      const _loadConfigForApproval = () => {
        try {
          if (this.config && typeof this.config === "object" && Object.keys(this.config).length) {
            return this.config;
          }
        } catch (_) {
          _nonFatal(_, "approval config read (in-memory)");
        }
        try {
          if (typeof _resolveRelayConfig === "function") {
            const _resolved = _resolveRelayConfig(this);
            if (_resolved && typeof _resolved === "object" && Object.keys(_resolved).length) {
              return _resolved;
            }
          }
        } catch (_) {
          _nonFatal(_, "approval config read (resolver)");
        }
        try {
          if (this.dataDir) {
            const cfgPath = getPath("config", this.dataDir);
            if (chatroomFs.existsSync(cfgPath)) return JSON.parse(chatroomFs.readFileSync(cfgPath, "utf8"));
          }
        } catch (_) {
          _nonFatal(_, "approval config read");
        }
        return {};
      };
      // Session-trusted tools: cleared on relay restart, persisted through this session only
      this._relaySessionTrustedTools = new Set();

      // [2026-11-23 14:32, LIVE EXPERIMENT] "Always Allow" did not take effect until a restart.
      // Proof: clicked Always for read_file on David (:9260) at 14:31 — the persisted config then held
      // approvedTools=["read_file"] (mtime 14:31) — and the VERY NEXT read_file call at 14:32 prompted
      // again. Cause: save-approved-tool writes the config to DISK, but _loadConfigForApproval() returns
      // this.config (the in-memory snapshot) first, and that snapshot is not updated by that IPC handler.
      // So the trust list the gate saw was stale — the toast ("won't ask again") was a lie until restart.
      // Fix: read approvedTools from the SAME persisted config the save path writes, and treat it as
      // authoritative for the trust check only. Everything else (security.requirePcConfirmation) keeps
      // the existing resolution order.
      const _freshApprovedTools = () => {
        try {
          if (this.dataDir) {
            const cfgPath = getPath("config", this.dataDir);
            if (chatroomFs.existsSync(cfgPath)) {
              const onDisk = JSON.parse(chatroomFs.readFileSync(cfgPath, "utf8"));
              if (onDisk && Array.isArray(onDisk.approvedTools)) return onDisk.approvedTools;
            }
          }
        } catch (_) {
          _nonFatal(_, "approval config read (fresh approvedTools)");
        }
        return null;
      };

      this._approvalCallback = async (toolName, args) => {
        const isNoCacheCall = args?.noCache === true;
        const cfg = _loadConfigForApproval(); // single non-throwing owner
        if (!isNoCacheCall) {
          // Session trust (this run only) — scoped to the normalized path for file tools
          if (this._relaySessionTrustedTools.has(_trustScopeKey(toolName, args))) return true;
          // Permanent trust (user clicked "Always Allow") — fresh disk list wins over the stale snapshot
          const _persisted = _freshApprovedTools();
          const _approved = Array.isArray(_persisted) ? _persisted : cfg.approvedTools || [];
          // Back-compat BY DESIGN: a bare entry = "Always Allow" for the tool at ANY
          // argument — but ONLY for tools that have no argument scope. For shell /
          // file / browser / mcp_* tools a bare entry is exactly the over-grant this
          // row exists to remove, so it is ignored and the scoped key must match.
          // (The write path stopped producing bare entries in #4563; boot-migration
          // drops the legacy ones. This guard is the third leg of the same fix.)
          const _bareStillValid = !_isScopeRequiredTool(toolName) && _approved.includes(toolName);
          if (_bareStillValid || _approved.includes(_trustScopeKey(toolName, args))) return true;
        }

        if (cfg.security?.requirePcConfirmation === false) return true;

        // Auto-approve browser/URL tools when user has explicitly enabled browser access.
        // Security toggle = consent. Per-invocation dialog is redundant when openUrls is ON.
        const _browserTools = new Set([
          "open_url",
          "web_navigate",
          "web_click",
          "web_type",
          "web_get_text",
          "web_screenshot",
          "web_get_html",
          "web_extract_links",
          "web_wait_for",
          "web_search_google",
        ]);
        if (_browserTools.has(toolName) && cfg.security?.openUrls !== false) return true;

        // Show approval modal in renderer via IPC
        const wins = BrowserWindow.getAllWindows();
        const win = wins.find((w) => !w.isDestroyed()) || null;
        if (!win) return false;
        // [HITL FIX 2026-11-18, port of window-sandbox #790] Observability: every modal
        // shown MUST leave a trail naming the config state that allowed it (debug-level
        // hid the live bug for weeks). If this fires while settings say
        // requirePcConfirmation:false, the config resolution chain is broken again.
        try {
          const _cfg = _loadConfigForApproval();
          logger.warn(
            `[HITL] approval modal shown for "${toolName}" — dataDir=${this.dataDir || "(empty)"} ` +
            `requirePcConfirmation=${_cfg?.security ? _cfg.security.requirePcConfirmation : "n/a"} ` +
            `approvedTools=${(_cfg?.approvedTools || []).length} sessionTrusted=${this._relaySessionTrustedTools.size}`,
          );
        } catch (e) {
          // [W1116 2026-11-18] Was a bare `catch (_) {}`: a throwing config read or
          // logger erased the ONLY trail naming the config state that allowed the
          // modal — the blindness this block exists to prevent. Bounded: first
          // failure warns, later modals stay quiet (no per-call flood).
          if (!_hitlTrailWarned) {
            _hitlTrailWarned = true;
            console.warn("[relay-init-wiring] HITL approval trail failed to log:", (e && e.message) || e);
          }
        }
        return new Promise((resolve) => {
          const requestId = `approval_relay_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const { ipcMain } = require("electron");
          const _chan = `tool-approval-response-${requestId}`;
          let _settled = false;
          // W1109-A4: settle-once + clearTimeout + listener cleanup — the old
          // dropped-timeout pattern kept the 60s timer armed after the user
          // answered (and stranded the ipcMain.once listener when the timeout
          // won). Same pattern as W1109-A3 (init-subsystems approval gates).
          const _onResponse = (_, response) => {
            if (_settled) return;
            _settled = true;
            clearTimeout(_timeout);
            // response is { approved: bool, remember: 'once'|'session'|'always' }
            // BUGFIX: was resolve(!!approved) — ignored remember entirely, so "This Session" and
            // "Always Allow" from relay path never worked.
            const granted = typeof response === "object" ? !!response.approved : !!response;
            const remember = typeof response === "object" ? response.remember || "once" : "once";
            if (granted && remember === "session") {
              // Scoped: toolName|normalizedPath for file tools, bare toolName otherwise.
              // typeof guard keeps harnesses that extract ONLY this Promise block running
              // (they degrade to the pre-fix bare key instead of throwing ReferenceError).
              const _scopeKey =
                typeof _trustScopeKey === "function" ? _trustScopeKey(toolName, args) : toolName;
              this._relaySessionTrustedTools.add(_scopeKey);
            }
            // "always" case: renderer calls saveApprovedTool IPC directly
            resolve(granted);
          };
          win.webContents.send("tool-approval-request", { requestId, toolName, args });
          ipcMain.once(_chan, _onResponse);
          const _timeout = setTimeout(() => {
            if (_settled) return;
            _settled = true;
            ipcMain.removeListener(_chan, _onResponse);
            resolve(false);
          }, 60000); // 60s timeout → auto-reject
        });
      };

      // Always init OllamaBridge — local AI is always the fallback
      // Wave 9: Initialize Ollama Bridge for local AI (Qwen2.5 — 29+ languages, global default)
      // Force 127.0.0.1 — Electron resolves 'localhost' as ::1 (IPv6), Ollama listens on IPv4 only
      this.ollamaBridge = new OllamaBridge({
        host: config?.ollamaHost || "http://127.0.0.1:11434",
        defaultModel: config?.ollamaModel || config?.localModel || "qwen2.5:3b",
      });
      logger.debug("[Relay] OllamaBridge initialized");

      // Wave 10: YOY Agentic Runtime — Vercel AI SDK v6 (permanent, feature flag retired)
      // Custom YAR replaced — same external interface: run()/updateConfig()
      logger.debug("[Relay] ⚡ Vercel AI SDK v6 Runtime (core)");
      try {
        const { YAR } = require("../runtime/sdk");
        this.yar = new YAR({
          memorySystem: this.memorySystem, // live memory: active working memory, entity registry, etc.
          // [Wave 1 Cleanup] Removed: contextManager param — YAR uses SDK context.js directly
          toolExecutor: this.toolExecutor, // real executor — security, shell, screenshot, web_search
          integrationManager: this.integrationManager, // ConnectorSpecialist + SuggestionEngine
          config: config,
          dataDir: this.dataDir,
          devMode: this.toolExecutor?.devMode === true, // HQ builds: unlocks source writes on YOY itself
          developerMode: this.toolExecutor?.developerMode === true, // standard users: unlocks coding tools on their own projects
          approvalCallback: this._approvalCallback, // HITL: wire same gate into YAR's internal ToolExecutor
        });
        // [AME C86] YAR delivery wiring band extracted to
        // src/chatroom/relay-yar-delivery-wiring.js (factory .call(this),
        // byte-verbatim body). Lineage: C72/C75 factory pattern.
        wireYarDelivery.call(this);
        // [Debt 31.1 2026-11-22] Acceptance (i): a key saved while no live
        // SDK agent existed (relay-init window / previous YAR init failure)
        // is applied to the agent NOW — one bounded warn on failure, never
        // silent. Producer: save-api-keys → pending-sdk-config.js (single owner).
        const _pendingApply = takeAndApplyPendingSdkConfig(this.yar);
        if (_pendingApply.applied) {
          logger.warn("[Relay] pending saved-key config applied to live SDK agent (" + _pendingApply.why + ")");
        } else if (_pendingApply.error) {
          logger.warn("[Relay] pending saved-key config NOT applied: " + _pendingApply.error);
        }
      } catch (e) {
        logger.debug("[YAR] Init error (non-fatal):", e.message);
        this.yar = null;
      }

      // [AME C87] Runtime controller wiring band (scheduler + routineAgent +
      // autoLoop + refineLoop + smartRouter + healthMonitor + model probe)
      // extracted to src/chatroom/relay-runtime-controllers.js (factory
      // .call(this, config, dataDir), byte-verbatim body). Lineage: C86 factory.
      wireRuntimeControllers.call(this, config, dataDir);

      // Memory System: DCI Pure is the only memory system.
      // Legacy V1/V2/V3 memory systems removed — DCI Pure handles all storage/retrieval.
      if (this.memorySystem) {
        logger.debug("[Chatroom] ✅ Using shared Memory System (DCI Pure)");
      } else {
        this.memorySystem = null;
        logger.debug("[Chatroom] Memory System not provided by main.js — DCI Pure must be initialized there");
      }

      // Initialize Tool Executor (PC control with security gate)
      if (this.toolExecutor) {
        logger.debug("[Chatroom] ✅ Using shared Tool Executor");
      } else {
        try {
          const { ToolExecutor } = require("../tool-executor");
          // CRITICAL FIX: Use in-memory decrypted config (this.config) FIRST.
          // Disk read returns safeStorage-encrypted API keys that can't be used
          // for API calls (image gen, web search, etc). this.config has DECRYPTED keys.
          const configLoader = () => _resolveRelayConfig(this);
          this.toolExecutor = new ToolExecutor({
            loadConfig: configLoader,
            config: this.config,
            dataDir: this.dataDir,
            approvalCallback: this._approvalCallback, // HITL: gates run_command + out-of-DATA_DIR writes
          });
          logger.debug("[Chatroom] ✅ Tool Executor initialized (with HITL approval gate)");
        } catch (e) {
          logger.debug("[Chatroom] Tool Executor not available:", e.message);
          this.toolExecutor = null;
        }
        // Propagate real ToolExecutor to YAR (YAR init runs before ToolExecutor creation)
        if (this.toolExecutor && this.yar) {
          // [FIX 2026-10-22] Capture the YAR-init onFileSaved handler BEFORE the
          // executor swap. The wiring (relay-yar-delivery-wiring, wireYarDelivery)
          // attached the rich-card/file-delivery handler to YAR's ORIGINAL executor;
          // replacing the executor without preserving it orphaned the handler —
          // rich-card-ready never fired again and every file fell back to the
          // "click to open" chip (Boss: previews used to render, then all broke).
          const _orphanedYarHandler = this.yar.toolExecutor?.onFileSaved || null;
          this.yar.toolExecutor = this.toolExecutor;
          setExecutor(this.toolExecutor, this.dataDir);
          // Chain: preserve existing handler (from YAR init wiring) and add universal delivery.
          const _prevOnFileSaved = _orphanedYarHandler || this.yar.toolExecutor.onFileSaved;
          this.yar.toolExecutor.onFileSaved = async (filePath, fileName, content) => {
            await _universalOnFileSaved.call(this, filePath, fileName, content, _prevOnFileSaved);
          };
          logger.debug("[Chatroom] ✅ Tool Executor propagated to YAR");
        }
      }

}

// ── [debt row 5.0 cc52 — 2026-11-18 beat] universal onFileSaved delivery ──
// Split verbatim out of the inline closure at former L262 (C485 zone): the
// arrow carried prev-handler chaining + universal channel fan-out + Discord/
// Slack binary push = Cognitive Complexity 52 vs 30 allowed. Single owners
// below (same class as #3718/#3750): .call(this) keeps the relay binding the
// arrow closure had; every moved log/branch/catch is byte-identical
// (normalized-substring verified by transform.py in the PR branch); no branch
// added/removed/reordered, no threshold raised, no eslint-disable.

// Buffer resolution for binary channel push. [FIX 2026-09-15] `isImage`/`buf`/
// `mime` were referenced undeclared in the old inline handler → ReferenceError
// before notifying ANY channel; guarded resolution is the preserved fix.
function _fileDeliveryBuffer(content, filePath) {
  try {
    return Buffer.isBuffer(content) ? content
      : content != null ? Buffer.from(String(content), "utf8")
      : chatroomFs.readFileSync(filePath);
  } catch (_bufE) {
    _nonFatal(_bufE, "file delivery buffer read"); // was a silent null return
    return null;
  }
}

// MIME for binary push: mapped image extension, else octet-stream.
function _fileMime(_isImage, _ext) {
  return _isImage
    ? "image/" + (_ext === ".jpg" || _ext === ".jpeg" ? "jpeg" : _ext.replace(".", ""))
    : "application/octet-stream";
}

// Direct binary push: Discord multipart (files ≤8MB).
async function _pushFileToDiscord(fileName, _buf, _mime) {
  try {
    // [W304] native FormData + Blob (undici-compatible; form-data stream pkg breaks native fetch)
    const _dcF2 = new FormData();
    _dcF2.append("files[0]", new Blob([_buf], { type: _mime }), fileName);
    _dcF2.append("payload_json", JSON.stringify({ content: "📁 " + fileName }));
    const _dcR2 = await fetch(
      "https://discord.com/api/v10/channels/" + this.discordRef._lastChannelId + "/messages",
      {
        method: "POST",
        headers: { Authorization: "Bot " + this.discordRef.botToken },
        body: _dcF2,
        signal: AbortSignal.timeout(10000),
      },
    );
    if (_dcR2.ok) logger.debug("[Relay] Discord file push OK:", fileName);
  } catch (_dcE2) {
    logger.debug("[Relay] Discord file push failed:", _dcE2.message);
  }
}

// Direct binary push: Slack 3-step upload (images AND files ≤8MB).
async function _pushFileToSlack(fileName, _buf, _mime) {
  try {
    const _slU2 = await fetch(
      "https://slack.com/api/files.getUploadURLExternal?filename=" +
        encodeURIComponent(fileName) +
        "&length=" +
        _buf.length,
      {
        headers: { Authorization: "Bearer " + this.slackRef.botToken },
        signal: AbortSignal.timeout(8000),
      },
    );
    const _slUJ2 = await _slU2.json();
    if (_slUJ2.ok && _slUJ2.upload_url) {
      // [W304] native FormData + Blob (Slack upload_url accepts multipart)
      const _slF2 = new FormData();
      _slF2.append("file", new Blob([_buf], { type: _mime }), fileName);
      await fetch(_slUJ2.upload_url, {
        method: "POST",
        body: _slF2,
        signal: AbortSignal.timeout(15000),
      });
      await fetch("https://slack.com/api/files.completeUploadExternal", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + this.slackRef.botToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          files: [{ id: _slUJ2.file_id, title: fileName }],
          channel_id: this.slackRef.channelId,
        }),
        signal: AbortSignal.timeout(8000),
      });
    }
  } catch (_slE2) {
    logger.debug("[Relay] Slack file push failed:", _slE2.message);
  }
}

// Universal channel fan-out — ALL registered channels get file notification
// (Discord, WhatsApp, Slack, LINE, Chat Link, and future channels).
async function _deliverFileToChannels(fileName, content, filePath) {
  const fPath = require("path");
  if (this.messageHandlers && this.messageHandlers.size > 0) {
    const _ext = (fPath.extname(fileName) || "").toLowerCase();
    const _isImage = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(_ext);
    const _buf = _fileDeliveryBuffer(content, filePath);
    const _mime = _fileMime(_isImage, _ext);
    for (const [chName, handler] of this.messageHandlers) {
      if (chName === "telegram" || chName === "desktop") continue;
      try {
        // FIX 2026-09-05: send a plain STRING — most channel send() handlers
        // (Discord/Slack/LINE/Messenger) only accept strings. The old object
        // payload crashed Discord (API rejects object content), Slack
        // (_formatForSlack .replace TypeError) and LINE/Messenger
        // (_splitMessage .length undefined) silently — file-ready notices
        // never reached those channels. Direct binary push happens via
        // discordRef/slackRef below.
        await handler(`${_isImage ? "📸" : "📁"} ${fileName}`);
        // Direct binary push: Discord multipart (images AND files ≤8MB)
        if (
          chName === "discord" &&
          this.discordRef?._lastChannelId &&
          this.discordRef?.botToken &&
          !_isImage &&
          _buf &&
          _buf.length <= 8 * 1024 * 1024
        ) {
          await _pushFileToDiscord.call(this, fileName, _buf, _mime);
        }
        // Direct binary push: Slack 3-step upload (images AND files ≤8MB)
        if (
          chName === "slack" &&
          this.slackRef?.botToken &&
          this.slackRef?.channelId &&
          !_isImage &&
          _buf &&
          _buf.length <= 8 * 1024 * 1024
        ) {
          await _pushFileToSlack.call(this, fileName, _buf, _mime);
        }
      } catch (chErr) {
        logger.debug(`[Relay] File delivery to ${chName} failed:`, chErr.message);
      }
    }
  }
}

// Delivery envelope: existing handler first (desktop IPC + phone + Telegram +
// compression), then universal fan-out. Any failure is non-critical.
async function _universalOnFileSaved(filePath, fileName, content, _prevOnFileSaved) {
  try {
    if (typeof _prevOnFileSaved === "function") {
      await _prevOnFileSaved(filePath, fileName, content);
    }
    await _deliverFileToChannels.call(this, fileName, content, filePath);
  } catch (e) {
    logger.debug("[Chatroom] onFileSaved channel delivery failed (non-critical):", e.message);
  }
}

module.exports = { wireInitBootStages };
