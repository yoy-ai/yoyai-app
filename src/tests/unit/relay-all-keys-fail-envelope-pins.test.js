// relay-all-keys-fail-envelope-pins.test.js — pin the three strict envelope
// assertions from the #4660 REJECT verdict that main (#4711) does NOT yet pin.
//
// ROW: follow-up:pr4673-envelope-assertions (Charles, 2026-11-26).
//
// Provenance: PR #4660 was REJECTED as superseded by #4711 (ledger line 23-24).
// The core bug (all-keys-fail reporting success:true) is fixed on main, but the
// #4660 gate surfaced three envelope deltas between the PR's stricter contract
// and main's shipped envelope. Those deltas were recorded as follow-up
// candidates; this file pins them against main's ACTUAL #4711 envelope:
//
//   A error-field: on a total failure the caller MUST get a machine-readable
//     error string. #4660 demanded the humanised banner in `error`; #4711
//     deliberately keeps the banner in `response` and puts the raw provider
//     chain error in `error` ("No provider returned an answer: …").
//     This test pins #4711's design: banner in response, machine text in error.
//
//   B rate-limit banner lane: a ⏳ 429 surface is NOT a success. The PR's
//     own teeth-test proved prefix-matching ⚠️ would miss the ⏳ lane
//     (six of seven surfaces). Main pins isPmHumanizedError coverage of all 7
//     surfaces (pm-total-failure-degraded-envelope.test.js B/C), and THIS file
//     pins the pipeline-level envelope for the ⏳ lane specifically, because
//     the rate-limit ladder branch is ordered FIRST and swallows quota texts.
//
//   C single bubble, banner text: on a total failure the Desktop paint runs
//     ONCE (_pmShowOnDesktopUi, relay-pm-pipeline.js:276, BEFORE the verdict)
//     and what it paints is the humanised banner — not the machine error
//     string. That ordering is the thing worth pinning: it is what stops the
//     caller from painting a second bubble from result.error. #4660's stricter
//     "no broadcast at all on the failure lane" is resolved AGAINST — main
//     ships exactly one paint carrying ret.response.
//     Main's existing tests stub broadcastToDesktop to a no-op; THIS file
//     instruments it and asserts exactly ONE failure-lane broadcast whose text
//     IS ret.response (and exactly ONE on the engine-answer lane, as control).
//
// Bounded: no Electron windows, no provider calls, no network, no model answer
// is judged — only structure and recorded fields. Same harness idiom as
// pm-total-failure-degraded-envelope.test.js (double-apply of the real owner
// modules, Module._load electron/turn-resume stubs, YOY_DATA_DIR temp dir).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const Module = require("node:module");

let applyPmPipelineMethods;
let applyPmErrorhumanizeFamilyMethods;
let isPmHumanizedError;
let sanitizeResponse;
let tmp;
const origLoad = Module._load;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-akf-pins-"));
  process.env.YOY_DATA_DIR = tmp;

  Module._load = function (request, ...rest) {
    if (request === "electron") {
      return {
        BrowserWindow: { getAllWindows: () => [] },
        app: { getPath: () => tmp, getName: () => "yoyai" },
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
  ({
    applyPmErrorhumanizeFamilyMethods,
    isPmHumanizedError,
  } = require("../../chatroom/relay-pm-errorhumanize-family.js"));

  const { applyConfigMethods } = require("../../chatroom/relay-config-methods.js");
  const cfgProto = {};
  applyConfigMethods(cfgProto);
  sanitizeResponse = cfgProto._sanitizeResponse;
});

afterAll(() => {
  Module._load = origLoad;
});

function engineFailed(error, failovers) {
  return {
    success: false,
    response: "",
    error,
    provider: "deepseek",
    model: "deepseek-flash",
    latencyMs: 95000,
    toolCalls: [],
    failovers: failovers || [{ provider: "deepseek", error }],
  };
}

// Host with ONLY the collaborators the pipeline touches on the failure lane.
// broadcastToDesktop is INSTRUMENTED (records every payload) — that is the
// point of assertion C.
function makeHost({ engineResult, legacyCallResult, logFailure }) {
  const proto = {};
  applyPmPipelineMethods(proto);
  const host = Object.create(proto);
  const broadcastCalls = [];

  host.history = [];
  host._currentStateDirectAnswer = null; // null => exercise the engine lane
  host.topicManager = null;
  host.attachmentRegistry = { size: () => 0, list: () => [] };
  host.telemetry = null;
  host.toolExecutor = null; // resolveLegacyTools() -> []
  host.broadcastToDesktop = async (payload) => {
    broadcastCalls.push(payload);
  };
  host.saveHistory = () => {};
  host._flushRichCardsIntoLastAssistant = () => {};
  host._loadSecurityConfig = () => ({});
  host.getDefaultModel = () => "deepseek-flash";
  host.getDefaultProvider = () => "deepseek";
  host.getAvailableKeys = () => [{ provider: "deepseek", model: "deepseek-flash", key: "stub" }];
  host._pmUpdateWorkingMemory = () => {};
  host.logFailure = logFailure || (() => {});
  host._pmBuildAndSyncPhoneResponse = async () => {};
  host._sanitizeResponse = sanitizeResponse; // the real :260 coercion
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
  host._testBroadcastCalls = broadcastCalls;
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
    _requestTopicId: "topic-relay-akf-pins",
    _cleanedUserText: "hello",
  };
}

async function runPipeline(engineResult, legacyCallResult) {
  const host = makeHost({ engineResult, legacyCallResult });
  const ret = await host._pmAiPipeline("desktop", { text: "hello" }, makeCtx(host.history));
  return { ret, broadcasts: host._testBroadcastCalls };
}

// The ladder, called directly on the REAL owner (not a re-implementation).
function humanize(errText) {
  const proto = {};
  applyPmErrorhumanizeFamilyMethods(proto);
  return proto._pmHumanizeError(errText, null);
}

describe("relay all-keys-fail envelope pins (#4711 shipped envelope)", () => {
  // ── A error-field: the caller MUST get a machine-readable error, and the
  // humanised banner lives in `response` per the stated #4711 envelope decision.
  it("A total failure: error holds machine text, response holds the humanised banner", async () => {
    const errText = "Error: 401 Incorrect API key provided";
    const { ret } = await runPipeline(engineFailed(errText), { response: errText });

    // The #4660 delta, resolved AGAINST the PR: the banner is NOT in error.
    // #4711 keeps the friendly wording in response (the caller's surfaces
    // already painted it) and the machine text in error.
    expect(ret.success).toBe(false);
    expect(ret.degraded).toBe(true);
    expect(String(ret.error)).toContain("No provider returned an answer");
    expect(String(ret.error)).toContain("401");
    expect(ret.response).toBe(humanize(errText));
    expect(ret.response.startsWith("🔑")).toBe(true);
  });

  // ── B rate-limit lane: ⏳ is the branch the old ⚠️/Error: pair missed.
  // Ladder order puts quota/429/rate_limit FIRST, so this branch is also the
  // one that swallows insufficient_quota texts — the envelope must hold.
  it("B a rate-limit (⏳) total failure reports success:false — prefix-matching ⚠️ would have missed it", async () => {
    const errText = "Error: 429 rate_limit exceeded";
    const { ret } = await runPipeline(engineFailed(errText), { response: errText });

    expect(ret.success).toBe(false);
    expect(ret.degraded).toBe(true);
    expect(ret.response.startsWith("⏳")).toBe(true);
    expect(isPmHumanizedError(ret.response)).toBe(true);
    expect(String(ret.error)).toContain("429");
  });

  // ── C broadcast paint: #4711's stated envelope decision — "the desktop bubble
  // and the phone push are painted inside the pipeline before the return" — the
  // failure lane broadcasts the humanised banner EXACTLY ONCE. #4660's stricter
  // zero-broadcast design (paint only from result.error) was REJECTED as a design
  // delta; this pin makes any future removal of the failure-lane broadcast a
  // deliberate, visible change (the caller would otherwise never see the banner).
  // Control: the engine-answer lane also broadcasts exactly once.
  it("C the failure lane broadcasts the banner exactly once; the answer lane broadcasts exactly once", async () => {
    const failure = await runPipeline(engineFailed("Error: 401 Incorrect API key provided"), {
      response: "Error: 401 Incorrect API key provided",
    });
    expect(failure.ret.success).toBe(false);
    expect(failure.broadcasts).toHaveLength(1);
    expect(failure.broadcasts[0].text).toBe(failure.ret.response); // the banner, not the machine text
    expect(String(failure.broadcasts[0].text).startsWith("🔑")).toBe(true);

    const answer = await runPipeline(
      {
        success: true,
        response: "Here is the report you asked for.",
        provider: "deepseek",
        model: "deepseek-flash",
        latencyMs: 500,
        toolCalls: [],
        failovers: [],
      },
      { response: "unused on the engine lane" },
    );
    expect(answer.ret.success).toBe(true);
    expect(answer.broadcasts).toHaveLength(1);
    expect(answer.broadcasts[0].text).toBe("Here is the report you asked for.");
  });
});
