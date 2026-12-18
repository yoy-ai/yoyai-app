// e302-engine-seam-ladder-gate.test.js — :302 second attempt RED-first test at the
// engine/relay seam (NOT the intake layer — #4775 already covers that band).
//
// SEAM (verdict 2026-11-29-302-seam-report.md, accepted by dispatch):
//   relay.js:524 `await this._pmFallbackFlow(...)` discards P5's return value.
//   P5's delivered-branch (relay-pm-fallback.js) is not a passive fallback: when a
//   real runtime reply exists it fans out to channels, broadcasts to desktop and
//   commitHistory-persists the reply, then RETURNS {success:true, provider:"runtime"}.
//   Every other zone in the _processMessage ladder gates on its result
//   (P4 :492 / P6-P8 :535 / P9 :570 — `if (_xResult !== undefined) return _xResult`),
//   so after P5 delivers GEN1 the ladder still falls through to P9
//   (relay-pm-pipeline.js → aiEngine.processMessage) which runs a SECOND full
//   generation of the same message: bug :302 — 2 PROMPT-ECHOes ~5-6s apart,
//   2 different replies persisted from ONE user message, zero intake-guard hits
//   (GEN2 re-enters BELOW receiveMessage).
//
// FIX under test (TDD): relay.js:524 captures the P5 result and returns it when
//   provider === "runtime" (real delivered reply), logging a guard-fire line
//   "[e302-seam-guard] ...". requiresApproval (undefined return) and the
//   provider:"error"/"none" warning lanes keep falling through to P9 unchanged.
//
// Harness: REAL ChatroomRelay ladder from relay.js (module-scope require with a
// stubbed electron), band boundaries stubbed on the instance, P9 pipeline REAL
// (applied by relay-apply-mixins) with a counting aiEngine.processMessage.
// Bounded: no network, no provider calls, no windows.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const origLoad = Module._load;

let chatroomRelay;
let logger;

beforeAll(() => {
  Module._load = function (request, ...rest) {
    if (request === "electron") {
      return {
        BrowserWindow: class BrowserWindowStub {
          static getAllWindows() {
            return [];
          }
        },
        ipcMain: { handle: () => {}, on: () => {} },
        app: { getPath: () => "/tmp", getName: () => "yoyai" },
      };
    }
    return origLoad.apply(this, [request, ...rest]);
  };
  ({ chatroomRelay } = require("../../chatroom/relay.js"));
  logger = require("../../runtime/logger");
});

afterAll(() => {
  Module._load = origLoad;
});

// GEN1 shape produced by P4 (run zone) on the live double-generation turn:
// yar.run succeeded → runtimeResult.response present → P5 delivered-branch runs.
const P4_RUNTIME_RESULT = {
  response: "GEN1-REPLY from the runtime path",
  provider: "runtime",
  model: "direct-assist",
  toolCalls: [],
  failovers: [],
  latencyMs: 12,
};

// Exact production shape of P5's delivered-branch return (relay-pm-fallback.js).
function p5DeliveredRuntime(text) {
  return {
    success: true,
    response: text,
    provider: "runtime",
    model: "direct-assist",
    latencyMs: null,
    toolCalls: [],
    failovers: [],
    runtimeTaskId: null,
  };
}

// Instance-level band stubs so the REAL _processMessage ladder runs from the
// slash gate down to P9 with only the zones under test stubbed.
function freshHost() {
  const r = chatroomRelay;
  r._processingByTopic = new Map();
  r._isProcessing = false;
  r._processingStartTime = 0;
  r._currentMessageText = "";
  r._currentMessageTopic = null;
  r.history = [];
  r._currentStateDirectAnswer = null;
  r._clearUserStopKillOnNewTurn = () => {};
  r._pmPresencePublish = async () => {};
  r._pmTopicRouting = (ctx) => {
    ctx._requestTopicId = "t-e302";
    ctx._requestHistoryRef = [];
    ctx._requestTopicContext = { id: "t-e302" };
    ctx._p3Topic = "t-e302";
  };
  r._pmUserIntake = async () => undefined; // no transport duplicate (not the seam under test)
  r._pmSlashCommandGate = async () => undefined;
  r._pmContextAutoReset = async () => {};
  r._pmHistoryIntake = (ctx) => {
    const text = String(ctx.messageData.text || "").trim();
    ctx._cleanedUserText = text;
    ctx._cleanedDisplayText = text;
    ctx.msgEntry = { role: "user", text, ts: Date.now() };
  };
  r.broadcastToDesktop = async () => {};
  r._pmFanOutUserMessage = async () => {};
  r._pmGateInterceptChain = async () => undefined;
  r._preprocessAttachments = async () => null;
  r._pmAcoContext = (ctx) => {
    ctx._yarContextPct = 0;
    ctx._yarContextTier = "full";
  };
  r.config = { apiKeys: [{ provider: "stub", model: "stub-model", key: "k" }] };
  r.smartRouter = null;
  r._loadSecurityConfig = () => ({});
  r.getDefaultModel = () => "stub-model";
  r.getDefaultProvider = () => "stub";
  r.getAvailableKeys = () => [{ provider: "stub", model: "stub-model", key: "k" }];
  r._getContextWindowForModel = () => 128000;
  r._pmUpdateWorkingMemory = () => {};
  r.logFailure = () => {};
  r._pmBuildAndSyncPhoneResponse = async () => {};
  r.saveHistory = () => {};
  r._flushRichCardsIntoLastAssistant = () => {};
  r.topicManager = null;
  r.telemetry = null;
  r.toolExecutor = null;
  r.callAIWithTools = async () => null;
  r.modelRegistry = { getModel: () => null };
  r.routingEngine = { routeRequest: async () => ({}) };
  r.preflightBudgeter = { buildPreflight: () => ({ decision: "allow", blockers: [] }) };
  return r;
}

// Counting P9 engine — the GEN2 detector.
function installCountingEngine(r) {
  const calls = { processMessage: 0, dispatch: 0, runZone: 0 };
  r.aiEngine = {
    setSecurityConfig: () => {},
    setToolExecutor: () => {},
    onStream: null,
    processMessage: async () => {
      calls.processMessage += 1;
      return {
        success: true,
        response: "GEN2-REPLY from the legacy engine",
        provider: "stub-engine",
        model: "stub-model",
        latencyMs: 5,
        toolCalls: [],
        failovers: [],
      };
    },
  };
  r._pmRunZone = async (channelName, messageData, ctx) => {
    calls.runZone += 1;
    ctx.out = { runtimeResult: P4_RUNTIME_RESULT, _yarContextPct: 0 };
    return undefined; // P4 success falls through (the live double-gen shape)
  };
  r._pmFallbackFlow = async () => undefined; // per-test override
  r._pmDispatchPipeline = async (channelName, messageData, ctx) => {
    calls.dispatch += 1;
    ctx.out = {
      aiName: "stub",
      _promptTokens: 10,
      _ledgerDir: "/tmp/e302-ledger",
      _topicLedgerBase: "/tmp/e302-ledger",
      normalizedAttachments: [],
      routePlan: {},
      allKeys: [{ provider: "stub", model: "stub-model", key: "k" }],
      fullSystemPrompt: "stub system prompt",
      preflight: { decision: "allow", blockers: [] },
    };
    return undefined;
  };
  return calls;
}

const MESSAGE = { text: "T13E seam gate probe", channel: "desktop", _boundTopicId: "t-e302" };

describe("e302 — one user message, one generation (P5-delivered must stop the ladder before P9)", () => {
  it("T1a RED: P5 runtime delivery stops the ladder — aiEngine.processMessage is NEVER called", async () => {
    const r = freshHost();
    const calls = installCountingEngine(r);
    r._pmFallbackFlow = async () => p5DeliveredRuntime("GEN1-REPLY from the runtime path");

    const result = await r._processMessage("desktop", { ...MESSAGE });

    expect(calls.processMessage).toBe(0); // RED pre-fix: GEN2 runs (count 1)
    expect(result && result.response).toBe("GEN1-REPLY from the runtime path"); // user sees GEN1, not GEN2
    expect(calls.dispatch).toBe(0); // P6-P8 unreachable after a delivered reply
  });

  it("T1b RED: the gate logs its fire line exactly once (live-proof contract)", async () => {
    const r = freshHost();
    installCountingEngine(r);
    r._pmFallbackFlow = async () => p5DeliveredRuntime("GEN1-REPLY from the runtime path");

    const infos = [];
    const origInfo = logger.info;
    logger.info = (...a) => infos.push(a.join(" "));
    try {
      await r._processMessage("desktop", { ...MESSAGE });
    } finally {
      logger.info = origInfo;
    }
    const fires = infos.filter((line) => String(line).includes("[e302-seam-guard]"));
    expect(fires.length).toBe(1); // RED pre-fix: no gate exists yet
  });

  it("T3 GREEN: P5 approval lane (undefined return) still reaches P9 — gate must not over-stop", async () => {
    const r = freshHost();
    const calls = installCountingEngine(r);
    r._pmFallbackFlow = async () => undefined; // requiresApproval lane

    await r._processMessage("desktop", { ...MESSAGE });

    expect(calls.processMessage).toBe(1); // legacy engine lane preserved
    expect(calls.dispatch).toBe(1);
  });

  it("T4 GREEN: P5 warning lane (provider error/none) still reaches P9 — unchanged behaviour", async () => {
    const r = freshHost();
    const calls = installCountingEngine(r);
    r._pmFallbackFlow = async () => ({
      success: true,
      response: "⚠️ I couldn't generate a response — both the primary and fallback AI paths failed.",
      provider: "error",
      model: "none",
      toolCalls: [],
      failovers: [],
    });

    await r._processMessage("desktop", { ...MESSAGE });

    expect(calls.processMessage).toBe(1); // P9 still retries after a warning, as today
  });

  it("T2 contract pin: P5's delivered-branch return really is provider:runtime (anti-drift)", () => {
    const src = readFileSync(resolve(import.meta.dirname, "../../chatroom/relay-pm-fallback.js"), "utf8");
    expect(src).toMatch(/return\s*\{[\s\S]{0,400}?provider:\s*"runtime"/);
    expect(src).toContain("commitHistory.call(this,");
  });
});
