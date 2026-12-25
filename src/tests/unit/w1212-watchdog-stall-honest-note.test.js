/**
 * Watchdog stall WITH work already done — the user is told the truth.
 *
 * MEASURED (HugoDay keep-alive.out, 2026-12-11, lines 5010963 / 5012041 / 5020979):
 *   "S3: Error caught (no_progress_watchdog) but 3 tool(s), 307 chars — DELIVERING (not cascading)"
 * That line is written only by buildS3PartialDelivery, and the catch tail reaches it only
 * when classifyUserAbort returned NO response. So on the production path the two watchdog
 * notes in user-abort-delivery.js never ran, and the user read the generic
 * "Connection interrupted" suffix instead. Reason: the caught error is a bare
 * "no_progress_watchdog" (ErrorTaxonomy: "no error details available"), which is not
 * AbortError-shaped, and both notes sit behind _isAbortError.
 *
 * Second defect: the with-work note said "no progress for 10 minutes". The idle tier is 240 s.
 */

import { describe, it, expect, vi } from "vitest";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { classifyUserAbort } = req("../../runtime/sdk/user-abort-delivery");
const { DEFAULT_IDLE_NO_PROGRESS_MS } = req("../../runtime/sdk/progress-watchdog");
const { fire } = req("../../runtime/sdk/run-inner-catch-cascade");

const noopLog = { debug() {}, warn() {}, info() {}, error() {} };
const PARTIAL = "Here is what I have so far. ".repeat(10).slice(0, 307); // 307 chars, as measured
const TOOLS = ["read_file", "shell_exec", "shell_exec"];

function stopErr() {
  const e = new Error("The operation was aborted");
  e.name = "AbortError";
  return e;
}

function base(overrides = {}) {
  return {
    // Exactly the shape the production log shows for a watchdog abort:
    // an ordinary Error whose message is the bare abort reason.
    e: new Error("no_progress_watchdog"),
    toolsUsed: TOOLS,
    fullText: PARTIAL,
    fullTextIsError: false,
    stalledByWatchdog: true,
    provider: "zai-coding",
    modelName: "glm-5.4",
    thinkText: "",
    taskTimeoutHandle: null,
    logger: noopLog,
    ...overrides,
  };
}

describe("classifyUserAbort — watchdog stall with work (unit)", () => {
  it("returns a response even when the stall error is not AbortError-shaped", () => {
    const r = classifyUserAbort(base());
    expect(r.response).toBeTruthy();
    expect(typeof r.response.content).toBe("string");
    expect(r.response.content).toMatch(/stall/i);
    expect(r.response.content).not.toMatch(/Connection interrupted/i);
    expect(r.response._userAborted).toBeFalsy();
  });

  it("keeps the work: the partial text is kept and the tools are named", () => {
    const r = classifyUserAbort(base());
    expect(r.response.content.startsWith(PARTIAL)).toBe(true);
    expect(r.response.content).toMatch(/3 tool\(s\)/);
    expect(r.response.content).toContain("read_file");
    expect(r.response.toolsUsed).toEqual(TOOLS);
    expect(r.response.provider).toBe("zai-coding");
    expect(r.response.model).toBe("glm-5.4");
  });

  // [2026-12-24 re-anchor] idle threshold 10 min → 30 min (Boss: never self-stop a
  // working run; long thinking/prompt upload). The note quotes the constant.
  it("states the real idle threshold, not 10 minutes", () => {
    const r = classifyUserAbort(base());
    expect(r.response.content).not.toMatch(/10 minutes/);
    expect(String(DEFAULT_IDLE_NO_PROGRESS_MS / 1000)).toBe("1800");
    expect(r.response.content).toContain("1800 seconds");
  });

  it("carries no developer language in a user-facing note", () => {
    const r = classifyUserAbort(base());
    expect(r.response.content).not.toMatch(/bug we/i);
    expect(r.response.content).not.toMatch(/not your fault/i);
  });

  it("gives the same honest note for an AbortError-shaped stall (p3-91 shape)", () => {
    const r = classifyUserAbort(base({ e: stopErr() }));
    expect(r.response.content).toMatch(/stall/i);
    expect(r.response.content).toMatch(/saved/i);
    expect(r.response.content).not.toMatch(/10 minutes/);
  });

  it("stall with tools but no text still names the tools and starts clean", () => {
    const r = classifyUserAbort(base({ fullText: "" }));
    expect(r.response.content).toMatch(/stall/i);
    expect(r.response.content).toMatch(/3 tool\(s\)/);
    expect(r.response.content).toBe(r.response.content.trim());
  });

  it("reads as sentences: every sentence is separated by a space, never glued", () => {
    // Printed the real note on 2026-12-12 and read "...shell_exec.I've saved" — the
    // tool list ran straight into the next sentence. Per-fragment matches never see it.
    for (const over of [{}, { fullText: "" }, { toolsUsed: [], fullText: "" }]) {
      const r = classifyUserAbort(base(over));
      const note = r.response.content.slice(r.response.content.indexOf("🐢"));
      expect(note).toMatch(/\.\s/); // has sentence boundaries at all
      expect(note).not.toMatch(/\.[A-Z]/); // "…shell_exec.I've" is the defect
      expect(note).not.toMatch(/\s{2,}/); // no doubled spaces either
      expect(note.trim()).toBe(note);
    }
  });
});

describe("classifyUserAbort — everything that is not a watchdog stall (unchanged)", () => {
  it("a real Stop with work keeps the old silent delivery, with no stall note", () => {
    const r = classifyUserAbort(base({ e: stopErr(), stalledByWatchdog: false }));
    expect(r.response.content).toBe(PARTIAL);
    expect(r.response.provider).toBe("zai-coding");
    expect(r.response._userAborted).toBeFalsy();
  });

  it("a real Stop with no work stays a silent skip marker", () => {
    const r = classifyUserAbort(base({ e: stopErr(), stalledByWatchdog: false, toolsUsed: [], fullText: "" }));
    expect(r.response._userAborted).toBe(true);
    expect(r.response.content).toBeNull();
  });

  it("an ordinary error (no abort, no stall) still returns the flags only", () => {
    const r = classifyUserAbort(base({ e: new Error("fetch failed"), stalledByWatchdog: false }));
    expect(r.response).toBeUndefined();
    expect(r.isAbortError).toBe(false);
    expect(r.s3HasWork).toBe(true);
  });

  it("a watchdog stall BEFORE any work is still reported, never a silent skip", () => {
    const r = classifyUserAbort(base({ toolsUsed: [], fullText: "" }));
    expect(typeof r.response.content).toBe("string");
    expect(r.response.content).toMatch(/stall/i);
    expect(r.response._userAborted).toBeFalsy();
  });
});

describe("seam-11 (run-inner-catch-cascade.fire) — the production path, end to end", () => {
  const mustNotCascade = () => {
    throw new Error("cascade must not run when work already exists");
  };
  const seamCtx = () => ({
    e: new Error("no_progress_watchdog"),
    toolsUsed: TOOLS,
    fullText: PARTIAL,
    selected: { selectedEntry: { provider: "zai-coding", label: "glm-5.4" } },
    _cascadeAttempt: 0,
    MAX_CASCADE_ATTEMPTS: 3,
    logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    _watchdog: { isStalled: () => true },
    provider: "zai-coding",
    modelName: "glm-5.4",
    thinkText: "",
    _taskTimeoutHandle: null,
    _taskAbort: { signal: { reason: "no_progress_watchdog" } },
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
    buildCascadeSkipSet: mustNotCascade,
    resolveNextLabel: mustNotCascade,
    selectModel: mustNotCascade,
    applyCircuitBreaker: mustNotCascade,
    fullTextIsError: false,
  });

  it("hands the catch tail the stall note, so S3's 'Connection interrupted' is never reached", async () => {
    const r = await fire.call({}, seamCtx());
    expect(r.response).toBeTruthy();
    expect(r.response.content).toMatch(/stall/i);
    expect(r.response.content.startsWith(PARTIAL)).toBe(true);
    expect(r.response.toolsUsed).toEqual(TOOLS);
  });
});
