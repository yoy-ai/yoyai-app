/**
 * #960-C — Behaviour-level tests: runtime-abort + retry-exhausted cascade.
 *
 * Gap this closes (issue #960 acceptance: "模擬 z.ai 掛 → turn 喺另一 entry
 * 完成，用戶零感知" + "全套 guards + 新 fail-first tests"):
 *   Existing p0-960-runtime-abort-cascade.test.js and p0-960b-retryerror-
 *   cascade.test.js are SOURCE-PINNING only (string/regex on source text).
 *   The behaviour-level families (c764/c768/c769) cover provider-error
 *   cascades but have ZERO coverage of the #960 runtime-abort path —
 *   grep "stream_idle_timeout|no_progress_watchdog" across c*.test.js = 0 hits.
 *
 * These tests exercise the real zone logic in run-inner-catch-cascade.js with
 * stubbed collaborators. Collaborators are CJS modules required via Node's
 * native require() inside the module under test — vi.mock's registry does NOT
 * intercept those (verified empirically: first draft used vi.mock and the REAL
 * performCascadeFailover ran, crashing on `this.run is not a function`). So we
 * stub via require.cache injection instead (classic CJS seam).
 *
 *   1. watchdog/idle runtime abort with NO work → cascades to next entry
 *   2. cascade handoff kit is passed intact (selectModel, skipEntries, …)
 *   3. runtime abort WITH meaningful work → NEVER cascades (S3 respected)
 *   4. cascade attempt ceiling respected (no infinite failover loop)
 *   5. retry-exhausted with NO work → cascades (#960-b)
 *   6. retry-exhausted WITH work → partial kept, no cascade (S3 respected)
 *   7. user abort → partial delivered verbatim, never cascades
 *   8. AbortError never enters the retry cascade branch (guard !_isAbortError)
 *
 * Pure unit tests — no network, no provider, stubbed failover only.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);

// ── Collaborator stubs (injected into Node's CJS cache BEFORE the module
//    under test is loaded, so its internal require() picks these up) ──
const mockCascade = vi.fn(async () => ({ __mockCascadeResponse: true }));
const mockClassify = vi.fn(() => ({ isAbortError: false, s3HasWork: false }));
const mockIsRetryExhausted = vi.fn(() => false);
const mockBuildGraceful = vi.fn(() => ({ __mockPartial: true }));

const stubCjs = (relPath, exports) => {
  const p = req.resolve(relPath);
  req.cache[p] = { id: p, filename: p, loaded: true, exports };
};

stubCjs("../../runtime/sdk/cascade-failover", { performCascadeFailover: mockCascade });
stubCjs("../../runtime/sdk/user-abort-delivery", { classifyUserAbort: mockClassify });
stubCjs("../../runtime/sdk/retry-exhausted-recovery", {
  isRetryExhausted: mockIsRetryExhausted,
  buildGracefulNetworkResponse: mockBuildGraceful,
});

const { fire } = req("../../runtime/sdk/run-inner-catch-cascade");

const baseCtx = (over = {}) => ({
  e: new Error("simulated provider wedge"),
  toolsUsed: [],
  fullText: "",
  selected: { selectedEntry: { provider: "z-ai", label: "glm-5.3" } },
  _cascadeAttempt: 0,
  MAX_CASCADE_ATTEMPTS: 3,
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  _watchdog: null,
  provider: "z-ai",
  modelName: "glm-5.3",
  thinkText: "",
  _taskTimeoutHandle: null,
  _taskAbort: { signal: { reason: "" } },
  text: "user question",
  attachments: [],
  history: [{ role: "user", content: "user question" }],
  source: "chat",
  onStream: vi.fn(),
  onStep: vi.fn(),
  thinkDepth: 0,
  contextUtilization: 0,
  _skipEntries: new Set(["z-ai:key1"]),
  _sticky: null,
  buildCascadeSkipSet: vi.fn(),
  resolveNextLabel: vi.fn(),
  selectModel: vi.fn(),
  applyCircuitBreaker: vi.fn(),
  fullTextIsError: false,
  ...over,
});

// The real host passes an agent instance; our stubbed cascade ignores it, but
// keep the shape faithful in case zone() ever uses this.* beyond failover.
const host = () => ({ run: vi.fn() });

beforeEach(() => {
  mockCascade.mockClear();
  mockClassify.mockClear();
  mockIsRetryExhausted.mockClear();
  mockBuildGraceful.mockClear();
});

describe("#960-C runtime-abort cascade — wired behaviour (run-inner-catch-cascade.js)", () => {
  it.each([
    "stream_idle_timeout",
    "no_progress_watchdog",
  ])("1. %s with NO work cascades to next entry instead of delivering nothing", async (reason) => {
    const ctx = baseCtx({ _taskAbort: { signal: { reason } } });
    const res = await fire.call(host(), ctx);
    expect(mockCascade).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ response: { __mockCascadeResponse: true } });
    expect(ctx.logger.warn.mock.calls[0][0]).toContain(`[#960] Runtime abort (${reason})`);
  });

  it("2. cascade receives the full handoff kit (model reselect + skip set)", async () => {
    const ctx = baseCtx({ _taskAbort: { signal: { reason: "stream_idle_timeout" } } });
    await fire.call(host(), ctx);
    const kit = mockCascade.mock.calls[0][0];
    for (const key of [
      "e",
      "selected",
      "text",
      "attachments",
      "history",
      "source",
      "onStream",
      "onStep",
      "thinkDepth",
      "contextUtilization",
      "_skipEntries",
      "_sticky",
      "_cascadeAttempt",
      "buildCascadeSkipSet",
      "resolveNextLabel",
      "selectModel",
      "applyCircuitBreaker",
    ]) {
      expect(kit).toHaveProperty(key);
    }
    expect(kit._cascadeAttempt).toBe(0);
  });

  it("3. runtime abort WITH meaningful tool work NEVER cascades (S3: work is not thrown away)", async () => {
    const ctx = baseCtx({
      _taskAbort: { signal: { reason: "no_progress_watchdog" } },
      toolsUsed: [{ name: "web_search" }],
    });
    const res = await fire.call(host(), ctx);
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res.response).toBeNull();
  });

  it("4. cascade attempt ceiling respected — attempt == MAX does not fail over again", async () => {
    const ctx = baseCtx({
      _taskAbort: { signal: { reason: "stream_idle_timeout" } },
      _cascadeAttempt: 3,
    });
    const res = await fire.call(host(), ctx);
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res.response).toBeNull();
  });
});

describe("#960-C retry-exhausted cascade (#960-b) — wired behaviour", () => {
  it("5. RetryExhausted with NO work cascades BEFORE graceful partial", async () => {
    mockIsRetryExhausted.mockReturnValueOnce(true);
    const ctx = baseCtx(); // reason "" → runtime gate closed; no work
    const res = await fire.call(host(), ctx);
    expect(mockIsRetryExhausted).toHaveBeenCalledTimes(1);
    expect(mockCascade).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ response: { __mockCascadeResponse: true } });
    expect(ctx.logger.warn.mock.calls[0][0]).toContain("[#960-b]");
  });

  it("6. RetryExhausted WITH work → partial preserved, no cascade (S3 respected)", async () => {
    mockIsRetryExhausted.mockReturnValueOnce(true);
    mockClassify.mockReturnValueOnce({ isAbortError: false, s3HasWork: true });
    const res = await fire.call(host(), baseCtx());
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res.response).toBeNull();
    expect(res.isRetryExhausted).toBe(true);
    expect(res.s3HasWork).toBe(true);
    expect(typeof res.buildGracefulNetworkResponse).toBe("function");
  });

  it("7. user abort (Stop button / Smart Merge) → partial response returned verbatim, never cascades", async () => {
    const partialDelivery = { role: "assistant", content: "partial…", aborted: true };
    mockClassify.mockReturnValueOnce({ response: partialDelivery, isAbortError: true, s3HasWork: true });
    const res = await fire.call(host(), baseCtx());
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res).toEqual({ response: partialDelivery });
  });

  it("8. AbortError never enters the retry cascade branch (guard !_isAbortError)", async () => {
    mockIsRetryExhausted.mockReturnValueOnce(true);
    mockClassify.mockReturnValueOnce({ isAbortError: true, s3HasWork: false });
    const res = await fire.call(host(), baseCtx());
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res.response).toBeNull();
    expect(res.isAbortError).toBe(true);
    expect(res.isRetryExhausted).toBe(true);
  });
});
