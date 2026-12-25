/**
 * QA / Nerve / Media-Normalize / Model / File-Link / TTS / Memory-Session
 * IPC registration zone — extracted from src/main.js (AME C207, was L817-1133).
 *
 * Idiom (C190/C202 function-ref DI): single entry registerQaZone(ipcMain, ctx).
 * Live main.js `let`s arrive as getter closures and are read via local getXxx()
 * lookups — main.js never mutates its own lets for us. Stable functions/consts
 * are destructured once. Module-local lets (_ipcMsgDedup, _ipcEventSeq,
 * fileLinkServer) moved verbatim — main.js holds zero refs (C207 grep-verified).
 * Returns { aw } — audio-workers handle consumed by main.js quit paths.
 */
const logger = require("../runtime/logger.js");
("use strict");

function registerQaZone(ipcMain, ctx) {
  const {
    chatWithAI,
    saveMemory,
    loadMemory,
    searchMemory,
    loadConfig,
    saveConfig,
    getPath,
    normalizeIncomingDataUri,
    modelProbe,
    InstructionEngine,
    WORKSPACE_DIR,
    fs,
    path,
    app,
    BrowserWindow,
  } = ctx;
  // live main.js lets — getter closures ONLY (values mutate at runtime)
  const getTelemetry = ctx.getTelemetry;
  const getChatroomRelay = ctx.getChatroomRelay;
  const getChatroomRelayInitialized = ctx.getChatroomRelayInitialized;
  const getAgentRuntime = ctx.getAgentRuntime;
  const getAiEnabled = ctx.getAiEnabled;
  const getMemorySystem = ctx.getMemorySystem;
  const getMainWindow = ctx.getMainWindow;
  const getDataDir = ctx.getDataDir;
  const getHqConfig = ctx.getHqConfig;
  const getYoyLastUsage = ctx.getYoyLastUsage;
  const getIntegrationManager = ctx.getIntegrationManager;
  const getSessionManager = ctx.getSessionManager;

  // ── Nerve System: IPC for renderer health queries ────
  // ─── QA / Nerve / Media-Normalize (extracted Wave 3) ────
  const { registerQaHandlers } = require("../ipc/qa-handlers");
  registerQaHandlers(ipcMain, {
    telemetry: getTelemetry(),
    getChatroomRelay: () => getChatroomRelay(),
    getAgentRuntime: () => getAgentRuntime(),
    getChatroomRelayInitialized: () => getChatroomRelayInitialized(),
    aiEnabled: () => getAiEnabled(),
    fs,
    path,
    app,
    normalizeIncomingDataUri,
    DATA_DIR: getDataDir(),
    HQ_CONFIG: getHqConfig(),
    loadConfig,
    saveConfig,
  });

  // ─── Security/Config/Schedule/Trial (extracted Wave 3) ────
  const { registerSecurityConfigHandlers } = require("../ipc/security-config-handlers");
  registerSecurityConfigHandlers(ipcMain, {
    saveConfig,
    loadConfig,
    telemetry: getTelemetry(),
    HQ_CONFIG: getHqConfig(),
    fs,
    path,
    getMemorySystem: () => getMemorySystem(),
    get mainWindow() {
      return global.YOY_MAIN_WINDOW_REF || null;
    },
  });

  // ─── Workspace/Project/Chat-History (extracted Wave 3) ────
  const { registerWorkspaceProjectHandlers } = require("../ipc/workspace-project-handlers");
  registerWorkspaceProjectHandlers(ipcMain, {
    WORKSPACE_DIR,
    getDATA_DIR: () => getDataDir(),
    DATA_DIR: undefined,
    getMemorySystem: () => getMemorySystem(),
    getChatroomRelay: () => getChatroomRelay(),
    telemetry: getTelemetry(),
    getPath,
    _yoyLastUsage: getYoyLastUsage(),
  });

  // AI Chat - Rate limiting now handled in chatWithAI function
  // IPC deduplication — drop identical messages within 800ms (OBS-03 / BUG-C02 defence-in-depth)
  const _ipcMsgDedup = new Map();
  // R02-F003 (2026-10-11): monotonic fallback identity for senders that do not
  // supply a clientEventId (older renderer builds / tests). Each ACCEPTED send is
  // a distinct event, so a deliberate re-send of the same text is never swallowed.
  let _ipcEventSeq = 0;

  // ── send-message single owners (row 5.0 src/ipc/qa-nerve-zone-registration.js:105 — CC51 → thin handler) ────
  // Mechanical split only: each helper owns ONE mechanism, comments moved verbatim
  // with their code, side-effect ordering unchanged.

  // R02-F003 (2026-10-11): identity-based IPC dedup. The renderer stamps ONE
  // clientEventId per user send, so a renderer double-fire collapses while a
  // legitimate re-send of identical text gets a NEW id and must survive.
  const _makeEventId = (clientEventId) =>
    typeof clientEventId === "string" && clientEventId
      ? `desktop:${clientEventId}`
      : `desktop:${Date.now()}:${++_ipcEventSeq}`;

  const _isDuplicateSend = (sessionId, message, attachments, clientEventId) => {
    const _dedupKey = `${sessionId}::${clientEventId || message}::${attachments?.length || 0}`;
    const _now = Date.now();
    if (_ipcMsgDedup.has(_dedupKey) && _now - _ipcMsgDedup.get(_dedupKey) < 800) {
      return true;
    }
    _ipcMsgDedup.set(_dedupKey, _now);
    setTimeout(() => _ipcMsgDedup.delete(_dedupKey), 2000); // cleanup
    return false;
  };

  const _logDispatchTelemetry = (message, attachments) => {
    logger.debug("send-message called with:", message, "attachments:", attachments?.length || 0);
    if (getTelemetry()) {
      getTelemetry().logEvent(
        "message_dispatched_to_relay",
        {
          source: "desktop",
          messageLength: message ? String(message).length : 0,
          containsAttachment: Array.isArray(attachments) && attachments.length > 0,
          attachmentCount: Array.isArray(attachments) ? attachments.length : 0,
        },
        { process: "main" },
      );
    }
  };

  const _resolveApiKey = (config) => {
    // Find active API key - check apiKeys array first
    let apiKey = null;
    let model = "MiniMax-M2.5-128K";
    let provider = null;

    // [2026-10-28 window-verified port, FINDING G2] collect EVERY configured key,
    // not just [0]. Pre-fix an expired/revoked apiKeys[0] hard-failed this
    // fallback path even when apiKeys[1..n] were healthy. Order preserved;
    // [0] stays the preferred key.
    const keyCandidates = [];
    if (Array.isArray(config.apiKeys)) {
      for (const candidate of config.apiKeys) {
        if (candidate?.key) {
          keyCandidates.push({
            key: candidate.key,
            model: candidate.model || "MiniMax-M2.5",
            provider: candidate.provider || null,
          });
        }
      }
    }
    if (keyCandidates.length > 0) {
      apiKey = keyCandidates[0].key;
      model = keyCandidates[0].model;
      provider = keyCandidates[0].provider;
      logger.debug(
        "Using API key from config - provider:",
        provider,
        "model:",
        model,
        "candidates:",
        keyCandidates.length,
      );
    }

    // Fallback to environment key
    if (!apiKey) {
      apiKey = process.env.MINIMAX_API_KEY;
      logger.debug("Using API key from env");
    }

    // Final fallback - NO hardcoded key - must use user-configured key
    if (!apiKey) {
      logger.debug("No API key configured");
    }

    logger.debug("API key found:", apiKey ? "YES" : "NO");
    return { apiKey, model, provider, keyCandidates };
  };

  // Memory system - get canonical memory package (without persona; personality config owns identity overlay)
  const _buildMemoryContext = async (message) => {
    let memoryContext = "";
    if (getMemorySystem()) {
      try {
        const promptMemoryPackage = getMemorySystem().buildPromptMemoryPackage
          ? await getMemorySystem().buildPromptMemoryPackage(message, { limit: 8 })
          : null;
        memoryContext = promptMemoryPackage?.memoryContext || "";
      } catch (e) {
        console.error("[Memory] Prompt package error:", e.message);
      }

      // Save conversation (triggers self-improvement)
      getMemorySystem()
        .saveConversation("desktop", message, "")
        .catch((e) => {
          console.error("[Memory] Save error:", e.message);
        });
    }
    return memoryContext;
  };

  // Single owner of the compose argument bag (was duplicated: initial compose + per-attempt compose in the failover loop).
  const _composeSystemMsg = (instructionEngine, model, provider, memoryContext, integrationPrompt, systemMessage) =>
    instructionEngine.compose({
      model: model,
      provider: provider,
      memoryContext: memoryContext,
      integrationPrompt: integrationPrompt,
      systemMessage: systemMessage || "",
    });

  const _chatWithFailover = async ({
    message,
    systemMessage,
    memoryContext,
    integrationPrompt,
    instructionEngine,
    fullSystemMsg,
    keyCandidates,
    resolvedAttempt,
  }) => {
    const _isKeyFailure = (res) => {
      if (!res) return true;
      if (res.success === true && res.response) return false;
      const msg = String(res.error || res.message || "").toLowerCase();
      return /401|403|unauthor|invalid.?api.?key|invalid_api_key|incorrect api key|expired|quota|rate.?limit|429/.test(
        msg,
      );
    };
    const _maxAttempts = Math.max(keyCandidates.length, 1);
    let result = null;
    for (let _i = 0; _i < _maxAttempts; _i++) {
      const attempt = keyCandidates[_i] || resolvedAttempt;
      if (_i > 0) {
        console.log("[send-message] key #" + (_i + 1) + " failed, failing over - provider:", attempt.provider);
      }
      const attemptSystemMsg =
        attempt.model === resolvedAttempt.model && attempt.provider === resolvedAttempt.provider
          ? fullSystemMsg
          : _composeSystemMsg(
              instructionEngine,
              attempt.model,
              attempt.provider,
              memoryContext,
              integrationPrompt,
              systemMessage,
            );
      const attemptResult = await chatWithAI(message, attempt.key, attempt.model, attemptSystemMsg, attempt.provider);
      result = attemptResult;
      if (!_isKeyFailure(attemptResult)) break;
      if (_i === _maxAttempts - 1) break;
    }
    return result;
  };

  const _normalizeAiResponse = (result) => {
    // LEGACY: Strip any "running:" patterns from AI response text
    if (result?.response) {
      result.response = result.response.replace(/running:\s*[^\n]+/gi, "").trim();
    }

    // BUG-3 guard: ensure response is always a plain string, never a raw object/JSON
    // USAP multi-step pipeline can return intermediate step objects — extract text or serialize safely
    if (result && result.response !== undefined) {
      if (typeof result.response !== "string") {
        const raw = result.response;
        result.response =
          raw?.text || // Vercel AI SDK text field
          raw?.content || // Anthropic content field
          raw?.message || // OpenAI message field
          raw?.output || // generic output field
          (typeof raw === "object" ? null : String(raw)); // last resort: stringify only if not object
        if (!result.response) {
          console.warn("[BUG-3] chatWithAI returned non-string response — suppressed raw object leak", typeof raw);
          result.response = "⚠️ AI returned an unexpected response format. Please try again.";
        }
      }
    }
    return result;
  };

  ipcMain.handle(
    "send-message",
    async (
      event,
      { sessionId, message, systemMessage, attachments, thinkDepth, contextProfile, topicId, clientEventId },
    ) => {
      const _eventId = _makeEventId(clientEventId);
      // [w1122 / win 1b0dbdf86] Marks the start of THIS turn, so a backfilled
      // streamed reply can be proven fresh (never replay an older answer).
      const _turnStartedAt = Date.now();
      if (_isDuplicateSend(sessionId, message, attachments, clientEventId)) {
        logger.debug("[IPC] Duplicate send-message dropped:", message?.substring(0, 50));
        return { success: true, response: "", duplicate: true };
      }

      _logDispatchTelemetry(message, attachments);

      // FAIL-SAFE: Check if AI is enabled
      if (!getAiEnabled()) {
        return {
          success: false,
          error: "AI is currently disabled. Use set-ai-enabled to re-enable.",
          aiEnabled: false,
        };
      }

      // Send to chatroom relay if available (this handles AI + broadcasting)
      if (getChatroomRelay()) {
        const relayResult = await getChatroomRelay().receiveMessage("desktop", {
          text: message,
          // R02-F003: event identity — without it the history dedup fell back to a
          // 90s same-text collapse and silently ate legitimate desktop re-sends.
          messageId: _eventId,
          attachments: attachments || [],
          thinkDepth: thinkDepth || 0,
          contextProfile: contextProfile || "balanced",
          topicId: topicId || "home", // TOPIC BINDING FIX: forward the renderer's topic at send-time
        });
        // [w1122 / win 1b0dbdf86] LOCAL-AI REPLY CONTRACT: a local (ollama) turn runs
        // on the engine's streaming route — receiveMessage resolves {success:true,
        // response:""} while the text was already streamed into the topic. The UI
        // looks fine, but every non-UI caller (relay consumers, automation, API,
        // tests) received an empty success. Backfill the streamed text, but only
        // from an assistant message written AFTER this turn started, so an older
        // answer is never replayed as this turn's reply.
        if (relayResult && relayResult.success === true && !String(relayResult.response || "").trim()) {
          try {
            const _relay = getChatroomRelay();
            const _topicManager =
              _relay && (_relay.topicManager || (_relay.getTopicManager && _relay.getTopicManager()));
            const _resolveTopicId = topicId || (_relay && _relay._activeTopicId) || "home";
            if (_topicManager && typeof _topicManager.loadTopicHistory === "function") {
              const { pickFreshAssistantText } = require("./send-message-backfill");
              const _streamed = pickFreshAssistantText(_topicManager.loadTopicHistory(_resolveTopicId), {
                sinceMs: _turnStartedAt,
              });
              if (_streamed) {
                logger.info("[send-message] backfilled streamed local reply (" + _streamed.length + " chars)");
                return Object.assign({}, relayResult, {
                  response: _streamed,
                  backfilledFromTopic: true,
                });
              }
            }
          } catch (_backfillErr) {
            logger.warn("[send-message] streamed reply backfill failed:", _backfillErr && _backfillErr.message);
          }
        }
        return relayResult || { success: true };
      }

      // Fallback: Direct AI call if relay not available
      const config = loadConfig();
      logger.debug("Config loaded:", config ? "OK" : "NULL");

      const { apiKey, model, provider, keyCandidates } = _resolveApiKey(config);

      if (!apiKey) {
        return { success: false, error: "No API key configured. Add one in Settings ? API." };
      }

      // [2026-10-28 window-verified port 6e8dfdb17] never log the API key prefix —
      // even a 10-char prefix narrows a brute-force/leak search space.
      logger.debug("YOY: Sending message with configured API key");

      // Save to memory
      const conversation = {
        sessionId,
        message,
        timestamp: new Date().toISOString(),
        model,
      };
      saveMemory(conversation);

      // ============================================
      // SUPREME MEMORY V3 - Context + Auto-Save
      // ============================================
      const memoryContext = await _buildMemoryContext(message);

      // ═══ INSTRUCTION ENGINE v1.0 — Model-Aware System Prompt Composer (modular, per-model; replaces old monolithic builder) ═══
      const _instructionEngine = new InstructionEngine(config, getHqConfig());
      const _integrationPrompt = getIntegrationManager() ? getIntegrationManager().getSystemPrompt() : "";
      const fullSystemMsg = _composeSystemMsg(
        _instructionEngine,
        model,
        provider,
        memoryContext,
        _integrationPrompt,
        systemMessage,
      );

      // [2026-10-28 window-verified port d5970da61, FINDING G2] retry the next
      // configured key on auth/quota failure instead of hard-failing on apiKeys[0].
      const result = await _chatWithFailover({
        message,
        systemMessage,
        memoryContext,
        integrationPrompt: _integrationPrompt,
        instructionEngine: _instructionEngine,
        fullSystemMsg,
        keyCandidates,
        resolvedAttempt: { key: apiKey, model: model, provider: provider },
      });
      logger.debug("chatWithAI result:", result);

      return _normalizeAiResponse(result);
    },
  );

  // Model management
  // ── Model/API Key Management + Health Monitor (extracted Wave 3) ────
  const { _isSafeUrl, _isSafePath } = require("../ipc/model-handlers")(ipcMain, {
    chatWithAI,
    modelProbe: () => modelProbe,
  });

  // ─── File Operations (extracted Wave 3) ────
  const { registerFileOperationHandlers } = require("../ipc/file-operation-handlers");
  registerFileOperationHandlers(ipcMain, {
    _isSafePath,
    _isSafeUrl,
    BrowserWindow,
    fs,
    path,
  });

  // ─── File Link Server — Universal File Delivery Phase 2 (Sep 2026) ─
  // Localhost/LAN token file server: lets Chat Link (browser/phone) fetch
  // workspace files. Token rotates every app start → old links die on restart.
  // See src/main/file-link-server.js for the security model.
  let fileLinkServer = null;
  try {
    const { FileLinkServer } = require("../main/file-link-server");
    // LAN exposure is opt-in via env ONLY: calling loadConfig() here would run
    // config work at registration time, which the fail-closed contract
    // (qa-nerve-zone-registration-ipc-smoke B1) forbids.
    const _fileLinkLan = process.env.YOY_FILE_LINK_LAN === "1";
    fileLinkServer = new FileLinkServer({
      root: WORKSPACE_DIR,
      allowLan: _fileLinkLan,
      log: (m) => logger.debug(m),
    });
    fileLinkServer
      .start()
      .then((info) => {
        logger.debug(`[FileLink] ready — http://${info.host}:${info.port} (token rotated)`);
      })
      .catch((e) => {
        console.error("[FileLink] failed to start:", e.message);
        fileLinkServer = null;
      });
  } catch (e) {
    console.error("[FileLink] module load error:", e.message);
  }

  // Renderer asks for a fetch URL at click-time (never embedded in saved
  // history — token may have rotated since the card was rendered).
  ipcMain.handle("get-file-link", (_event, filePath) => {
    try {
      if (!fileLinkServer) return { success: false, error: "File link server not running" };
      const url = fileLinkServer.buildUrl(filePath);
      if (!url) return { success: false, error: "Path outside workspace" };
      return { success: true, url };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // tts:speak legacy stub — kept to avoid "No handler registered" errors from old relay/YAR calls.
  // TTS stack: Kokoro (1st, 9 langs/54 voices) → OS native Voice (2nd, Web Speech, 50+ langs) →
  // Piper (3rd, 41 ONNX models), all via tts:kokoro-speak. Persistent Python worker
  // (src/voice/kokoro-worker.py, kokoro-onnx) also does lang detect + MarkItDown — first call
  // loads models (~3-8s), subsequent ~0.1-0.5s.

  // ── PyWorker + Kokoro TTS workers extracted to src/main/audio-workers.js (AME C167) ──
  // Registers tts:kokoro-speak / tts:kokoro-status. Returns handle object consumed by
  // tts-stt DI, TTS pre-warm, and both quit paths (memory-session-handlers DI pattern).
  const aw = require("../main/audio-workers").registerAudioWorkers(ipcMain, { app });

  // === TTS/STT/Utility handlers extracted to ipc/tts-stt-utility-handlers.js ===
  require("../ipc/media-convert-handler").register(ipcMain);
  require("../ipc/tts-stt-utility-handlers").register(ipcMain, {
    _pyWorkerCall: aw._pyWorkerCall,
  });

  // ── Native/Enhanced TTS handlers (extracted Wave 5 — was NEVER wired in) ──
  // Registers tts:native-voices, tts:native-speak, tts:enhanced-speak
  // which are REQUIRED for OS native voices (Sinji/Cantonese, all non-Kokoro langs).
  // Duplicate-safe: kokoro-speak/status/detect-lang are already registered above.
  const { registerTTSHandlers, cleanupTTS } = require("../ipc-handlers/tts");
  registerTTSHandlers({ loadConfig });

  // ─── Memory/Session/Chat (extracted Wave 3) ────
  const { registerMemorySessionHandlers } = require("../ipc/memory-session-handlers");
  registerMemorySessionHandlers(ipcMain, {
    loadMemory,
    searchMemory,
    memorySystem: getMemorySystem(),
    getSessionManager: () => getSessionManager(),
    getPath,
    dataDir: getDataDir(),
    DATA_DIR: getDataDir(),
    getChatroomRelay: () => getChatroomRelay(),
    app,
    fs,
    path,
    log: {
      info: (...a) => logger.debug(...a),
      error: (...a) => console.error(...a),
      warn: (...a) => console.warn(...a),
    },
    dialog: require("electron").dialog,
    mainWindow: () => getMainWindow(),
  });
  return { aw };
}

module.exports = { registerQaZone };
