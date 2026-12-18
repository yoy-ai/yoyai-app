/**
 * #960-d — Runtime abort WITH work: cascade with a hand-over (2026-12-09).
 *
 * Gap this closes: the stream-idle timer (300 s) and the no-progress watchdog
 * can fire AFTER tools already ran. Until now that case ENDED the turn with
 * "reply continue" — the "stops halfway through work" symptom. The fix lets
 * the next key continue, but only when it is TOLD what already happened
 * (the retry receives history + the user's text only; the tool-call memo is
 * per-run — a blind retry could re-run a commit / a send / a write).
 *
 * Contract under test:
 *   A. hand-over builder
 *     1. no ledger / no tool calls  → "" (so the caller must NOT cascade)
 *     2. lists every executed tool with its outcome + the ledger summary
 *     3. carries the most recent tool outputs and the partial text
 *     4. tells the next key not to repeat a listed step
 *     5. bounded (40 items, 6000 chars) — a long run cannot blow the prompt
 *   B. catch island (real zone logic, stubbed collaborators — same seam as #960-C)
 *     6. with work + ledger       → cascades, hand-over passed, work is NOT discarded
 *     7. with work + NO ledger    → never cascades (falls through to S3 delivery)
 *     8. with work + ceiling hit  → never cascades
 *     9. tool-in-flight stall     → never cascades, even with a ledger
 *        (busy tier = 30 min: the tool itself is dead; a retry may re-run it)
 *    10. no work                  → cascades WITHOUT a hand-over (unchanged #960 path)
 *   C. watchdog tier
 *    11. getStallPhase() reports which tier tripped (idle / busy / null)
 *
 * Pure unit tests — no network, no provider.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);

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
const { buildRuntimeAbortHandover } = req("../../runtime/sdk/runtime-abort-handover");
const { createProgressWatchdog } = req("../../runtime/sdk/progress-watchdog");

/** Stand-in for the run's ActionLedger.getDeliveryCheck() output shape. */
const ledgerWith = (items) => ({
  getDeliveryCheck: () => ({
    items,
    summary: `${items.length} tool calls: ${items.length} ✅ | 0 ❌ | 0 pending`,
    hasFailures: false,
    hasFileOutputs: false,
    filePaths: [],
  }),
});

const baseCtx = (over = {}) => ({
  e: new Error("This operation was aborted"),
  toolsUsed: ["shell_exec", "edit_file"],
  fullText: "Here is what I have done so far",
  selected: {
    selectedEntry: { provider: "z-ai", label: "glm-5.4" },
    label: "glm-5.4",
    provider: "z-ai",
    modelName: "glm-5.4",
  },
  _cascadeAttempt: 0,
  MAX_CASCADE_ATTEMPTS: 5,
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  _watchdog: null,
  provider: "z-ai",
  modelName: "glm-5.4",
  thinkText: "",
  _taskTimeoutHandle: null,
  _taskAbort: { signal: { reason: "stream_idle_timeout" } },
  text: "ship the fix",
  attachments: [],
  history: [{ role: "user", content: "ship the fix" }],
  source: "chat",
  onStream: vi.fn(),
  onStep: vi.fn(),
  thinkDepth: 0,
  contextUtilization: 0,
  _skipEntries: new Set(),
  _sticky: null,
  buildCascadeSkipSet: vi.fn(),
  resolveNextLabel: vi.fn(),
  selectModel: vi.fn(),
  applyCircuitBreaker: vi.fn(),
  fullTextIsError: false,
  actionLedger: null,
  toolResultDigest: [],
  ...over,
});

const host = () => ({ run: vi.fn() });

beforeEach(() => {
  mockCascade.mockClear();
  mockClassify.mockClear();
  mockIsRetryExhausted.mockClear();
  mockBuildGraceful.mockClear();
});

describe("#960-d hand-over builder (runtime-abort-handover.js)", () => {
  it("1. no ledger → empty note (the caller must NOT cascade)", () => {
    expect(buildRuntimeAbortHandover({ deliveryCheck: null })).toBe("");
    expect(buildRuntimeAbortHandover({})).toBe("");
  });

  it("1b. ledger with zero tool calls → empty note", () => {
    expect(buildRuntimeAbortHandover({ deliveryCheck: { items: [], summary: "No tool calls" } })).toBe("");
  });

  it("2. lists every executed tool with its outcome and the ledger summary", () => {
    const items = [
      "✅ shell_exec(command=git status)",
      "✅ edit_file(filePath=src/a.js)",
      "❌ git_commit(message=wip) (hook failed)",
    ];
    const note = buildRuntimeAbortHandover({
      deliveryCheck: ledgerWith(items).getDeliveryCheck(),
      failedLabel: "glm-5.4",
      reason: "stream_idle_timeout",
    });
    for (const it of items) expect(note).toContain(it);
    expect(note).toContain("3 tool calls");
    expect(note).toContain("stream_idle_timeout");
    expect(note).toContain("glm-5.4");
    expect(note).toContain("[YOY internal hand-over");
  });

  it("3. carries the most recent tool outputs and the partial text", () => {
    const note = buildRuntimeAbortHandover({
      deliveryCheck: ledgerWith(["✅ shell_exec(command=ls)"]).getDeliveryCheck(),
      toolResultDigest: [
        { tool: "shell_exec", output: "a.js\nb.js" },
        { tool: "read_file", output: "file contents here" },
      ],
      partialText: "I have checked the folder. Next I will edit a.js",
    });
    expect(note).toContain("Most recent tool results:");
    expect(note).toContain("a.js\nb.js");
    expect(note).toContain("I have checked the folder. Next I will edit a.js");
  });

  it("4. tells the next key not to repeat a listed step", () => {
    const note = buildRuntimeAbortHandover({
      deliveryCheck: ledgerWith(["✅ git_commit(message=feat)"]).getDeliveryCheck(),
    });
    expect(note).toContain("Do NOT repeat a step listed below");
    expect(note).toContain("Anything marked pending may not have finished");
  });

  it("5. bounded — at most 40 items", () => {
    // Short items: the 40-item cap (not the char cap) is the limit being exercised here.
    const many = Array.from({ length: 120 }, (_, i) => `✅ shell_exec(command=step ${i})`);
    const note = buildRuntimeAbortHandover({ deliveryCheck: ledgerWith(many).getDeliveryCheck() });
    expect(note).toContain("and 80 more earlier call(s)");
    expect(note).toContain("step 39)");
    expect(note).not.toContain("step 40)");
  });

  it("5b. bounded — never longer than 6000 chars, whatever the ledger holds", () => {
    const huge = Array.from({ length: 120 }, (_, i) => `✅ read_file(path=file ${i}) ${"x".repeat(500)}`);
    const note = buildRuntimeAbortHandover({
      deliveryCheck: ledgerWith(huge).getDeliveryCheck(),
      toolResultDigest: Array.from({ length: 4 }, () => ({ tool: "shell_exec", output: "y".repeat(300) })),
      partialText: "z".repeat(5000),
    });
    expect(note.length).toBeLessThanOrEqual(6000);
    // and the "do not repeat" instruction must survive the clip — it is the whole point
    expect(note).toContain("Do NOT repeat a step listed below");
  });
});

describe("#960-d catch island — with-work runtime abort (run-inner-catch-cascade.js)", () => {
  it("6. with work + ledger → cascades and passes the hand-over (work is not discarded)", async () => {
    const ledger = ledgerWith(["✅ shell_exec(command=git commit -m feat)"]);
    const res = await fire.call(host(), baseCtx({ actionLedger: ledger }));
    expect(mockCascade).toHaveBeenCalledTimes(1);
    const kit = mockCascade.mock.calls[0][0];
    expect(typeof kit._handoverNote).toBe("string");
    expect(kit._handoverNote).toContain("shell_exec(command=git commit -m feat)");
    expect(kit._handoverNote).toContain("Do NOT repeat a step listed below");
    expect(kit.history).toEqual([{ role: "user", content: "ship the fix" }]); // history untouched
    expect(res).toEqual({ response: { __mockCascadeResponse: true } });
    expect(ctxWarn(baseCtx({ actionLedger: ledger }))).toContain("[#960-d]");
  });

  it("7. with work + NO ledger → never cascades (falls through to S3 delivery)", async () => {
    const ctx = baseCtx({ actionLedger: null });
    const res = await fire.call(host(), ctx);
    expect(mockCascade).not.toHaveBeenCalled();
    expect(res.response).toBeNull(); // caller keeps going → S3 partial delivery
    expect(ctx.logger.warn.mock.calls.map((c) => c[0]).join("\n")).toContain("NO hand-over available");
  });

  it("8. with work + attempt ceiling hit → never cascades", async () => {
    await fire.call(host(), baseCtx({ _cascadeAttempt: 5, actionLedger: ledgerWith(["✅ shell_exec(command=ls)"]) }));
    expect(mockCascade).not.toHaveBeenCalled();
  });

  it("9. tool-in-flight stall → never cascades, even with a ledger (a retry may re-run the tool)", async () => {
    await fire.call(
      host(),
      baseCtx({
        _taskAbort: { signal: { reason: "no_progress_watchdog_busy" } },
        actionLedger: ledgerWith(["✅ shell_exec(command=npm test)"]),
      }),
    );
    expect(mockCascade).not.toHaveBeenCalled();
  });

  it("10. no work → cascades WITHOUT a hand-over (unchanged #960 path)", async () => {
    await fire.call(
      host(),
      baseCtx({ toolsUsed: [], fullText: "", actionLedger: ledgerWith(["✅ shell_exec(command=ls)"]) }),
    );
    expect(mockCascade).toHaveBeenCalledTimes(1);
    expect(mockCascade.mock.calls[0][0]._handoverNote).toBeUndefined();
  });
});

describe("#960-d watchdog stall phase (progress-watchdog.js)", () => {
  it("11. getStallPhase() reports which tier tripped", async () => {
    vi.useFakeTimers();
    try {
      const idle = createProgressWatchdog({
        idleNoProgressMs: 1000,
        noProgressMs: 60000,
        intervalMs: 500,
        logger: { warn: vi.fn() },
        isBusy: () => false,
      });
      idle.arm();
      expect(idle.getStallPhase()).toBeNull();
      await vi.advanceTimersByTimeAsync(1600);
      expect(idle.isStalled()).toBe(true);
      expect(idle.getStallPhase()).toBe("idle");

      const busy = createProgressWatchdog({
        idleNoProgressMs: 1000,
        noProgressMs: 60000,
        intervalMs: 500,
        logger: { warn: vi.fn() },
        isBusy: () => true,
      });
      busy.arm();
      await vi.advanceTimersByTimeAsync(1600);
      expect(busy.isStalled()).toBe(false);
      await vi.advanceTimersByTimeAsync(61000);
      expect(busy.isStalled()).toBe(true);
      expect(busy.getStallPhase()).toBe("busy");
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Small helper: run once and return the first [#960-d] warn line (keeps test 6 readable). */
function ctxWarn(ctx) {
  // fire() is async but the warn is emitted synchronously before the cascade await
  let line = "";
  const orig = ctx.logger.warn;
  ctx.logger.warn = (...a) => {
    if (!line && String(a[0]).includes("[#960-d]")) line = String(a[0]);
    return orig(...a);
  };
  fire.call(host(), ctx).then(
    () => {},
    () => {},
  );
  return line;
}
