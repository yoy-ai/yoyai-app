/**
 * r122 — C122 "one turn, one bubble": engine tail bound to YAR delivery identity
 *
 * WHAT HAPPENED
 * -------------
 * Bubble double-delivery (Boss-reported 00:14-00:17, history.json [244]→[245]+[246],
 * forensic verdict c121-bubble-recon-verdict.md): one AI turn can run TWO
 * uncoordinated delivery paths — P3/P5 YAR SDK (mints _yarStreamId/_yarResponseId,
 * streams chunks, stream-done WITH responseId) and P9 engine v1.0 tail
 * (relay-pm-pipeline.js) which minted its OWN streamId (Date.now()) and sent
 * stream-done WITHOUT responseId. Renderer dedup (_seenResponseIds /
 * _streamDoneSeenIds / streamId-keyed chunk merge) could never match across
 * the two paths → second path's first chunk = second bubble.
 *
 * THE KNIFE (5 cuts, verdict §2 — one turn = one delivery identity):
 *   1. relay.js _pipeCtx: + _yarStreamId, _yarResponseId, get _yarEverStreamed()
 *   2. pipeline streamId: ctx._yarStreamId || Date.now().toString()
 *   3. pipeline onStream top: if (ctx._yarEverStreamed) { return; } (after
 *      didStream latches true → post-engine broadcast is also skipped)
 *   4. pipeline broadcast gate: if (!didStream && !ctx._yarEverStreamed) —
 *      defensive extension covering the engine-zero-chunks edge
 *   5. pipeline stream-done payload: + responseId: ctx._yarResponseId || null
 *
 * BEHAVIORAL CONTRACT (this file, G1/G2):
 *   - YAR already streamed  → ZERO stream-chunk sends; stream-done carries
 *     streamId 's-1' + responseId 't-1' (turn identity); NO broadcastToDesktop;
 *     EXACTLY ONE assistant history push.
 *   - YAR did NOT stream    → engine chunks flow with the TURN's streamId 's-1'
 *     (never a fresh Date.now() mint); stream-done still carries responseId 't-1';
 *     exactly one history push. Single-path turns: zero behavior change beyond
 *     identity binding.
 *
 * Harness note: relay-pm-pipeline.js is CJS and `require("electron")` cannot be
 * intercepted by vi.mock — house pattern (r02) loads the part through a vm
 * sandbox with a stubbed require so BrowserWindow.getAllWindows is controllable.
 *
 * Guard conventions: r62/r63 house style (byte-needle pins + measured numbers).
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, test } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PIPE_F = path.join(REPO, "src/chatroom/relay-pm-pipeline.js");
const nodeRequire = createRequire(import.meta.url);

// controllable electron windows (r02 house pattern — vm sandbox require stub).
// [#3711 2026-11-19] the band split moved the C122 sendStreamDone band (knife 5)
// into relay-pm-steps/ai-pipeline-bands.js; its top-level require("electron")
// then resolved REAL under node (BrowserWindow = a path string), the stream-done
// send threw inside the bounded swallow, and stream-done never landed. The shim
// is therefore recursive now: any relative module that itself requires electron
// is vm-loaded with the same stub (guard-follows-the-code, C657 precedent).
const mockWindows = [];
const ELECTRON_STUB = { BrowserWindow: { getAllWindows: () => mockWindows } };
function vmRequire(request, fromFile) {
  if (request === "electron") return ELECTRON_STUB;
  if (request.startsWith(".")) {
    const resolved = nodeRequire.resolve(path.join(path.dirname(fromFile), request));
    if (/require\((["'])electron\1\)/.test(fs.readFileSync(resolved, "utf8"))) {
      return vmLoadModule(resolved);
    }
    return nodeRequire(resolved);
  }
  return nodeRequire(request);
}
function vmLoadModule(file) {
  const source = fs.readFileSync(file, "utf8");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (request) => vmRequire(request, file),
    console,
    process,
  };
  vm.runInNewContext(source, sandbox, { filename: file });
  return sandbox.module.exports;
}
function loadPipelineModule() {
  return vmLoadModule(PIPE_F);
}

const { applyPmPipelineMethods } = loadPipelineModule();

const relaySrc = fs.readFileSync(RELAY_F, "utf8");
const pipeSrc = fs.readFileSync(PIPE_F, "utf8");
// C657: desktop-ui broadcast band migrated byte-verbatim into
// relay-pm-desktopui-family.js — guard follows the code (d15/C50 precedent),
// knife-4 reads host OR family concat.
const desktopuiFamilySrc = fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-desktopui-family.js"), "utf8");
// #3711: C122 stream-done band (knife 5) migrated byte-verbatim into
// relay-pm-steps/ai-pipeline-bands.js — same guard-follows-the-code rule.
const bandsSrc = fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-steps/ai-pipeline-bands.js"), "utf8");

// ── Behavioral harness ─────────────────────────────────────────────────────
function makeRelay(yarEverStreamed) {
  const proto = {};
  applyPmPipelineMethods(proto);
  const relay = Object.create(proto);

  const sends = [];
  const broadcastCalls = [];
  mockWindows.length = 0;
  mockWindows.push({ webContents: { send: (ch, payload) => sends.push({ ch, payload }) } });

  const history = [];
  relay.aiEngine = {
    setSecurityConfig: () => {},
    setToolExecutor: () => {},
    onStream: null,
    processCalls: 0,
    async processMessage() {
      this.processCalls += 1;
      // simulate a real engine that streams one chunk during the run
      if (typeof this.onStream === "function") this.onStream("engine chunk");
      return {
        success: true,
        response: "final answer text",
        providerName: "fake-prov",
        provider: "fake-prov",
        model: "fake-model",
        latencyMs: 3,
        usage: null,
        result: null,
        toolCalls: [],
      };
    },
  };
  relay._loadSecurityConfig = () => ({});
  relay._sanitizeResponse = (t) => t;
  relay.attachmentRegistry = { size: () => 0, list: () => [] };
  relay.recentAssetHandles = [];
  relay.messageHandlers = new Map(); // no phone channels in unit test
  relay.telemetry = undefined;
  relay.tokenBudgetManager = undefined;
  relay.memorySystem = undefined;
  relay.topicManager = undefined;
  relay.history = history; // same identity → skips saveTopicHistory branch
  relay.broadcastToDesktop = async (p) => broadcastCalls.push(p);
  relay.logFailure = () => {};
  relay.generateSessionSummary = () => {};
  relay.saveHistory = () => {};
  relay._flushRichCardsIntoLastAssistant = () => {};

  const ctx = {
    aiName: "YOY",
    _promptTokens: 0,
    _ledgerDir: "/tmp",
    _topicLedgerBase: "/tmp/r122",
    normalizedAttachments: [],
    routePlan: null,
    allKeys: [],
    fullSystemPrompt: "sys",
    preflight: null,
    _requestHistoryRef: history,
    _requestTopicId: "topic-1",
    _cleanedUserText: "hello",
    // C122 additions — mirror relay.js _pipeCtx shape (getter for live binding)
    _yarStreamId: "s-1",
    _yarResponseId: "t-1",
    get _yarEverStreamed() {
      return yarEverStreamed;
    },
  };
  return { relay, ctx, sends, broadcastCalls, history };
}

describe("r122: C122 one-turn-one-bubble — engine/YAR delivery identity", () => {
  test("G1 behavioral: YAR already streamed → engine chunks swallowed, stream-done carries turn identity, exactly one history push", async () => {
    const h = makeRelay(true);
    const res = await h.relay._pmAiPipeline("desktop", { text: "hello" }, h.ctx);

    expect(res.success).toBe(true);
    // no chunk ever reaches the renderer from the engine path
    expect(h.sends.filter((s) => s.ch === "stream-chunk")).toHaveLength(0);
    // stream-done still lands, bound to the TURN's identity
    const done = h.sends.find((s) => s.ch === "stream-done");
    expect(done).toBeTruthy();
    expect(done.payload.streamId).toBe("s-1");
    expect(done.payload.responseId).toBe("t-1");
    // no second full-text bubble from broadcastToDesktop
    expect(h.broadcastCalls).toHaveLength(0);
    // exactly ONE assistant reply recorded in topic history
    const assistants = h.history.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].text).toBe("final answer text");
  });

  test("G2 behavioral: YAR did NOT stream → engine chunks flow with the TURN's streamId (never a fresh mint), stream-done still carries responseId", async () => {
    const h = makeRelay(false);
    const res = await h.relay._pmAiPipeline("desktop", { text: "hello" }, h.ctx);

    expect(res.success).toBe(true);
    const chunks = h.sends.filter((s) => s.ch === "stream-chunk");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].payload.streamId).toBe("s-1"); // turn-bound, NOT Date.now()
    expect(chunks[0].payload.chunk).toBe("engine chunk");
    expect(chunks[0].payload.isFirst).toBe(true);
    const done = h.sends.find((s) => s.ch === "stream-done");
    expect(done).toBeTruthy();
    expect(done.payload.streamId).toBe("s-1");
    expect(done.payload.responseId).toBe("t-1");
    // streamed → pre-existing semantics: no full-text broadcast
    expect(h.broadcastCalls).toHaveLength(0);
    const assistants = h.history.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
  });

  test("G3 structural: the five knife needles exist in source (drift tripwire)", () => {
    // knife 1 — relay.js _pipeCtx carries the turn identity (getter live-binding)
    expect(relaySrc).toContain("_yarStreamId,");
    expect(relaySrc).toContain("_yarResponseId,");
    expect(relaySrc).toContain("get _yarEverStreamed() {"); // [P2] formatter 拆行 — getter 頭尾分鎖
    expect(relaySrc).toContain("return _pmStream._yarEverStreamed;"); // C502: getter body live-binds to stream factory
    // knife 2 — turn-bound streamId with legacy fallback
    expect(pipeSrc).toContain("const streamId = ctx._yarStreamId || Date.now().toString();");
    // knife 3 — chunk gag
    // [P1-8 2026-10-26] formatter split the guard onto two lines
    expect(pipeSrc).toMatch(/if \(ctx\._yarEverStreamed\) \{\s*return;\s*\}/);
    // knife 4 — broadcast gate extension
    // [C657] band moved to relay-pm-desktopui-family.js — host+family concat (d15 precedent)
    expect(pipeSrc + "\n" + desktopuiFamilySrc).toContain("if (!didStream && !ctx._yarEverStreamed) {");
    // knife 5 — stream-done responseId
    // [#3711] sendStreamDone band now lives in relay-pm-steps/ai-pipeline-bands.js
    expect(pipeSrc + "\n" + bandsSrc).toContain("responseId: ctx._yarResponseId || null,");
  });
});
