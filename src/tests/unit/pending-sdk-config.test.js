"use strict";
/**
 * [Debt 31.1 2026-11-22] pending-sdk-config unit test (vitest-native).
 *
 * The module under test is logger-free/electron-free BY DESIGN (see its
 * header). Pins the core of debt-row 31.1 acceptance (i): a key saved when no
 * live SDK agent exists must be APPLIED when the agent appears — never
 * silently dropped, and never consumed by a failed/no-op attempt.
 */
import { describe, test, expect, beforeEach } from "vitest";
import psc from "../../chatroom/pending-sdk-config.js";

function freshAgent() {
  return {
    updateConfigCalls: [],
    updateConfig(cfg) {
      this.updateConfigCalls.push(cfg);
    },
  };
}

describe("pending-sdk-config [Debt 31.1]: key saved pre-relay-init is never lost", () => {
  beforeEach(() => psc._resetPendingSdkConfig());

  test("fresh module: no pending, apply is a bounded no-op", () => {
    expect(psc.hasPendingSdkConfig()).toBe(false);
    expect(psc.takeAndApplyPendingSdkConfig(freshAgent())).toEqual({ applied: false, error: null });
    expect(psc.hasPendingSdkConfig()).toBe(false);
  });

  test("set → has; apply delivers EXACT config object and consumes", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "k1" }], routing: { priorityList: ["openai:0"] } };
    psc.setPendingSdkConfig(cfg, "unit-test why");
    expect(psc.hasPendingSdkConfig()).toBe(true);
    const agent = freshAgent();
    const r = psc.takeAndApplyPendingSdkConfig(agent);
    expect(r.applied).toBe(true);
    expect(r.error).toBe(null);
    expect(r.why).toBe("unit-test why");
    expect(agent.updateConfigCalls[0]).toBe(cfg); // identity — same object the saver persisted
    expect(psc.hasPendingSdkConfig()).toBe(false); // consumed
  });

  test("second apply with nothing pending: bounded no-op, not an error", () => {
    expect(psc.takeAndApplyPendingSdkConfig(freshAgent())).toEqual({ applied: false, error: null });
  });

  test("apply with NO live agent does NOT consume — later agent still gets it", () => {
    const cfg = { apiKeys: [{ provider: "google", key: "g1" }] };
    psc.setPendingSdkConfig(cfg);
    const rNone = psc.takeAndApplyPendingSdkConfig(null);
    expect(rNone.applied).toBe(false);
    expect(rNone.error).toMatch(/no live SDK agent/);
    expect(psc.hasPendingSdkConfig()).toBe(true); // NOT consumed
    const agent = freshAgent();
    const r = psc.takeAndApplyPendingSdkConfig(agent);
    expect(r.applied).toBe(true);
    expect(agent.updateConfigCalls[0]).toBe(cfg);
  });

  test("agent without updateConfig fn: same not-consumed guard", () => {
    psc.setPendingSdkConfig({ apiKeys: [] });
    const r = psc.takeAndApplyPendingSdkConfig({});
    expect(r.applied).toBe(false);
    expect(r.error).toMatch(/no live SDK agent/);
    expect(psc.hasPendingSdkConfig()).toBe(true);
  });

  test("LAST pending wins (replace semantics — stale routing never applied)", () => {
    psc.setPendingSdkConfig({ apiKeys: [{ provider: "openai", key: "old" }] });
    const newer = { apiKeys: [{ provider: "anthropic", key: "new" }] };
    psc.setPendingSdkConfig(newer);
    const agent = freshAgent();
    expect(psc.takeAndApplyPendingSdkConfig(agent).applied).toBe(true);
    expect(agent.updateConfigCalls).toEqual([newer]);
  });

  test("throwing updateConfig: applied=false with the error string; pending consumed", () => {
    psc.setPendingSdkConfig({ apiKeys: [] }, "boom-case");
    const bad = {
      updateConfig() {
        throw new Error("yar exploded");
      },
    };
    const r = psc.takeAndApplyPendingSdkConfig(bad);
    expect(r.applied).toBe(false);
    expect(r.error).toMatch(/yar exploded/);
    expect(psc.hasPendingSdkConfig()).toBe(false); // attempted = consumed; warn owns the signal
  });

  test("why defaults when omitted; default survives the apply round-trip", () => {
    psc.setPendingSdkConfig({ apiKeys: [] });
    const r = psc.takeAndApplyPendingSdkConfig(freshAgent());
    expect(r.applied).toBe(true);
    expect(r.why).toMatch(/relay\.yar/);
  });
});
