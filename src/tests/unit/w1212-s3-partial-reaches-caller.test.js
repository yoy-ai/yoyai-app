/**
 * S3 partial delivery must actually reach the caller.
 *
 * MEASURED 2026-12-12 on main (run-inner-catch-tail.js:110-126 + s3-partial-delivery.js):
 * the body returns the response object itself (keys: content, provider, model, ...), while
 * the call site reads `_s3rd.fullText` and `_s3rd.response`. Both are undefined, so
 * `return _s3rd.response` returns undefined: the agent drops the very partial it says it is
 * delivering ("S3: Error caught (...) but 3 tool(s), 307 chars — DELIVERING"). The relay then
 * sees no result, re-runs the whole prompt, and the user ends on
 * "both the primary and fallback AI paths failed".
 * Present since the body was extracted on 2026-10-26 (16841e247): the body never returned the
 * `{ fullText, response }` shape its own header documents.
 *
 * Production shape: HugoDay keep-alive.out 2026-12-11 18:50:19 and 19:06:08 UTC — "DELIVERING"
 * in the agent log, "Fallback: runtimeResult null" in the relay log, same second.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { fire } = req("../../runtime/sdk/run-inner-catch-tail");
const { buildS3PartialDelivery } = req("../../runtime/sdk/s3-partial-delivery");

const PARTIAL = "Here is what I have so far. ".repeat(10).slice(0, 290); // 290 chars, as measured
const TOOLS = ["read_file", "shell_exec"];
const noopLog = { debug() {}, warn() {}, info() {}, error() {} };

/** A genuine stream failure: not abort-shaped, not retry-exhausted, not a retryable provider error. */
function streamErr() {
  return new Error("stream exploded mid-task");
}

function s3Ctx(overrides = {}) {
  return {
    e: streamErr(),
    toolsUsed: TOOLS,
    fullText: PARTIAL,
    selected: { selectedEntry: { provider: "zai-coding", label: "glm-5.4" } },
    _cascadeAttempt: 0,
    MAX_CASCADE_ATTEMPTS: 3,
    logger: noopLog,
    _watchdog: null,
    provider: "zai-coding",
    modelName: "glm-5.4",
    thinkText: "",
    _taskTimeoutHandle: null,
    _taskAbort: { signal: { reason: "stream_error" } },
    text: "x",
    attachments: [],
    history: [],
    source: "desktop",
    onStream: null,
    onStep: null,
    thinkDepth: 0,
    contextUtilization: 0,
    _skipEntries: null,
    _sticky: null,
    buildCascadeSkipSet() {},
    resolveNextLabel() {},
    selectModel() {},
    applyCircuitBreaker() {},
    _fullTextIsError: false,
    _streamError: null,
    _streamErrRetryable: false,
    _streamCompletedCleanly: false,
    _friendlyError: (m) => m,
    isRetryableProviderError: () => false,
    __turnResumeRound: 0,
    maxSteps: 5,
    threadId: null,
    compressionTier: "full",
    contextProfile: "balanced",
    systemPromptOverride: null,
    deepThinking: false,
    topicContext: null,
    ...overrides,
  };
}

function bodyArgs(ctx) {
  return {
    e: ctx.e,
    fullText: ctx.fullText,
    toolsUsed: ctx.toolsUsed,
    thinkText: ctx.thinkText,
    provider: ctx.provider,
    modelName: ctx.modelName,
    _streamError: ctx._streamError,
    _streamErrRetryable: ctx._streamErrRetryable,
    _fullTextIsError: ctx._fullTextIsError,
    _streamCompletedCleanly: ctx._streamCompletedCleanly,
    _friendlyError: ctx._friendlyError,
    logger: ctx.logger,
    _taskTimeoutHandle: ctx._taskTimeoutHandle,
  };
}

describe("s3-partial-delivery body — returns the shape its header documents", () => {
  it("returns { fullText, response }, and response.content is that same fullText", () => {
    const r = buildS3PartialDelivery(bodyArgs(s3Ctx()));
    expect(r).toBeTruthy();
    expect(typeof r.fullText).toBe("string");
    expect(typeof r.response).toBe("object");
    expect(r.response.content).toBe(r.fullText);
  });

  it("the delivered text is the partial work plus the interruption note, and the tools are kept", () => {
    const r = buildS3PartialDelivery(bodyArgs(s3Ctx()));
    expect(r.response.content.startsWith(PARTIAL)).toBe(true);
    expect(r.response.content).toMatch(/Connection interrupted/i);
    expect(r.response.toolsUsed).toEqual(TOOLS);
    expect(r.response.provider).toBe("zai-coding");
    expect(r.response.model).toBe("glm-5.4");
  });

  it("a retryable provider error is appended to the text the caller receives", () => {
    const ctx = s3Ctx({ _streamErrRetryable: true, _streamError: "provider returned 500" });
    const r = buildS3PartialDelivery(bodyArgs(ctx));
    expect(r.response.content).toBe(r.fullText);
    expect(r.response.content).toMatch(/Provider error mid-task — provider returned 500/);
    expect(r.response.streamErrorRetryable).toBe(true);
  });

  it("tools but no text still delivers the tool list", () => {
    const r = buildS3PartialDelivery(bodyArgs(s3Ctx({ fullText: "" })));
    expect(typeof r.response.content).toBe("string");
    expect(r.response.content).toMatch(/Ran 2 tool\(s\) before interruption: read_file, shell_exec/);
  });
});

describe("run-inner-catch-tail — the S3 partial reaches the caller instead of vanishing", () => {
  it("fire() returns the partial response object, not undefined", async () => {
    const out = await fire.call({}, s3Ctx());
    expect(typeof out).toBe("object");
    expect(out).not.toBeNull();
    expect(out.content.startsWith(PARTIAL)).toBe(true);
    expect(out.toolsUsed).toEqual(TOOLS);
  });

  it("with a retryable provider error, the caller's text carries the provider note", async () => {
    const out = await fire.call({}, s3Ctx({ _streamErrRetryable: true, _streamError: "provider returned 500" }));
    expect(out.content).toMatch(/Provider error mid-task — provider returned 500/);
  });

  it("tools but no text still reaches the caller", async () => {
    const out = await fire.call({}, s3Ctx({ fullText: "" }));
    expect(out.content).toMatch(/Ran 2 tool\(s\) before interruption/);
  });

  it("the production shape (bare no_progress_watchdog error, watchdog stalled) also reaches the caller", async () => {
    // Exactly what the 2026-12-11 18:50:19 / 19:06:08 UTC trips threw: an ordinary
    // Error whose message is the bare abort reason, with the watchdog flagged stalled.
    // This run must not cascade (work already exists) and must not return undefined.
    const mustNotCascade = () => {
      throw new Error("cascade must not run when work already exists");
    };
    const out = await fire.call(
      {},
      s3Ctx({
        e: new Error("no_progress_watchdog"),
        _watchdog: { isStalled: () => true },
        _taskAbort: { signal: { reason: "no_progress_watchdog" } },
        buildCascadeSkipSet: mustNotCascade,
        resolveNextLabel: mustNotCascade,
        selectModel: mustNotCascade,
        applyCircuitBreaker: mustNotCascade,
      }),
    );
    expect(typeof out).toBe("object");
    expect(out.content.startsWith(PARTIAL)).toBe(true);
    expect(out.content).toMatch(/I stalled — the model sent nothing for \d+ seconds/i); // watchdog stall, honest note (#5096)
    expect(out.toolsUsed).toEqual(TOOLS);
  });
});
