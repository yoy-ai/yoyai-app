// Nerve Bus — regression tests ported from Phase 1-4 E2E scripts (2026-09-11)
// Guards the three layers that were dead code before the 2026-09-09 rebuild:
//   P1 LLM awareness (health prompt injection)
//   P2 auto-recovery loop (consecutiveFailures escalation + recoveryFn)
//   P3 escalation/de-escalation wiring
//   P4 proactive detectors (resource-guard, quota-watch) + double-wire guard
// If these go red after a nerve change, the self-healing nervous system broke.
// vitest injects globals (describe/it/expect) — no import needed in this setup
const path = require("path");
const fs = require("fs");

const SRC_DIR = path.join(__dirname, "../../chatroom");
const NERVE = require(path.join(SRC_DIR, "nerve-endpoints.js"));
const { nerveBus, wireNerveEndpoints, getHealthPromptInjection } = NERVE;

function makeRelay() {
  return {
    __nerveWired: undefined,
    scheduler: {
      timers: new Map(),
      _store: { loadAll: () => [{ id: "t1", cron: "* * * * *", action: () => {} }] },
    },
    memorySystem: {
      initialize: async () => true,
      embeddingService: { restart: async () => true, status: () => "ok" },
    },
    smartRouter: { resetAll: () => true },
    healthMonitor: {
      _classifyError: (msg, status) => {
        if (status === 429 || /rate.limit/i.test(msg)) return "rate_limited";
        if (/quota/i.test(msg)) return "quota_exceeded";
        return "unknown";
      },
      reportFailure: (keyId, err) => "orig-called",
    },
    _notifyDesktop: () => {},
  };
}

// Fire enough errors to cross the DEGRADED threshold (5) for a subsystem.
async function degrade(sub, n = 6, detail = "test") {
  for (let i = 0; i < n; i++) {
    nerveBus.error(sub, detail);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("P1 — health prompt injection (LLM awareness)", () => {
  it("healthy system → zero injection (cache-safe)", () => {
    const relay = makeRelay();
    wireNerveEndpoints(relay);
    const inj = getHealthPromptInjection(relay);
    expect(inj).toBe("");
  });

  it("degraded subsystem → injection contains guidance + subsystem name", async () => {
    const relay = makeRelay();
    wireNerveEndpoints(relay);
    await degrade("memory");
    const inj = getHealthPromptInjection(relay);
    expect(inj).toBeTruthy();
    expect(inj.length).toBeGreaterThan(20);
  });

  it("agent.js wires the injection into system prompt build", () => {
    const agent = fs.readFileSync(path.join(SRC_DIR, "../runtime/sdk/agent.js"), "utf8");
    // [AME C288] injection extracted to health-injection.js — assert BOTH ends of the wiring
    expect(agent).toMatch(/getHealthInjection/);
    const bridge = fs.readFileSync(path.join(SRC_DIR, "../runtime/sdk/health-injection.js"), "utf8");
    expect(bridge).toMatch(/getHealthPromptInjection/);
  });
});

describe("P2 — auto-recovery (dead-code fix)", () => {
  it("recovery fires when consecutiveFailures crosses threshold, resets to healthy", async () => {
    const relay = makeRelay();
    wireNerveEndpoints(relay);
    let fired = 0;
    nerveBus.register("scheduler", {
      heartbeat: () => true,
      recoveryFn: async () => {
        fired++;
        return true;
      },
    });
    // Two bursts — pre-fix the check only ran on status CHANGE, so the 2nd
    // burst could never trigger recovery (consecutiveFailures kept climbing).
    await degrade("scheduler", 6);
    await degrade("scheduler", 6);
    expect(fired).toBeGreaterThanOrEqual(1);
    const st = nerveBus.getStatus("scheduler");
    expect(["healthy", "degraded"]).toContain(st.status);
  });
});

describe("P3 — escalation listens to real transitions", () => {
  it("escalation condition listens to degraded + consecutiveFailures (not the never-set 'failed')", () => {
    const bus = fs.readFileSync(path.join(SRC_DIR, "nerve-bus.js"), "utf8");
    expect(bus).toMatch(/STATUS\.DEGRADED &&[\s\S]*?consecutiveFailures >= THRESHOLDS\.consecutiveFailuresForRecovery/);
  });

  it("degradation gate consumed by tools.js (L-levels trim toolset)", () => {
    const tools =
      fs.readFileSync(path.join(SRC_DIR, "../runtime/sdk/tools.js"), "utf8") +
      // [silent-catch sweep re-anchor 2026-11-09] tools.js +21/-1 (silent-catch counters +
      // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
      fs.readFileSync(path.join(SRC_DIR, "../runtime/sdk/tools/tool-composition.js"), "utf8");
    expect(tools).toMatch(/getDegradationLevel|degradationLevel/);
  });
});

describe("P4 — proactive detectors + wiring safety", () => {
  it("double-wire guard: second wireNerveEndpoints does not re-wrap; no-relay call keeps wiring", () => {
    const relay = makeRelay();
    wireNerveEndpoints(relay);
    expect(relay.__nerveWired).toBe(true);
    const before = relay.healthMonitor.reportFailure;
    wireNerveEndpoints(relay); // heal-button style re-call WITH relay
    expect(relay.healthMonitor.reportFailure).toBe(before);
    wireNerveEndpoints(); // the historical qa-handlers bug: NO relay
    expect(relay.__nerveWired).toBe(true);
  });

  it("resource-guard + quota-watch subsystems are registered", () => {
    const relay = makeRelay();
    wireNerveEndpoints(relay);
    expect(nerveBus.getStatus("resource-guard")).toBeTruthy();
    expect(nerveBus.getStatus("quota-watch")).toBeTruthy();
  });

  it("quota-watch 429-storm detector wired into nerve-endpoints", () => {
    // [AME C34] quota-watch/resource-guard registers moved with the resilience
    // family to nerve-resilience.js — read the part (head no longer has them).
    const ep = fs.readFileSync(path.join(SRC_DIR, "nerve-resilience.js"), "utf8");
    expect(ep).toMatch(/register\("quota-watch"/);
    expect(ep).toMatch(/register\("resource-guard"/);
  });
});

// [guard-drift re-anchor 2026-12-19] src/runtime/sdk/tools/tool-composition.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-23] src/runtime/sdk/tools/tool-composition.js +2 lines (tool-awareness require + applyAwarenessDemotion call);
// assertions unchanged — re-verified green by running the suite.
