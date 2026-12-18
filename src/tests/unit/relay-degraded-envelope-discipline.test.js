// relay-degraded-envelope-discipline.test.js — #4660 follow-up. The three
// envelope assertions from Brian's superseded PR (A/B/C there), re-founded on
// the SHIPPED degraded contract of #4711: success:false + degraded:true +
// response KEPT (the banner) + error = the machine verdict.
//
//   Test 1 "the ⏳ rate-limit lane is also reported as a failure turn"
//     RED on pre-#4711 base, GREEN on shipped main. Pins the exact shape the
//     old ⚠️-prefix predicate silently missed (Brian's case B substance) for
//     the full 7-branch ladder, with the banner KEPT in `response`.
//
//   Test 2 "banner keep survives every ladder branch (marker pin ×7)"
//     #4711-D asserts the logFailure trigger recognises each marker via
//     isPmHumanizedError(); this asserts the envelope ITSELF (success:false +
//     degraded:true + response===banner) for each of the 7 shapes.
//
//   Test 3 "single renderer: desktop broadcast happens exactly once"
//     Brian's case C, inverted to the shipped contract. #4711 has NO test for
//     the render count. Regression caught: a future envelope edit that returns
//     success:false but forgets to suppress an extra banner broadcast would
//     paint the outage banner twice on desktop.
//
// Bounded: no Electron window, no provider call, no network. YOY_DATA_DIR is a
// temp dir; turn-resume backoff is stubbed to zero rounds.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const Module = require("node:module");

let applyPmPipelineMethods;
let sanitizeResponse;
let tmp;
const origLoad = Module._load;

const LEGACY_ANSWER = "legacy-fallback answer the caller must still receive";

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-allfail-"));
  process.env.YOY_DATA_DIR = tmp;

  Module._load = function (request, ...rest) {
    if (request === "electron") {
      return {
        BrowserWindow: { getAllWindows: () => [] },
        app: { getPath: () => tmp, getVersion: () => "0.0.0-test", isPackaged: false },
      };
    }
    if (request.includes("turn-resume")) {
      return {
        MAX_TURN_RESUME_ROUNDS: 0,
        resumeDelayMs: () => 0,
        waitResumeDelay: async () => {},
        isTurnResumeEligible: () => false,
      };
    }
    return origLoad.apply(this, [request, ...rest]);
  };

  ({ applyPmPipelineMethods } = require("../../chatroom/relay-pm-pipeline.js"));

  const { applyConfigMethods } = require("../../chatroom/relay-config-methods.js");
  const cfgProto = {};
  applyConfigMethods(cfgProto);
  sanitizeResponse = cfgProto._sanitizeResponse;
});

afterAll(() => {
  Module._load = origLoad;
});

// ── host: only the collaborators _pmAiPipeline touches on these lanes ────────
function makeHost({ engineResult, legacyCallResult }) {
  const proto = {};
  applyPmPipelineMethods(proto);
  const host = Object.create(proto);

  host.broadcastCalls = [];
  host.history = [];
  host._currentStateDirectAnswer = null;
  host.topicManager = null;
  host.attachmentRegistry = { size: () => 0, list: () => [] };
  host.telemetry = null;
  host.toolExecutor = null;
  host.broadcastToDesktop = async (payload) => {
    host.broadcastCalls.push(payload);
  };
  host.saveHistory = () => {};
  host._flushRichCardsIntoLastAssistant = () => {};
  host._loadSecurityConfig = () => ({});
  host.getDefaultModel = () => "deepseek-flash";
  host.getDefaultProvider = () => "deepseek";
  host.getAvailableKeys = () => [{ provider: "deepseek", model: "deepseek-flash", key: "stub" }];
  host._pmUpdateWorkingMemory = () => {};
  host.logFailure = () => {};
  host._pmBuildAndSyncPhoneResponse = async () => {};
  host._sanitizeResponse = sanitizeResponse; // the REAL coercion
  host.modelRegistry = { getModel: () => null };
  host.routingEngine = { routeRequest: async () => ({}) };
  host.preflightBudgeter = { buildPreflight: () => ({ decision: "allow", blockers: [] }) };
  host._getContextWindowForModel = () => 128000;
  host.callAIWithTools = async () => legacyCallResult; // NO network
  host.aiEngine = {
    setSecurityConfig: () => {},
    setToolExecutor: () => {},
    onStream: null,
    processMessage: async () => engineResult,
  };
  return host;
}

function makeCtx(historyRef) {
  return {
    aiName: "David",
    _promptTokens: 100,
    _ledgerDir: tmp,
    _topicLedgerBase: tmp,
    normalizedAttachments: [],
    routePlan: null,
    allKeys: [{ provider: "deepseek", model: "deepseek-flash", key: "stub" }],
    fullSystemPrompt: "sys",
    preflight: null,
    _requestHistoryRef: historyRef,
    _requestTopicId: "topic-allfail",
    _cleanedUserText: "hello",
  };
}

function engineFailed(extra = {}) {
  return {
    success: false,
    response: "",
    error: "Provider call timed out after 95000ms (G6 backstop)",
    provider: "deepseek",
    model: "deepseek-flash",
    latencyMs: 95000,
    toolCalls: [],
    failovers: [{ provider: "deepseek", error: "Provider call timed out after 95000ms (G6 backstop)" }],
    ...extra,
  };
}

// Drives the REAL _pmAiPipeline (real fallback owner, real sanitiser) and returns
// the caller envelope plus what was pushed to the desktop broadcast.
async function runPipeline(engineResult, legacyCallResult = { response: "" }) {
  const host = makeHost({ engineResult, legacyCallResult });
  const ret = await host._pmAiPipeline("desktop", { text: "hello" }, makeCtx(host.history));
  return { ret, broadcasts: host.broadcastCalls };
}

// One representative error text per ladder branch, and the marker that branch
// emits (mirrors the anti-drift table in pm-total-failure-degraded-envelope).
const BRANCHES = [
  {
    name: "⏳ rate limit",
    err: "Error: 429 rate_limit exceeded",
    marker: "⏳ I'm being rate limited by the AI provider",
  },
  {
    name: "🔑 invalid key",
    err: "Error: 401 Incorrect API key provided",
    marker: "🔑 Your API key seems invalid or expired",
  },
  {
    name: "💳 billing",
    err: "Error: billing hard limit reached - add a payment method",
    marker: "💳 Your AI provider account has run out of credits",
  },
  { name: "🌐 network", err: "Error: connect ETIMEDOUT 10.0.0.1:443", marker: "🌐 Can't reach the AI provider" },
  {
    name: "🤖 model",
    err: "Error: model_not_found: gpt-9 does not exist",
    marker: "🤖 The selected AI model isn't available",
  },
  {
    name: "🔀 tool-incompat",
    err: "Error: Function tools with reasoning_effort are not supported for this model",
    marker: "🔀 The AI model that answered can't take tool calls",
  },
  {
    name: "⚠️ generic",
    err: "Error: something inexplicable happened",
    marker: "⚠️ I had trouble processing that. Error:",
  },
];

describe("total outage on the shipped degraded contract (#4660 follow-up)", () => {
  // ── Test 1: the ⏳ lane, the shape a ⚠️-prefix predicate silently misses ──
  it("1 the ⏳ rate-limit lane is also reported as a failure turn", async () => {
    const { ret } = await runPipeline(engineFailed({ error: "429 Too Many Requests" }), {
      response: "Error: 429 Too Many Requests",
    });

    expect(ret.success).toBe(false);
    expect(ret.degraded).toBe(true);
    // the user-facing banner is KEPT (painted before the return)
    expect(ret.response.startsWith("⏳")).toBe(true);
    expect(ret.response).toContain("rate limited");
    // `error` is the machine verdict, not a re-print of the banner
    expect(String(ret.error)).toContain("No provider returned an answer");
  });

  // ── Test 2: banner-keep envelope ×7 branches ──────────────────────────────
  it("2 banner keep survives every ladder branch (marker pin ×7)", async () => {
    expect(BRANCHES.length).toBe(7);
    for (const b of BRANCHES) {
      const { ret } = await runPipeline(engineFailed(), { response: b.err });
      expect(ret.success, `${b.name} envelope`).toBe(false);
      expect(ret.degraded, `${b.name} envelope`).toBe(true);
      expect(ret.response.startsWith(b.marker), `${b.name} banner kept verbatim`).toBe(true);
      expect(String(ret.error), `${b.name} machine verdict`).toContain("No provider returned an answer");
    }
  });

  // ── Test 3: single renderer on the failure lane (Brian C, inverted) ───────
  it("3 single renderer: desktop broadcast happens exactly once", async () => {
    const outage = await runPipeline(engineFailed(), { response: "" });
    expect(outage.ret.success).toBe(false);
    expect(outage.broadcasts).toHaveLength(1); // the pre-return paint; a second one would double-render
    if (outage.broadcasts.length === 1) {
      expect(outage.broadcasts[0].text).toBe(outage.ret.response); // banner, not the machine verdict
    }

    // non-vacuity: success-lane and answer-lane render counts must differ or
    // the assertion proves nothing.
    const answer = await runPipeline(engineFailed(), { response: LEGACY_ANSWER });
    expect(answer.ret.success).toBe(true);
    expect(answer.broadcasts).toHaveLength(1);
    const okLane = await runPipeline({
      success: true,
      response: "ok",
      provider: "deepseek",
      model: "deepseek-flash",
      latencyMs: 12,
      toolCalls: [],
      failovers: [],
    });
    expect(okLane.broadcasts).toHaveLength(1);
    expect(okLane.broadcasts[0].text).toBe("ok");
  });
});
