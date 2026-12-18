// pm-total-failure-degraded-envelope.test.js — a humanised failure surface is
// NOT a real turn.
//
// ROW: relay-pm:total-failure-humanize-reports-success (2026-11-26).
//
// Observed seam: when every key in the walk fails, legacy-fallback.js hands
// lastError to _pmHumanizeError (relay-pm-errorhumanize-family.js), which
// ALWAYS returns a non-empty friendly string ("🔑 Your API key seems invalid…").
// relay-pm-pipeline.js §9 then asks emptyTurnVerdict() "is this blank?" — no, it
// is not blank — and returns success:true. The caller cannot distinguish a total
// provider failure from a real turn. Same class as #4392/#4651, which only ever
// covered the response:"" lane.
//
// Second, smaller defect in the same turn: the logFailure trigger at §8 matched
// only the ⚠️ and "Error:" surfaces, so the ⏳429 · 🔑401 · 💳billing · 🌐network
// · 🤖model-not-found · 🔀tool-incompat branches were never logged for learning.
//
// ENVELOPE DECISION (stated, not implied):
//   success:false + response KEPT (the humanised text) + degraded:true + error.
//   Why not "success:true + a flag": `success` is the field the caller and the
//   #4651 precedent already use for "did a real turn happen". A parallel flag
//   means every existing consumer stays wrong until it learns the new field.
//   Why keep `response`: the desktop bubble and the phone push are painted
//   inside the pipeline before the return, so the user has ALREADY seen the
//   friendly wording. Blanking it here would trade one lie for another.
//
// Bounded: no Electron windows, no provider calls, no network, no model answer
// is judged — only structure and recorded fields. YOY_DATA_DIR is a temp dir and
// turn-resume's 45/90/180s backoff is stubbed to zero rounds.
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
let PM_HUMANIZED_MARKERS;
let sanitizeResponse;
let tmp;
const origLoad = Module._load;

// One representative error text per ladder branch, and the marker that branch
// emits. This table is the anti-drift pin: it ties the predicate back to the
// ladder, so a new branch or a reworded surface cannot silently escape §8/§9.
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
  // NOTE: a billing text that also contains "quota"/"429"/"rate_limit" never reaches
  // this branch — the ladder tests err.includes("quota") in the ⏳ branch FIRST, so
  // insufficient_quota surfaces as a rate-limit message (pre-existing ordering bug,
  // recorded in the row verdict, deliberately NOT fixed here).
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

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pm-degraded-"));
  process.env.YOY_DATA_DIR = tmp;

  Module._load = function (request, ...rest) {
    if (request === "electron") {
      return {
        BrowserWindow: { getAllWindows: () => [] },
        app: { getPath: () => tmp, getName: () => "yoyai" },
      };
    }
    // Zero the 45/90/180s turn-resume backoff so the failure lane stays a unit
    // test instead of a multi-minute sleep.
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
    PM_HUMANIZED_MARKERS,
  } = require("../../chatroom/relay-pm-errorhumanize-family.js"));

  // The REAL sanitiser — the pipeline's :260 coercion must be in the path.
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

// Host with only the collaborators the pipeline touches on the total-failure lane.
function makeHost({ engineResult, legacyCallResult, logFailure }) {
  const proto = {};
  applyPmPipelineMethods(proto);
  const host = Object.create(proto);

  host.history = [];
  host._currentStateDirectAnswer = null; // null => exercise the engine lane
  host.topicManager = null;
  host.attachmentRegistry = { size: () => 0, list: () => [] };
  host.telemetry = null;
  host.toolExecutor = null; // resolveLegacyTools() -> []
  host.broadcastToDesktop = async () => {};
  host.saveHistory = () => {};
  host._flushRichCardsIntoLastAssistant = () => {};
  host._loadSecurityConfig = () => ({});
  host.getDefaultModel = () => "deepseek-flash";
  host.getDefaultProvider = () => "deepseek";
  host.getAvailableKeys = () => [{ provider: "deepseek", model: "deepseek-flash", key: "stub" }];
  host._pmUpdateWorkingMemory = () => {};
  host.logFailure = logFailure || (() => {});
  host._pmBuildAndSyncPhoneResponse = async () => {};
  host._sanitizeResponse = sanitizeResponse; // real (:260)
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
    _requestTopicId: "topic-degraded",
    _cleanedUserText: "hello",
  };
}

async function runPipeline(engineResult, legacyCallResult, logFailure) {
  const host = makeHost({ engineResult, legacyCallResult, logFailure });
  const ret = await host._pmAiPipeline("desktop", { text: "hello" }, makeCtx(host.history));
  return ret;
}

// The ladder, called directly on the REAL owner (not a re-implementation).
function humanize(errText) {
  const proto = {};
  applyPmErrorhumanizeFamilyMethods(proto);
  return proto._pmHumanizeError(errText, null);
}

describe("total key-walk failure: the envelope must not report success", () => {
  // ── A: THE defect. Every key fails with 401; the caller must be told. ──────
  it("A total failure reports success:false AND keeps the humanised text", async () => {
    const errText = BRANCHES[1].err; // 🔑 401
    const ret = await runPipeline(engineFailed(errText), { response: errText });

    // The friendly wording the user already saw on screen — must survive.
    expect(ret.response).toBe(humanize(errText));
    expect(ret.response.startsWith("🔑")).toBe(true);
    expect(ret.response.length).toBeGreaterThan(0);

    // The machine-readable verdict — must be honest.
    expect(ret.success).toBe(false);
    expect(ret.degraded).toBe(true);
    expect(ret.isEmpty).toBe(false); // it is not BLANK, it is DEGRADED
    expect(String(ret.error)).toContain("401");
  });

  // ── B: every ladder branch is recognised by the single owner ──────────────
  it("B isPmHumanizedError() recognises all 7 ladder surfaces", () => {
    expect(PM_HUMANIZED_MARKERS.length).toBe(BRANCHES.length);
    for (const b of BRANCHES) {
      const out = humanize(b.err);
      expect(out.startsWith(b.marker), `${b.name} ladder output changed`).toBe(true);
      expect(isPmHumanizedError(out), `${b.name} not recognised`).toBe(true);
    }
  });

  // ── C: teeth — the OLD predicate is provably insufficient ────────────────
  it("C has teeth: the old ⚠️/Error: pair misses 6 of the 7 surfaces", () => {
    const oldPredicate = (t) => t.startsWith("⚠️") || t.startsWith("Error:");
    const missed = BRANCHES.filter((b) => !oldPredicate(humanize(b.err)));
    expect(missed.length).toBe(6);
    // …and the new owner catches exactly those six.
    for (const b of missed) expect(isPmHumanizedError(humanize(b.err))).toBe(true);
  });

  // ── D: the logFailure blind spot (was: only ⚠️ / "Error:") ────────────────
  it("D every total-failure branch is logged, not just the generic one", async () => {
    for (const b of BRANCHES) {
      const calls = [];
      await runPipeline(engineFailed(b.err), { response: b.err }, (...a) => calls.push(a));
      expect(calls.length, `${b.name} was not logged`).toBe(1);
      expect(calls[0][1].startsWith(b.marker)).toBe(true);
    }
  });

  // ── E: non-vacuity — a REAL answer must still be a success ────────────────
  it("E a genuine answer is not marked degraded (legacy and engine lanes)", async () => {
    const legacyOk = await runPipeline(engineFailed("Error: 401 Incorrect API key provided"), {
      response: "Here is the report you asked for.",
    });
    expect(legacyOk.success).toBe(true);
    expect(legacyOk.degraded).toBe(false);
    expect(legacyOk.response).toBe("Here is the report you asked for.");

    const engineOkRet = await runPipeline({
      success: true,
      response: "Engine answer, all good.",
      provider: "deepseek",
      model: "deepseek-flash",
      latencyMs: 12,
      toolCalls: [],
      failovers: [],
    });
    expect(engineOkRet.success).toBe(true);
    expect(engineOkRet.degraded).toBe(false);
  });

  // ── F: the invariant that ties success to the two verdicts ───────────────
  it("F success === (!isEmpty && !degraded) on every lane", async () => {
    const lanes = [
      [engineFailed("Error: 401 Incorrect API key provided"), { response: "Error: 401 Incorrect API key provided" }],
      [engineFailed("Error: 429 rate_limit exceeded"), { response: "" }],
      [engineFailed("Error: 401 nope"), { response: "real answer" }],
      [
        { success: true, response: "", provider: "p", model: "m", latencyMs: 1, toolCalls: [], failovers: [] },
        { response: "" },
      ],
      [
        { success: true, response: "ok", provider: "p", model: "m", latencyMs: 1, toolCalls: [], failovers: [] },
        { response: "" },
      ],
    ];
    for (const [engine, legacy] of lanes) {
      const ret = await runPipeline(engine, legacy);
      expect(ret.success).toBe(!ret.isEmpty && !ret.degraded);
      expect(typeof ret.degraded).toBe("boolean");
      expect(typeof ret.isEmpty).toBe("boolean");
    }
  });
});
