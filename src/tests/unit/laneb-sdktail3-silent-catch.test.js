/**
 * [LaneB b22 2026-11-09] Pin tests — sdk state-layer silent-catch fixes (Bible §5).
 *
 * Pins three fixes against regression (someone re-silencing a catch):
 *   1. tool-result-offloader:87 — messages not JSON-serializable counted +
 *      warn-once; fail-open value "" UNCHANGED (estimate stays sys-only).
 *   2. tool-state:188 — AME facade require/createAME throw counted + warn-once;
 *      fail-open _ameFacade=null UNCHANGED (never rethrows, never degrades S).
 *   3. prepare-step-loop-nudges:42 — tool input not serializable counted +
 *      warn-once; fail-open fingerprint brief "" UNCHANGED (repeat guard still
 *      fires on tool-name alone).
 *
 * Zero-visibility-tax pins: healthy paths drive NO warn and NO counter.
 * Warn-once is single-flight per process (b21 rule): first hit warns, later
 * hits only count — asserted as warn<=1 across N failures, not one per test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const offloader = await import("../../../src/runtime/sdk/tool-result-offloader.js");
const toolState = await import("../../../src/runtime/sdk/tool-state.js");
const nudges = await import("../../../src/runtime/sdk/prepare-step-loop-nudges.js");

const cyc = {};
cyc.self = cyc;

describe("[LaneB b22] tool-result-offloader:87 — unserializable messages", () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it("circular messages keep the fail-open empty-string sizing (counted, not thrown)", () => {
    const before = offloader.__laneBOffloaderStats().unserializableMessageFailures;
    const out = offloader.estimateRequestTokens("system prompt", [{ role: "user", content: cyc }]);
    expect(out).toBe(offloader.estimateTokens("system prompt")); // msgs sized as ""
    expect(offloader.__laneBOffloaderStats().unserializableMessageFailures).toBe(before + 1);
  });

  it("warn is single-flight: first failure arms the flag, later ones only count", () => {
    const warnsBefore = warnSpy.mock.calls.length;
    const flagBefore = offloader.__laneBOffloaderStats().warnedUnserializableMessages;
    const cntBefore = offloader.__laneBOffloaderStats().unserializableMessageFailures;
    for (let i = 0; i < 3; i++) {
      expect(() => offloader.estimateRequestTokens("s", [{ bad: cyc }])).not.toThrow();
    }
    expect(offloader.__laneBOffloaderStats().unserializableMessageFailures).toBe(cntBefore + 3);
    expect(offloader.__laneBOffloaderStats().warnedUnserializableMessages).toBe(true);
    expect(warnSpy.mock.calls.length - warnsBefore).toBeLessThanOrEqual(1); // ≤1 ever, order-independent
    if (warnSpy.mock.calls.length > warnsBefore) {
      expect(String(warnSpy.mock.calls[warnSpy.mock.calls.length - 1][0])).toContain("not JSON-serializable");
    }
  });

  it("healthy messages: zero visibility tax (no counter growth, no warn)", () => {
    const before = offloader.__laneBOffloaderStats().unserializableMessageFailures;
    offloader.estimateRequestTokens("s", [{ role: "user", content: "正常訊息" }]);
    expect(offloader.__laneBOffloaderStats().unserializableMessageFailures).toBe(before);
    expect(warnSpy.mock.calls.length).toBe(0);
  });
});

describe("[LaneB b22] tool-state:188 — AME facade bind failure", () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
    toolState.__laneBSetAmeForTest(null);
    toolState.setExecutor(null, null); // unbind _dataDir, facade falls back to null
  });

  it("throwing AME module keeps facade null (fail-open) + counts + warns", () => {
    toolState.setExecutor(null, "/tmp/laneb-b22-ame-test"); // bind _dataDir so createAME runs
    toolState.__laneBSetAmeForTest({
      createAME() {
        throw new Error("torn ledger");
      },
    });
    toolState.__laneBResetAmeFacadeWarnForTest();
    warnSpy.mockClear();
    const before = toolState.__laneBAmeFacadeStats().ameBindFailures;
    expect(() => toolState.__laneBRebindAmeFacadeForTest()).not.toThrow();
    expect(toolState.__laneBAmeFacadeStats().ameBindFailures).toBe(before + 1);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("AME module require/createAME threw"))).toBe(true);
    expect(toolState.S._ameFacade).toBeNull(); // fail-open pinned
  });

  it("healthy rebind: zero visibility tax (no counter growth, no warn)", () => {
    toolState.setExecutor(null, "/tmp/laneb-b22-ame-test"); // bind _dataDir so createAME runs
    const mkd = {
      missionsDir: "/tmp/x",
      openMission() {
        return {};
      },
    };
    toolState.__laneBSetAmeForTest({ createAME: () => mkd });
    const before = toolState.__laneBAmeFacadeStats().ameBindFailures;
    const warned = toolState.__laneBAmeFacadeStats().warnedAmeBindFailure;
    toolState.__laneBRebindAmeFacadeForTest();
    expect(toolState.__laneBAmeFacadeStats().ameBindFailures).toBe(before);
    expect(toolState.__laneBAmeFacadeStats().warnedAmeBindFailure).toBe(warned);
    expect(toolState.S._ameFacade).toBe(mkd);
  });
});

describe("[LaneB b22] prepare-step-loop-nudges:42 — fingerprint serialize failure", () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it("unserializable input keeps empty-brief fingerprint — repeat guard STILL fires (fail-open pinned)", () => {
    const before = nudges.__laneBNudgeStats().fingerprintSerializeFailures;
    const steps = [{ toolCalls: [{ toolName: "shell_exec", input: cyc }] }];
    for (let i = 0; i < 8; i++) steps.push({ toolCalls: [{ toolName: "shell_exec", input: cyc }] });
    const out = nudges.detectTrueRepeatNudge(steps, 12);
    expect(nudges.__laneBNudgeStats().fingerprintSerializeFailures).toBeGreaterThan(before);
    expect(out).toContain("IDENTICAL command"); // guard semantics unchanged
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("not serializable"))).toBe(true);
  });

  it("serializable inputs: zero visibility tax", () => {
    const before = nudges.__laneBNudgeStats().fingerprintSerializeFailures;
    const steps = [{ toolCalls: [{ toolName: "read_file", input: { path: "/a" } }] }];
    expect(nudges.detectTrueRepeatNudge(steps, 3)).toBeNull();
    expect(nudges.__laneBNudgeStats().fingerprintSerializeFailures).toBe(before);
  });
});
