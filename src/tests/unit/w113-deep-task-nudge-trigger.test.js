/**
 * W113 — Self-promote placement #2 (Launch Bible §7).
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The product had three separate half-built layers: the banner renderer (W91),
 * its boot + bridge (W105), and the referral bridge that fires on task
 * completion (W109). But NOTHING ever pushed the `entitlement-nudge` channel
 * after a successful Deep Task — `tool-executor.js` contains zero references to
 * it. So placement #2, the highest-converting self-promote moment in the whole
 * funnel, could never appear.
 *
 * These tests pin the four things that make that safe to ship:
 *   1. it fires exactly once, on real success only;
 *   2. it can never throw or block the billing signal it rides on;
 *   3. it never celebrates a failure or a refund;
 *   4. it decides nothing itself (no price, no quota, no trial length).
 */
import { describe, it, expect, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const MOD = path.join(ROOT, "account/deep-task-nudge-trigger.js");
const MAIN = path.join(ROOT, "main.js");
const PRELOAD = path.join(ROOT, "preload.js");

const { attachDeepTaskNudge, wasSuccessfulCompletion, NUDGE_CHANNEL } = require_(
  "../../account/deep-task-nudge-trigger.js",
);

const MOD_SRC = fs.readFileSync(MOD, "utf8");
const MAIN_SRC = fs.readFileSync(MAIN, "utf8");
// AME C160 declared amendment: initAccountSystem wiring moved main.js → src/ipc/account-system.js (byte-identical body)
const ACCT_SRC = fs.readFileSync(path.join(ROOT, "ipc", "account-system.js"), "utf8");
const PRELOAD_SRC = fs.readFileSync(PRELOAD, "utf8");

/** A gate good enough for the wrapper: records calls, returns a value. */
function makeGate(overrides = {}) {
  const calls = [];
  const gate = {
    calls,
    nudgeCalls: [],
    noteDeepTaskCompleted(opts = {}) {
      calls.push(opts);
      return { counted: true, used: 3, ...overrides.result };
    },
    getNudgeContext(opts = {}) {
      gate.nudgeCalls.push(opts);
      return {
        plan: "free",
        freeEndsAt: "2026-11-03T00:00:00.000Z",
        trialEndsAt: null,
        referralAwardedAt: null,
        referralCode: "ABC234",
        tasksCompletedToday: 3,
        justCompletedTask: opts.justCompletedTask === true,
        unlimited: false,
        now: 1_700_000_000_000,
      };
    },
    ...overrides.gate,
  };
  return gate;
}

describe("W113 · channel contract", () => {
  it("uses the exact channel the preload bridge listens on", () => {
    expect(NUDGE_CHANNEL).toBe("entitlement-nudge");
    // The renderer only hears this if the names match character-for-character.
    expect(PRELOAD_SRC).toContain('"entitlement-nudge"');
  });

  it("matches the gate method name the product actually emits", () => {
    // If the product ever renames the signal, this suite must fail loudly
    // rather than silently stop showing the banner again.
    expect(MOD_SRC).toContain("noteDeepTaskCompleted");
  });
});

describe("W113 · attach guards", () => {
  it("refuses a gate without the completion signal", () => {
    const r = attachDeepTaskNudge({ gate: {}, send: () => {} });
    expect(r.ok).toBe(false);
    expect(r.attached).toBe(false);
    expect(r.reason).toBe("gate_unavailable");
    expect(typeof r.detach).toBe("function");
  });

  it("refuses a null gate without throwing", () => {
    expect(() => attachDeepTaskNudge({ gate: null, send: () => {} })).not.toThrow();
    expect(attachDeepTaskNudge({ gate: null, send: () => {} }).ok).toBe(false);
  });

  it("refuses a missing sender but reports it honestly (not fatal)", () => {
    const gate = makeGate();
    const r = attachDeepTaskNudge({ gate });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("send_unavailable");
    // The gate must be left untouched — the meter still has to work.
    expect(gate.noteDeepTaskCompleted.name).toBe("noteDeepTaskCompleted");
  });

  it("is idempotent: a second attach never double-wraps", () => {
    const gate = makeGate();
    const send = vi.fn();
    const first = attachDeepTaskNudge({ gate, send });
    const second = attachDeepTaskNudge({ gate, send });
    expect(first.attached).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.attached).toBe(false);
    expect(second.reason).toBe("already_attached");

    gate.noteDeepTaskCompleted({ outcome: "completed" });
    expect(send).toHaveBeenCalledTimes(1); // not 2
  });
});

describe("W113 · fires on real success", () => {
  it("pushes the banner once with justCompletedTask: true", () => {
    const gate = makeGate();
    const sent = [];
    attachDeepTaskNudge({ gate, send: (ch, data) => sent.push({ ch, data }) });

    gate.noteDeepTaskCompleted({ outcome: "completed" });

    expect(sent).toHaveLength(1);
    expect(sent[0].ch).toBe("entitlement-nudge");
    expect(sent[0].data.justCompletedTask).toBe(true);
  });

  it("treats a legacy call with no options as a success", () => {
    const gate = makeGate();
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    gate.noteDeepTaskCompleted();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("passes the SAME clock instant to the context it bills from", () => {
    const gate = makeGate();
    const send = vi.fn();
    const NOW = 1_800_000_000_000;
    attachDeepTaskNudge({ gate, send, clock: () => NOW });
    gate.noteDeepTaskCompleted({ now: NOW });
    expect(gate.nudgeCalls[0].now).toBe(NOW);
  });

  it("falls back to the injected clock when the caller omits `now`", () => {
    const gate = makeGate();
    const send = vi.fn();
    const NOW = 1_900_000_000_000;
    attachDeepTaskNudge({ gate, send, clock: () => NOW });
    gate.noteDeepTaskCompleted({});
    expect(gate.nudgeCalls[0].now).toBe(NOW);
  });

  it("adds nothing to the payload — every field comes from the gate", () => {
    const gate = makeGate();
    const sent = [];
    attachDeepTaskNudge({ gate, send: (ch, d) => sent.push(d) });
    gate.noteDeepTaskCompleted({ outcome: "completed" });
    const data = sent[0];
    // Exactly the gate's own vocabulary, no renderer-invented keys.
    expect(Object.keys(data).sort()).toEqual(
      [
        "plan",
        "freeEndsAt",
        "trialEndsAt",
        "referralAwardedAt",
        "referralCode",
        "tasksCompletedToday",
        "justCompletedTask",
        "unlimited",
        "now",
      ].sort(),
    );
  });
});

describe("W113 · never celebrates a failure", () => {
  it("stays silent when the task failed", () => {
    const gate = makeGate();
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    gate.noteDeepTaskCompleted({ outcome: "failed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("stays silent when the task was capped / refunded", () => {
    const gate = makeGate();
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    gate.noteDeepTaskCompleted({ outcome: "capped" });
    expect(send).not.toHaveBeenCalled();
    gate.noteDeepTaskCompleted({ outcome: "refunded" });
    expect(send).not.toHaveBeenCalled();
  });

  it("stays silent when the task never ran", () => {
    const gate = makeGate();
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    gate.noteDeepTaskCompleted({ ran: false, outcome: "completed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("classifies outcomes the way the product does", () => {
    expect(wasSuccessfulCompletion({ outcome: "completed" })).toBe(true);
    expect(wasSuccessfulCompletion({ outcome: "success" })).toBe(true);
    expect(wasSuccessfulCompletion({})).toBe(true);
    expect(wasSuccessfulCompletion(null)).toBe(true);
    expect(wasSuccessfulCompletion({ outcome: "failed" })).toBe(false);
    expect(wasSuccessfulCompletion({ ran: false })).toBe(false);
  });
});

describe("W113 · cannot break the billing signal", () => {
  it("passes the original return value through verbatim", () => {
    const gate = makeGate({ result: { used: 4, remaining: 1 } });
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    const out = gate.noteDeepTaskCompleted({ outcome: "completed" });
    expect(out).toEqual({ counted: true, used: 4, remaining: 1 });
  });

  it("still returns normally when send throws", () => {
    const gate = makeGate();
    attachDeepTaskNudge({
      gate,
      send: () => {
        throw new Error("window destroyed");
      },
    });
    expect(() => gate.noteDeepTaskCompleted({ outcome: "completed" })).not.toThrow();
  });

  it("still returns normally when getNudgeContext throws", () => {
    const gate = makeGate({
      gate: {
        getNudgeContext() {
          throw new Error("counter exploded");
        },
      },
    });
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    expect(() => gate.noteDeepTaskCompleted({ outcome: "completed" })).not.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("still returns normally when the gate returns no context", () => {
    const gate = makeGate({
      gate: { getNudgeContext: () => null },
    });
    const send = vi.fn();
    attachDeepTaskNudge({ gate, send });
    expect(() => gate.noteDeepTaskCompleted({ outcome: "completed" })).not.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  it("calls the product's own signal exactly once per task", () => {
    const gate = makeGate();
    attachDeepTaskNudge({ gate, send: () => {} });
    gate.noteDeepTaskCompleted({ outcome: "completed" });
    gate.noteDeepTaskCompleted({ outcome: "completed" });
    expect(gate.calls).toHaveLength(2);
  });

  it("detach restores the original signal", () => {
    const gate = makeGate();
    const original = gate.noteDeepTaskCompleted;
    const send = vi.fn();
    const r = attachDeepTaskNudge({ gate, send });
    expect(r.detach()).toBe(true);
    expect(gate.noteDeepTaskCompleted).toBe(original);
    gate.noteDeepTaskCompleted({ outcome: "completed" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("W113 · decides nothing itself", () => {
  it("carries no price, quota or trial-length constant", () => {
    // Same guard style as W105/W110: wording and numbers live elsewhere.
    expect(MOD_SRC).not.toMatch(/\$\s?29\b/);
    expect(MOD_SRC).not.toMatch(/\$\s?290\b/);
    expect(MOD_SRC).not.toMatch(/\b14\b/);
    expect(MOD_SRC).not.toMatch(/\b30\b/);
    expect(MOD_SRC).not.toMatch(/dailyLimit/i);
    expect(MOD_SRC).not.toMatch(/FREE_DAILY_DEEP_TASK_LIMIT/);
  });

  it("does not import the billing or referral layers", () => {
    expect(MOD_SRC).not.toContain("stripe");
    expect(MOD_SRC).not.toContain("referral-manager");
    expect(MOD_SRC).not.toContain("plan-catalog");
  });
});

describe("W113 · production wiring in ipc/account-system.js (AME C160 extraction)", () => {
  it("requires the trigger module", () => {
    expect(ACCT_SRC).toContain("deep-task-nudge-trigger.js");
  });

  it("attaches it with the defensive sender", () => {
    expect(ACCT_SRC).toContain("attachDeepTaskNudge({ gate: g, send: _sendNudge })");
  });

  it("defines a sender that cannot reach the temporal dead zone", () => {
    // AME C160: the window now arrives via the host getter (absent pre-boot) — no TDZ.
    expect(ACCT_SRC).toContain("const _sendNudge = (channel, data) =>");
    expect(ACCT_SRC).toContain("isDestroyed()");
  });

  it("no longer swallows a failed attach", () => {
    // Before W113 this line logged only when r.ok — failures were invisible.
    expect(ACCT_SRC).not.toContain("if (r.ok) console.log(`[MAIN] Referral bridge ${r.reason}`);");
    expect(ACCT_SRC).toContain("(retrying)");
  });

  it("says so out loud when the gate never initialises", () => {
    expect(ACCT_SRC).toContain("gave up after");
  });
});
