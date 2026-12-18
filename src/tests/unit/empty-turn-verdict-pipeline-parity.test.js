// empty-turn-verdict-pipeline-parity.test.js — the pipeline's success/empty
// decision and emptyTurnVerdict() must be ONE definition, not two.
//
// ROW: OPS/empty-turn-verdict-errtext-mismatch (2026-11-24).
// Observed: emptyTurnVerdict("Error: …") returns isEmpty:false on its own, yet a
// turn carrying that same text returned success:false. That reads as "two
// consumers, two definitions". Code review at cac821419 locates the cause
// UPSTREAM of the helper, in the legacy-fallback seam:
//
//   :209  if (engineResult.success) { aiResponse = engineResult.response; … }
//   :249  aiResponse = runLegacyFallback(this, {...});
//         legacy-fallback.js:90 is `async function` -> aiResponse is a PROMISE.
//   :260  aiResponse = this._sanitizeResponse(aiResponse);   Promise -> ""
//   :335  _responseText = String(aiResponse)                 -> ""
//   :337  emptyTurnVerdict("", engineResult)                 -> isEmpty:true
//
// The helper is therefore never handed "Error: …"; it is handed "" because the
// legacy answer — and the humanised error runLegacyFallback produces on total
// failure — is discarded as an un-awaited Promise. The helper is right about its
// input. REGRESSION, not a design choice: before #3615 the legacy band was
// inline in the same async function, so `await this.callAIWithTools(...)` shared
// one scope and no promise boundary existed. The extraction created the boundary
// and the call site never awaited it.
//
// INVARIANT PINNED HERE (one definition, two callers):
//   for every text the pipeline ends up using, emptyTurnVerdict(text) agrees
//   with the pipeline's own success flag.
//
// Bounded: no Electron windows, no provider calls, no network. YOY_DATA_DIR is a
// temp dir and turn-resume's 45/90/180s backoff is stubbed to zero rounds.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const Module = require("node:module");

let emptyTurnVerdict;
let applyPmPipelineMethods;
let sanitizeResponse;
let tmp;
const origLoad = Module._load;

const ERROR_TEXT = "Error: Provider call timed out after 95000ms (G6 backstop)";
const LEGACY_ANSWER = "legacy-fallback answer that the caller must receive";

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "etv-parity-"));
  process.env.YOY_DATA_DIR = tmp;

  Module._load = function (request, ...rest) {
    if (request === "electron") {
      return {
        BrowserWindow: { getAllWindows: () => [] },
        app: { getPath: () => tmp, getName: () => "yoyai" },
      };
    }
    // Zero the 45/90/180s turn-resume backoff so the failure lane stays a unit
    // test instead of a ~5-minute sleep.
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

  ({ emptyTurnVerdict, applyPmPipelineMethods } = require("../../chatroom/relay-pm-pipeline.js"));

  // The REAL sanitiser: the "Promise becomes ''" link only exists if the actual
  // coercion at :260 is in the path.
  const { applyConfigMethods } = require("../../chatroom/relay-config-methods.js");
  const cfgProto = {};
  applyConfigMethods(cfgProto);
  sanitizeResponse = cfgProto._sanitizeResponse;
});

afterAll(() => {
  Module._load = origLoad;
});

// Host with only the collaborators the pipeline touches on these lanes.
function makeHost({ engineResult, legacyCallResult }) {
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
  host.logFailure = () => {}; // :317 logging only, no return
  host._pmBuildAndSyncPhoneResponse = async () => {};
  host._sanitizeResponse = sanitizeResponse; // real (:260)
  // legacy key-walk prefetch collaborators (attemptLegacyKey)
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
    _requestTopicId: "topic-parity",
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

function engineOk(text) {
  return {
    success: true,
    response: text,
    provider: "deepseek",
    model: "deepseek-flash",
    latencyMs: 12,
    toolCalls: [],
    failovers: [],
  };
}

// Drives the REAL _pmAiPipeline and reads the verdict off its return.
// [2026-11-26 row relay-pm:total-failure-humanize-reports-success] The envelope now
// carries BOTH verdicts explicitly (isEmpty / degraded) instead of letting callers
// derive one from the other. Deriving isEmpty from `success === false` stopped being
// valid the moment a NON-EMPTY humanised failure surface began reporting success:false
// — it is not blank, it is degraded — and that derivation is precisely what hid the
// defect this row fixes. The one-definition invariant is preserved and made stricter:
// success is now asserted to be a FUNCTION of the two verdicts, on every lane.
async function runPipeline(engineResult, legacyCallResult = { response: "" }) {
  const host = makeHost({ engineResult, legacyCallResult });
  const ret = await host._pmAiPipeline("desktop", { text: "hello" }, makeCtx(host.history));
  expect(ret.success).toBe(!ret.isEmpty && !ret.degraded); // success is never a third opinion
  return { isEmpty: ret.isEmpty === true, ret };
}

describe("pipeline decision and emptyTurnVerdict are one definition", () => {
  // ── P1: THE failing-first case ───────────────────────────────────────────
  it("P1 an engine failure still delivers the legacy fallback's answer", async () => {
    const { ret, isEmpty } = await runPipeline(engineFailed(), { response: LEGACY_ANSWER });

    // Before the fix aiResponse is a Promise -> sanitised to "" -> the caller
    // takes the "No provider returned an answer" branch and LEGACY_ANSWER is
    // silently destroyed. RED here is the defect, not a style complaint.
    expect(isEmpty).toBe(false);
    expect(ret.success).toBe(true);
    expect(ret.response).toBe(LEGACY_ANSWER);
  });

  // ── P2: the literal same-input-through-both-paths check ──────────────────
  // Only valid on the lane where the pipeline passes the engine's text through
  // unsubstituted: engine reported success AND produced text. When the text is
  // empty the legacy fallback substitutes (humanised error), so the "same
  // input" premise no longer holds there — P2b covers that case honestly.
  describe("P2 engine-success lane passes the text through unchanged", () => {
    const INPUTS = [ERROR_TEXT, "⚠️ No provider returned an answer.", "ok"];

    for (const input of INPUTS) {
      it(`agrees on isEmpty for ${JSON.stringify(input)}`, async () => {
        const direct = emptyTurnVerdict(input, { failovers: [] });
        const { isEmpty, ret } = await runPipeline(engineOk(input));
        expect(isEmpty).toBe(direct.isEmpty);
        expect(ret.response).toBe(input);
      });
    }
  });

  // ── P2b: empty engine text is substituted, not silently accepted ─────────
  it("P2b engine success with no text is substituted, and the helper agrees with the substitute", async () => {
    const { isEmpty, ret } = await runPipeline(engineOk(""), { response: "" });

    expect(ret.response).not.toBe(""); // the fallback produced something
    const direct = emptyTurnVerdict(ret.response, { failovers: [] });
    expect(isEmpty).toBe(direct.isEmpty); // one definition, on the ACTUAL text
  });

  // ── P3: the row's answer — the helper is fed normalised text ─────────────
  it("P3 engine-failure lane hands the helper normalised text, never the raw error", async () => {
    const { ret, isEmpty } = await runPipeline(engineFailed(), { response: ERROR_TEXT });

    // The helper never sees ERROR_TEXT: legacy-fallback.js:63 rejects an
    // `Error:`-prefixed reply into lastError, and runLegacyFallback returns a
    // humanised message instead. This is why the standalone call differs.
    expect(ret.response).not.toBe(ERROR_TEXT);

    const directOnActual = emptyTurnVerdict(ret.response ?? "", {
      failovers: engineFailed().failovers,
    });
    expect(isEmpty).toBe(directOnActual.isEmpty);
  });

  // ── P4: the one-definition invariant across every lane ───────────────────
  it("P4 every lane satisfies: emptyTurnVerdict(final text) === pipeline isEmpty", async () => {
    const lanes = [
      { engine: engineOk(ERROR_TEXT), legacy: { response: "" } },
      { engine: engineOk(""), legacy: { response: "" } },
      { engine: engineOk("   \n\t "), legacy: { response: "" } },
      { engine: engineFailed(), legacy: { response: LEGACY_ANSWER } },
      { engine: engineFailed(), legacy: { response: ERROR_TEXT } },
    ];

    for (const lane of lanes) {
      const { isEmpty, ret } = await runPipeline(lane.engine, lane.legacy);
      const direct = emptyTurnVerdict(ret.response ?? "", { failovers: lane.engine.failovers });
      expect(direct.isEmpty).toBe(isEmpty);
    }
  });

  // ── Non-vacuity: the comparison must be able to fail ─────────────────────
  it("has teeth: feeding the two paths different texts makes them disagree", async () => {
    const directOnEmpty = emptyTurnVerdict("", {}).isEmpty; // true
    const pipelineOnText = (await runPipeline(engineOk("ok"))).isEmpty; // false
    expect(directOnEmpty).not.toBe(pipelineOnText);
  });
});
