/**
 * aco-b5.test.js — B5: ACO decision observability
 *
 * Proves ACO now emits ONE `[ACO] decision` INFO line per tier decision
 * (visible without YOY_DEBUG — the original 0-record bug), carrying topic,
 * utilization, tier, window source and the action taken; and exposes the
 * same action + windowSource on the return object.
 */
const logger = require("../../runtime/logger.js");
const { acoProcess } = require("../../runtime/sdk/aco.js");

describe("B5 — ACO decision observability", () => {
  afterEach(() => {
    if (vi.restoreAllMocks) vi.restoreAllMocks();
  });

  it("emits exactly one INFO `[ACO] decision` line with topic/util/tier/windowSource/action", () => {
    const spy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const res = acoProcess({
      contextUtilization: 0.85,
      history: [],
      newMessage: "hello",
      contextProfile: "balanced",
      contextWindow: 200000,
      topicId: "home",
      windowSource: "registry-client",
    });

    const lines = spy.mock.calls
      .map((c) => (typeof c[0] === "string" ? c[0] : ""))
      .filter((l) => l.includes("[ACO] decision"));

    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("topic=home");
    expect(lines[0]).toContain("util=85%");
    expect(lines[0]).toContain("windowSource=registry-client");
    expect(lines[0]).toMatch(/tier=(standard|extended|large|huge|massive)/);
    expect(lines[0]).toMatch(/action=(compress|no-op|reset)/);

    // Return object mirrors the decision
    expect(res.windowSource).toBe("registry-client");
    expect(res.action).toBe("compress"); // 85% > balanced effective (0.75 * 0.92 = 0.69)
  });

  it("action=no-op when utilization is below the effective target", () => {
    const low = acoProcess({ contextUtilization: 0.1, contextWindow: 200000, contextProfile: "balanced", history: [], newMessage: "x" });
    expect(low.action).toBe("no-op");
  });

  it("action=compress when utilization exceeds the effective target", () => {
    const high = acoProcess({ contextUtilization: 0.9, contextWindow: 200000, contextProfile: "balanced", history: [], newMessage: "x" });
    expect(high.action).toBe("compress");
  });

  it("action=reset at/above the 95% emergency threshold", () => {
    const r = acoProcess({ contextUtilization: 0.97, contextWindow: 200000, contextProfile: "balanced", history: [], newMessage: "x" });
    expect(r.action).toBe("reset");
    expect(r.needsReset).toBe(true);
    expect(r.resetReason).toContain("97%");
  });

  it("defaults windowSource to 'unknown' and topic to '?' when not supplied", () => {
    const spy = vi.spyOn(logger, "info").mockImplementation(() => {});
    const res = acoProcess({ contextUtilization: 0.5, contextWindow: 200000, contextProfile: "balanced", history: [], newMessage: "x" });
    const line = spy.mock.calls.map((c) => (typeof c[0] === "string" ? c[0] : "")).find((l) => l.includes("[ACO] decision"));
    expect(line).toContain("topic=?");
    expect(line).toContain("windowSource=unknown");
    expect(res.windowSource).toBe("unknown");
  });
});
