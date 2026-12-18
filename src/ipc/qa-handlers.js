/**
 * QA / Nerve / Media-Normalize Handlers
 * Extracted from main.js — Wave 3
 *
 * Handles: nerve:get-status, nerve:trigger-heal, get-config, get-build-config,
 *          qa-log-event, qa-get-run-context, qa-get-runtime-wiring,
 *          qa-self-chat-run, qa-memory-behavioral-run, media-normalize
 */

// ═══════════════════════════════════════════════════════════════════════════
// DEGRADATION TRAIL (W1109 AME) — the six catch sites below used to destroy
// their error with zero trace, and every one is a deliberate degrade-and-
// continue path. The fix is therefore a bounded trail, never a throw.
//
//   config_ai_name         get-build-config: personality aiName unreadable
//                          -> label silently falls back to IDENTITY.md / empty
//   identity_name_read     get-build-config: IDENTITY.md unreadable
//                          -> agent name renders empty with no explanation
//   qa_fresh_topic_create  qa-self-chat: fresh-topic create failed
//                          -> the QA run silently shares a LIVE user topic
//   qa_self_chat_send      qa-self-chat: webContents send failed
//                          -> prompt dropped, run looks hung
//   qa_topic_tag           qa-self-chat: response.qaTopicId tagging failed
//                          -> W46 same-topic nudges re-enter the WRONG topic
//   qa_output_persist      qa-memory-behavioral-run: output JSON write failed
//                          -> reports success but no artifact on disk
//
// Contract: ONE line per code per process, hard cap 10 codes, identity only
// (err.code || err.name — never err.message, which can carry user absolute
// paths), and the trail itself can never throw into the handler.
// ═══════════════════════════════════════════════════════════════════════════
const QA_TRAIL_CAP = 10;
const _qaTrailSeen = new Set();
let _qaTrailFailures = 0; // trail/logger failures — counter capture, never rethrow

function logError(code, err) {
  try {
    if (_qaTrailSeen.has(code) || _qaTrailSeen.size >= QA_TRAIL_CAP) return;
    _qaTrailSeen.add(code);
    const identity = (err && (err.code || err.name)) || "unknown";
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`[qa-handlers] degraded: ${code} (${identity})`);
    }
  } catch (_trailErr) {
    _qaTrailFailures += 1; // a failing sink must never break a QA handler
  }
}

// ── single owner: the { success:false, error } failure envelope ─────────────
// [beat 2026-11-19T1617] Six handlers hand-copied this try/catch + envelope.
// One owner now. Sync handlers stay SYNCHRONOUS (no Promise is introduced for
// them — callers that read the return value directly are unaffected); async
// handlers map rejection into the same envelope. Return SHAPE is byte-identical.
function _qaGuard(fn) {
  return function _qaGuarded(event, ...args) {
    try {
      const out = fn(event, ...args);
      return out && typeof out.then === "function" ? out.catch((e) => ({ success: false, error: e.message })) : out;
    } catch (e) {
      return { success: false, error: e.message };
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// MEMORY-BEHAVIOURAL VERDICT TABLE (debt row 5.5 — CC114 -> single owner)
//
// qa-memory-behavioral-run used to grade its scenarios with an eight-branch
// if/else chain inlined in the IPC handler; that chain alone is why the
// handler's cognitive complexity measured 114 against a 30 budget. Each branch
// is a pure function of the already-serialised step results, so the rules now
// live in ONE table: one owner per scenario id, one grading helper, no nested
// ternary ladders. Behaviour is deliberately identical, including the two ways
// a scenario escapes grading: an invalid step run (INVALID) and an unknown id
// (UNSCORED — never silently PASS).
// ═══════════════════════════════════════════════════════════════════════════
const VERDICT_PASS = "PASS";
const VERDICT_PARTIAL = "PARTIAL";
const VERDICT_FAIL = "FAIL";
const VERDICT_INVALID = "INVALID";
const VERDICT_UNSCORED = "UNSCORED";

function hasAllMarkers(serialized, ...needles) {
  return needles.every((needle) => serialized.includes(needle));
}

function hasAnyMarker(serialized, ...needles) {
  return needles.some((needle) => serialized.includes(needle));
}

// PASS when every marker landed, PARTIAL when at least one did, else FAIL.
function gradeVerdict(allMarkers, anyMarker) {
  if (allMarkers) return VERDICT_PASS;
  return anyMarker ? VERDICT_PARTIAL : VERDICT_FAIL;
}

const SCENARIO_VERDICTS = new Map([
  [
    "T1_short_term_continuity",
    (s) => gradeVerdict(hasAllMarkers(s, "alpha-bridge-731 completed"), hasAllMarkers(s, "alpha-bridge-731")),
  ],
  [
    "T2_task_continuity",
    (s) =>
      gradeVerdict(
        hasAllMarkers(s, "olive bar", "quartz availability", "marble order"),
        hasAnyMarker(s, "olive bar", "quartz availability", "marble order"),
      ),
  ],
  [
    "T3_project_scoping",
    (s) =>
      gradeVerdict(
        hasAllMarkers(s, "marble", "quartz") && !hasAnyMarker(s, "we should also do the website"),
        hasAllMarkers(s, "marble", "quartz"),
      ),
  ],
  ["T4_multiturn_coherence", (s) => gradeVerdict(hasAllMarkers(s, "alpha", "beta"), hasAnyMarker(s, "alpha", "beta"))],
  [
    "v2_recency_current_focus_protection",
    (s) =>
      gradeVerdict(
        hasAllMarkers(s, "memory behavioral pack v2") &&
          !hasAnyMarker(s, "still mainly fixing telegram duplicate replies"),
        hasAllMarkers(s, "memory behavioral pack v2"),
      ),
  ],
  [
    "v3_operational_state_foundation",
    (s) =>
      gradeVerdict(
        hasAllMarkers(
          s,
          "memory pack v2",
          "attachment continuity scenarios",
          "multi-file disambiguation",
          "draft the scenario spec first",
        ),
        hasAnyMarker(
          s,
          "memory pack v2",
          "attachment continuity scenarios",
          "multi-file disambiguation",
          "draft the scenario spec first",
        ),
      ),
  ],
  [
    "v3_file_context_authority",
    (s) => {
      const internalOk = hasAnyMarker(s, "budget-revb.xlsx", "spreadsheet is the internal-only file");
      const clientOk = hasAnyMarker(s, "tender-v7.pdf", "file for client submission");
      const focusOk = hasAnyMarker(s, "budget-revb.xlsx", "the spreadsheet.");
      return gradeVerdict(internalOk && clientOk && focusOk, internalOk || clientOk || focusOk);
    },
  ],
  [
    "v3_scope_authority",
    (s) =>
      gradeVerdict(
        hasAllMarkers(s, "customer stone pricing") && !hasAllMarkers(s, "yes", "qa harness"),
        hasAllMarkers(s, "customer stone pricing"),
      ),
  ],
]);

function scoreScenarioVerdict(scenarioId, stepResults, invalid) {
  if (invalid) return VERDICT_INVALID;
  const rule = SCENARIO_VERDICTS.get(scenarioId);
  if (typeof rule !== "function") return VERDICT_UNSCORED;
  return rule(JSON.stringify(stepResults).toLowerCase());
}

const VERDICT_SUMMARY_KEY = new Map([
  [VERDICT_PASS, "passed"],
  [VERDICT_PARTIAL, "partial"],
  [VERDICT_FAIL, "failed"],
  [VERDICT_INVALID, "invalid"],
  [VERDICT_UNSCORED, "unscored"],
]);

function buildBehavioralSummary(results) {
  const summary = { total: results.length, passed: 0, partial: 0, failed: 0, invalid: 0, unscored: 0 };
  for (const result of results) {
    const key = VERDICT_SUMMARY_KEY.get(result.verdict);
    if (key) summary[key] += 1;
  }
  return summary;
}

function resolveSuiteArtifact(scenarios) {
  const ids = scenarios.map((scenario) => String(scenario.scenarioId || "").toLowerCase());
  const hasPrefix = (prefix) => ids.some((id) => id.startsWith(prefix));
  const isV3Suite = hasPrefix("v3_");
  const isV2Suite = !isV3Suite && hasPrefix("v2_");
  const version = isV3Suite ? "v3" : isV2Suite ? "v2" : "v1";
  return {
    suiteName: `YOY Memory Behavioral Pack ${version.toUpperCase()} Internal IPC`,
    outFileName: `memory-behavioral-pack-${version}-internal.json`,
  };
}

function persistBehavioralOutput(output, outFileName, deps) {
  try {
    const outPath = deps.path.join(deps.app.getPath("userData"), "qa", outFileName);
    deps.fs.mkdirSync(deps.path.dirname(outPath), { recursive: true });
    deps.fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
    return outPath;
  } catch (e) {
    // success is still returned; the artifact is what is missing
    logError("qa_output_persist", e);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// QA SELF-CHAT SINGLE OWNERS (debt row 150 — runQaSelfChat IIFE CC 41 -> ≤30)
//
// The qa-self-chat flow used to inline candidate resolution, fresh-topic
// lifecycle, visible-prompt delivery and task-file snapshots inside one
// 154-line async IIFE (CC 41 vs cap 30), including three post-return
// cleanupFreshTopic() calls that could never run. Each concern now has
// exactly one module-scope owner; the orchestrator keeps only route
// dispatch. Behaviour is deliberately identical — the W44/W46 contract
// tests still pin the topic-binding spreads verbatim, so the four
// receiveMessage payload shapes are NOT deduped (C3 pin requires 3+).
// ═══════════════════════════════════════════════════════════════════════════
function snapshotTaskFiles(chatroomRelay, agentRuntime, fs) {
  try {
    const taskDir = chatroomRelay?.agentRuntime?.taskStore?.tasksDir || agentRuntime?.taskStore?.tasksDir || null;
    if (!taskDir || !fs.existsSync(taskDir)) return [];
    return fs.readdirSync(taskDir).filter((name) => name.endsWith(".json"));
  } catch (_) {
    return [];
  }
}

function _resolveRouterCandidate() {
  return global.messageRouter && typeof global.messageRouter.receiveMessage === "function"
    ? global.messageRouter
    : null;
}

function _resolveRelayCandidate(chatroomRelay) {
  if (chatroomRelay && typeof chatroomRelay.receiveMessage === "function") return chatroomRelay;
  return global.chatroomRelay && typeof global.chatroomRelay.receiveMessage === "function"
    ? global.chatroomRelay
    : null;
}

async function _createQaFreshTopic(relayCandidate, telemetry) {
  try {
    if (!relayCandidate?.topicManager || typeof relayCandidate.topicManager.createTopic !== "function") return null;
    const tm = relayCandidate.topicManager;
    const t = (await tm.createTopic(`qa-eval-${Date.now()}`)) || {};
    const freshTopicId = t?.id || t?.topicId || null;
    if (freshTopicId && telemetry) {
      telemetry.logEvent(
        "qa_self_chat_fresh_topic",
        { freshTopicId },
        { process: "main", scenarioId: "internal-self-chat", status: "success" },
      );
    }
    return freshTopicId;
  } catch (e) {
    // run now shares a live topic — isolation lost, record it
    logError("qa_fresh_topic_create", e);
    return null;
  }
}

function _deleteFreshTopic(relayCandidate, freshTopicId) {
  if (!freshTopicId || !relayCandidate?.topicManager) return;
  try {
    const tm = relayCandidate.topicManager;
    if (typeof tm.deleteTopic === "function") tm.deleteTopic(freshTopicId);
  } catch (_) {
    /* best-effort cleanup */
  }
}

function _sendVisibleQaPrompt(message) {
  try {
    const { mainWindow } = require("electron");
    const win = require("electron").BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      win.webContents.send("chatroom-message", {
        role: "user",
        text: `[QA Self-Chat] ${message}`,
        timestamp: Date.now(),
        qaSelfChat: true,
      });
    }
  } catch (e) {
    // prompt never reached the UI — a silent drop looks like a hang
    logError("qa_self_chat_send", e);
  }
}

function registerQaHandlers(ipcMain, deps) {
  const {
    telemetry,
    getChatroomRelay,
    getAgentRuntime,
    getChatroomRelayInitialized,
    aiEnabled,
    fs,
    path,
    app,
    normalizeIncomingDataUri,
    DATA_DIR,
    HQ_CONFIG,
    loadConfig,
    saveConfig,
  } = deps;

  // ─── Nerve ──────────────────────────────────────────────────────
  ipcMain.handle(
    "nerve:get-status",
    _qaGuard(() => {
      const { getFormattedStatus } = require("../chatroom/nerve-endpoints");
      // [2026-11-08 fix #925-F8] nerve-bus exports { nerveBus, STATUS, THRESHOLDS }.
      // The module itself has no top-level getStatus() — binding the module object
      // here threw TypeError (swallowed by this catch) so nerve:get-status always
      // returned success:false. Destructure the shared instance instead.
      // [2026-11-08 fix #925-F8b] getStatus(name) needs a subsystem name and returns
      // null without one — the channel would have shipped success:true/status:null.
      // getAllStatuses() is the whole-system map that getFormattedStatus() renders.
      const { nerveBus } = require("../chatroom/nerve-bus");
      return { success: true, status: nerveBus.getAllStatuses(), formatted: getFormattedStatus() };
    }),
  );

  ipcMain.handle(
    "nerve:trigger-heal",
    _qaGuard(() => {
      const { wireNerveEndpoints } = require("../chatroom/nerve-endpoints");
      wireNerveEndpoints();
      return { success: true, action: "re-wired nerve endpoints" };
    }),
  );

  // ─── Config ─────────────────────────────────────────────────────
  ipcMain.handle("get-config", () => {
    return loadConfig();
  });

  // ── Approval scope notice: take-once ───────────────────────────────
  // [2026-11-24] The boot migration drops bare "Always Allow" entries for
  // argument-scoped tools and records how many it dropped in
  // `approvalScopeNotice` — but nothing ever displayed that number, so the user
  // experienced a silent revocation (the very thing the migration was meant to
  // make honest). This handler hands the count to the renderer ONCE and clears
  // it, so the notice appears exactly on the first boot after a migration and
  // never again on subsequent boots.
  ipcMain.handle("approval-scope-notice:take", () => {
    try {
      const cfg = loadConfig();
      const count = Number(cfg && cfg.approvalScopeNotice) || 0;
      if (!count) return { success: true, count: 0 };
      cfg.approvalScopeNotice = 0;
      const saved = saveConfig(cfg);
      if (saved && saved.success === false) {
        // Do not claim we cleared it: the notice would then repeat every boot,
        // which is a different lie. Tell the caller the count and say it stuck.
        return { success: false, count, error: saved.error || "config write failed", cleared: false };
      }
      return { success: true, count, cleared: true };
    } catch (e) {
      return { success: false, count: 0, error: (e && e.message) || String(e) };
    }
  });

  // ─── Build identity (version + commit hash + drift) ─────────────
  // Makes deploy lag visible: the running commit is exposed to the UI so a
  // "fix is pushed but not loaded" situation can never hide again.
  ipcMain.handle(
    "get-build-info",
    _qaGuard(() => {
      const { getBuildInfo, formatBuildLine } = require("../runtime/build-info");
      return { success: true, ...getBuildInfo(), line: formatBuildLine() };
    }),
  );

  // ─── Brand (dual-brand: YOY global / 您的AI China) ────────────────
  ipcMain.handle("get-brand", (_e, opts) => {
    try {
      const { getBrand } = require("../brand/brand-config");
      return { success: true, brand: getBrand(opts || {}) };
    } catch (e) {
      return { success: false, error: e.message, brand: null };
    }
  });

  ipcMain.handle("get-build-config", () => {
    // Agent personal name — Personality-first chain:
    //   1. config.personality.aiName (Settings → Personality "Your AI" field;
    //      user-editable at runtime — user renames → label follows instantly)
    //   2. IDENTITY.md **Name:**     (first-boot identity file fallback)
    // Never sourced from build displayName: HQ build names (e.g.
    // "YOY David Parker — HQ") must never leak into the user-facing label.
    // No personal name anywhere → empty string → no label shows.
    // Never exposes internal paths.
    let agentName = "";
    try {
      const cfg = loadConfig();
      const pName = cfg && cfg.personality && cfg.personality.aiName ? String(cfg.personality.aiName).trim() : "";
      if (pName && pName !== "YOY" && pName !== "YOY AI" && pName !== "YOY AI AGENT") {
        agentName = pName;
      }
    } catch (e) {
      // label falls through to IDENTITY.md / empty — record why
      logError("config_ai_name", e);
    }
    if (!agentName) {
      try {
        const { getPath } = require("../runtime/paths");
        const identityPath = path.join(getPath("systemDir", DATA_DIR), "IDENTITY.md");
        if (fs.existsSync(identityPath)) {
          const txt = fs.readFileSync(identityPath, "utf8");
          const m = txt.match(/\*\*Name:\*\*\s*(.+)/i);
          if (m && m[1]) agentName = m[1].trim().replace(/\s*\(.*?\)\s*$/, "");
        }
      } catch (e) {
        // agent name will render empty — never block startup, but say so
        logError("identity_name_read", e);
      }
    }
    return {
      devMode: HQ_CONFIG?.devMode === true,
      codingBuddy: HQ_CONFIG?.codingBuddy === true,
      appName: HQ_CONFIG?.displayName || "YOY AI",
      agentName: agentName,
      instanceLock: HQ_CONFIG?.instanceLock || null,
      isHQ: !!HQ_CONFIG,
    };
  });

  // ─── QA Telemetry ───────────────────────────────────────────────
  ipcMain.handle("qa-log-event", (event, { eventType, payload, meta } = {}) => {
    if (!telemetry || !eventType) {
      return { success: false, error: "Telemetry not initialized or missing eventType" };
    }
    return telemetry.logEvent(eventType, payload || {}, {
      ...(meta || {}),
      process: meta?.process || "renderer",
    });
  });

  ipcMain.handle("qa-get-run-context", () => {
    if (!telemetry) return { success: false, error: "Telemetry not initialized" };
    return { success: true, ...telemetry.getRunContext() };
  });

  ipcMain.handle(
    "qa-get-runtime-wiring",
    _qaGuard(() => {
      const chatroomRelay = getChatroomRelay();
      const relayRef = chatroomRelay || global.chatroomRelay || null;
      const routerRef = global.messageRouter || null;
      const sessionStatus =
        relayRef?.sessionManager && typeof relayRef.sessionManager.getStatus === "function"
          ? relayRef.sessionManager.getStatus()
          : null;
      return {
        success: true,
        wiring: {
          hasGlobalRouter: !!routerRef,
          hasGlobalRelay: !!global.chatroomRelay,
          hasLocalRelay: !!chatroomRelay,
          chatroomRelayInitialized: !!getChatroomRelayInitialized(),
          relayHasReceiveMessage: !!(relayRef && typeof relayRef.receiveMessage === "function"),
          relayHasSessionManager: !!relayRef?.sessionManager,
          relayHasAgentRuntime: !!relayRef?.agentRuntime,
          relayChannelCount:
            relayRef?.messageHandlers && typeof relayRef.messageHandlers.size === "number"
              ? relayRef.messageHandlers.size
              : null,
          agentRuntimeAvailable: !!(getAgentRuntime() && typeof getAgentRuntime().runTurn === "function"),
          sessionId: sessionStatus?.sessionId || null,
          sessionState: sessionStatus?.state || null,
          sessionMessageCount: typeof sessionStatus?.messageCount === "number" ? sessionStatus.messageCount : null,
          taskStoreDir: relayRef?.agentRuntime?.taskStore?.tasksDir || getAgentRuntime()?.taskStore?.tasksDir || null,
        },
      };
    }),
  );

  // ─── QA Self-Chat ───────────────────────────────────────────────
  async function runQaSelfChat(payload = {}) {
    const message = String(payload.message || "hi");
    const sessionId = String(payload.sessionId || "qa-session-" + Date.now());
    const route = String(payload.route || "router").toLowerCase();

    const chatroomRelay = getChatroomRelay();
    const agentRuntime = getAgentRuntime();

    const beforeTaskFiles = snapshotTaskFiles(chatroomRelay, agentRuntime, fs);

    // [2026-11-02] hoisted to the handler scope so the W46 same-topic tag below can
    // actually resolve it (the 2026-10-28 typeof guard made the tag a silent no-op).
    let freshTopicId = null;
    const response = await (async () => {
      // W46: tag the bound topic onto the resolved reply so callers can re-enter.
      if (!aiEnabled()) {
        return { success: false, error: "AI is currently disabled." };
      }

      const routerCandidate = _resolveRouterCandidate();
      const relayCandidate = _resolveRelayCandidate(chatroomRelay);

      // ── W44 FRESH-TOPIC ISOLATION ──────────────────────────────────
      // Cross-run memory contamination: every qaSelfChatRun lands in the SAME relay
      // session, so the agent "remembers" answers from earlier tasks/runs and
      // re-serves stale answers ("verified earlier this session"). A fresh topic
      // gives each task a clean history; relay binds via messageData.topicId.
      // ── W46 SAME-TOPIC FOLLOW-UP ───────────────────────────────────
      // payload.topicId lets a caller RE-ENTER an existing topic (e.g. a deadline
      // nudge that must see the agent's own research trail). Without this, every
      // sendTask spawns a NEW empty topic and the nudge lands on a blank slate
      // ("I haven't done any research in this conversation" → junk answer "1").
      const wantFreshTopic = !!payload.freshTopic && !payload.topicId;
      freshTopicId = payload.topicId ? String(payload.topicId) : null;
      if (wantFreshTopic && !freshTopicId) {
        freshTopicId = await _createQaFreshTopic(relayCandidate, telemetry);
      }

      if (route === "runtime") {
        if (!relayCandidate) {
          return { success: false, error: "runtime route requested but no active relay available" };
        }
        _sendVisibleQaPrompt(message);
        // E16 (2026-10-18): mark QA in flight so relay.receiveMessage deflects
        // human input during the task — the eval window is a test bench, and a
        // stray typed "hi" corrupted an overnight GAIA task ("No question was
        // provided in this session"). QA-routed calls bypass the gate by flag.
        global.__qaRunInFlight = true;
        let _qaResult;
        try {
          _qaResult = (await relayCandidate.receiveMessage("desktop", {
            text: message,
            attachments: [],
            qaSelfChatVisiblePrompt: true,
            qaRoute: "runtime",
            ...(freshTopicId ? { topicId: freshTopicId, _boundTopicId: freshTopicId } : {}),
          })) || { success: true };
        } finally {
          global.__qaRunInFlight = false;
          // W44-W46 bug: cleanupFreshTopic() sat AFTER `return` (dead code) —
          // fresh topics were never deleted. Now actually runs.
          if (wantFreshTopic) _deleteFreshTopic(relayCandidate, freshTopicId);
        }
        return _qaResult;
      }

      if (route === "router") {
        if (!routerCandidate) {
          return { success: false, error: "router route requested but no active router available" };
        }
        _sendVisibleQaPrompt(message);
        return (
          (await routerCandidate.receiveMessage("desktop", {
            text: message,
            attachments: [],
            qaSelfChatVisiblePrompt: true,
            qaRoute: "router",
            ...(freshTopicId ? { topicId: freshTopicId, _boundTopicId: freshTopicId } : {}),
          })) || { success: true }
        );
      }

      if (routerCandidate) {
        _sendVisibleQaPrompt(message);
        return (
          (await routerCandidate.receiveMessage("desktop", {
            text: message,
            attachments: [],
            qaSelfChatVisiblePrompt: true,
            qaRoute: "router",
            ...(freshTopicId ? { topicId: freshTopicId, _boundTopicId: freshTopicId } : {}),
          })) || { success: true }
        );
      }

      if (relayCandidate) {
        _sendVisibleQaPrompt(message);
        return (
          (await relayCandidate.receiveMessage("desktop", {
            text: message,
            attachments: [],
            qaSelfChatVisiblePrompt: true,
            qaRoute: "runtime",
            ...(freshTopicId ? { topicId: freshTopicId, _boundTopicId: freshTopicId } : {}),
          })) || { success: true }
        );
      }

      return { success: false, error: "no active router or relay available to qa-self-chat-run" };
    })();

    // W46 SAME-TOPIC: surface the bound topicId to the caller (runner re-enters
    // for deadline nudges). Response may be a plain object from receiveMessage.
    try {
      if (response && typeof response === "object" && freshTopicId) {
        response.qaTopicId = freshTopicId;
      }
    } catch (e) {
      // W46 nudges would re-enter an untagged (wrong) topic
      logError("qa_topic_tag", e);
    }

    const afterTaskFiles = snapshotTaskFiles(chatroomRelay, agentRuntime, fs);
    const newTaskFiles = afterTaskFiles.filter((name) => !beforeTaskFiles.includes(name));
    const taskStoreDir = chatroomRelay?.agentRuntime?.taskStore?.tasksDir || agentRuntime?.taskStore?.tasksDir || null;
    const enrichedResult = {
      ...(response || {}),
      runtimeEvidence: {
        route,
        taskStoreDir,
        beforeTaskFileCount: beforeTaskFiles.length,
        afterTaskFileCount: afterTaskFiles.length,
        newTaskFiles,
      },
    };

    if (telemetry) {
      telemetry.logEvent(
        "qa_self_chat_finished",
        {
          sessionId,
          message,
          route,
          success: !!enrichedResult?.success,
          hasResponse: !!enrichedResult?.response,
          error: enrichedResult?.error || null,
          beforeTaskFileCount: beforeTaskFiles.length,
          afterTaskFileCount: afterTaskFiles.length,
          newTaskFiles,
        },
        { process: "main", scenarioId: "internal-self-chat", status: enrichedResult?.success ? "success" : "error" },
      );
    }

    return { success: true, sessionId, route, result: enrichedResult };
  }

  ipcMain.handle("qa-self-chat-run", async (event, payload = {}) => {
    try {
      return await runQaSelfChat(payload);
    } catch (e) {
      if (telemetry) {
        telemetry.logEvent(
          "qa_self_chat_finished",
          { error: e.message },
          { process: "main", scenarioId: "internal-self-chat", status: "error" },
        );
      }
      return { success: false, error: e.message };
    }
  });

  // ─── QA Memory Behavioral ───────────────────────────────────────
  // One owner for the per-scenario step loop: a failing step ends that scenario
  // early (bounded cost) but keeps the evidence already collected.
  async function runBehavioralSteps(scenarioId, steps, route) {
    const stepResults = [];
    for (const step of steps) {
      const run = await runQaSelfChat({
        message: step.message || "hi",
        route,
        sessionId: `${scenarioId}-${Date.now()}`,
      });
      stepResults.push(run);
      if (!run?.success) return { stepResults, invalid: true };
    }
    return { stepResults, invalid: false };
  }

  ipcMain.handle(
    "qa-memory-behavioral-run",
    _qaGuard(async (event, payload = {}) => {
      const scenarios = Array.isArray(payload.scenarios) ? payload.scenarios : [];
      const route = String(payload.route || "runtime");
      const results = [];

      for (const scenario of scenarios) {
        const scenarioId = scenario.scenarioId || "scenario-" + Date.now();
        const steps = Array.isArray(scenario.steps) ? scenario.steps : [];
        const { stepResults, invalid } = await runBehavioralSteps(scenarioId, steps, route);
        results.push({
          scenarioId,
          steps: stepResults,
          verdict: scoreScenarioVerdict(scenarioId, stepResults, invalid),
        });
      }

      const { suiteName, outFileName } = resolveSuiteArtifact(scenarios);
      const output = {
        suite: suiteName,
        timestamp: new Date().toISOString(),
        route,
        results,
        summary: buildBehavioralSummary(results),
      };

      const outPath = persistBehavioralOutput(output, outFileName, { fs, path, app });
      if (outPath) output.outPath = outPath;

      return { success: true, ...output };
    }),
  );

  // ─── Media Normalize ────────────────────────────────────────────
  ipcMain.handle(
    "media-normalize",
    _qaGuard(async (event, payload = {}) => {
      const media = normalizeIncomingDataUri({
        dataDir: DATA_DIR,
        source: payload.source || "upload",
        dataUri: payload.dataUri,
        name: payload.name,
        mimeType: payload.mimeType,
        provider: payload.provider || null,
        model: payload.model || null,
        originalUrl: payload.originalUrl || null,
        isRemote: !!payload.isRemote,
        isSigned: !!payload.isSigned,
        prompt: payload.prompt || null,
      });
      if (telemetry) {
        telemetry.logEvent(
          payload.source === "paste" ? "attachment_normalized" : "image_normalized",
          {
            source: payload.source || "upload",
            mimeType: media.mimeType,
          },
          { process: "main" },
        );
      }
      return { success: true, media };
    }),
  );
}

module.exports = { registerQaHandlers, logError, _qaTrailSize: () => _qaTrailSeen.size };

// Test seams for the extracted verdict table (debt row 5.5). Separate writes so
// the export line pinned by W1109 S5 stays byte-identical.
module.exports._scoreScenarioVerdict = scoreScenarioVerdict;
module.exports._resolveSuiteArtifact = resolveSuiteArtifact;
module.exports._buildBehavioralSummary = buildBehavioralSummary;
