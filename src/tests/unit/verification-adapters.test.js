/**
 * W2 — verifier-driven auto-escalation (verification-adapters wiring)
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A rung that self-reports success on a UI world must pass an independent
 *   verification gate before the orchestrator accepts it (fixes G9), and
 *   every failed attempt must leave a retrievable failure pattern (closes
 *   the P3a wiring gap), and a later success must mark those patterns
 *   recovered.
 *
 * Covers: wireVerification, makeVerifier (all 3 resolution paths),
 * makeClassifier (ingest), makeOnSuccess (markRecovered), orchestrator
 * setters (W2), and the full escalation+memory loop end-to-end.
 */

// Isolate failure-patterns storage BEFORE any require touches it.
process.env.YOY_DATA_DIR = require("os").tmpdir() + "/yoy-w2-test-" + Date.now();

const { describe, it, expect, beforeEach } = global;

const { AutomationOrchestrator } = require("../../runtime/automation/orchestrator.js");
const {
  wireVerification,
  makeVerifier,
  makeClassifier,
  makeOnSuccess,
} = require("../../runtime/automation/verification-adapters.js");
const failurePatterns = require("../../tools/failure-patterns.js");

let orch;

beforeEach(() => {
  orch = new AutomationOrchestrator();
});

/** Attempts that actually ran (unwired rungs are reported, not executed). */
function ran(res) {
  return res.attempts.filter((a) => a.status !== "unavailable");
}

/** A rung keyed "browser"-shaped object with needsVerification=true. */
function verifiedRungStub() {
  return {
    id: 4,
    key: "browser",
    label: "Browser CDP",
    world: "browser",
    needsVerification: true,
    autoEscalate: true,
    terminal: false,
  };
}

describe("W2: orchestrator setters", () => {
  it("exposes setVerifier / setClassifier / setOnSuccess (chainable)", () => {
    expect(typeof orch.setVerifier).toBe("function");
    expect(typeof orch.setClassifier).toBe("function");
    expect(typeof orch.setOnSuccess).toBe("function");
    const returned = orch.setVerifier(null).setClassifier(null).setOnSuccess(null);
    expect(returned).toBe(orch);
  });

  it("setVerifier accepts an object exposing verify()", async () => {
    const calls = [];
    orch.setVerifier({ verify: (ctx) => (calls.push(ctx), { verified: true }) });
    orch.register("builtin", async () => ({ success: true, output: 1 }));
    const res = await orch.execute({ action: "ping" }, { onlyRungs: ["builtin"] });
    expect(res.success).toBe(true);
    // builtin rung is needsVerification=false, so the verifier is NOT called
    expect(calls.length).toBe(0);
  });

  it("setVerifier(null) detaches", () => {
    orch.setVerifier(() => ({ verified: false }));
    expect(orch._verifier).not.toBeNull();
    orch.setVerifier(null);
    expect(orch._verifier).toBeNull();
  });
});

describe("W2: wireVerification contract", () => {
  it("attaches verifier + classifier + onSuccess in one call", () => {
    const out = wireVerification(orch, {});
    expect(out).toBe(orch);
    expect(orch._verifier).toBeTypeOf("function");
    expect(orch._classifier).toBeTypeOf("function");
    expect(orch._onSuccess).toBeTypeOf("function");
  });

  it("throws on missing orchestrator", () => {
    expect(() => wireVerification(null)).toThrow(/orchestrator required/);
  });

  it("throws on a pre-W2 orchestrator (no setters)", () => {
    const fake = { setVerifier: undefined };
    expect(() => wireVerification(fake)).toThrow(/setVerifier/);
  });
});

describe("W2: makeVerifier resolution paths", () => {
  it("path 1 — screenshot gate: no pixel change → verified:false", async () => {
    const actionVerifier = {
      captureBefore: async () => ({ captured: true, path: "/tmp/b.png" }),
      captureAfter: async () => ({ captured: true, path: "/tmp/a.png" }),
      verify: async () => ({ changed: false, changePercent: 0.1, shouldRetry: false }),
      reset: () => {},
    };
    const v = makeVerifier({ verifier: actionVerifier, takeScreenshot: async () => ({ path: "/tmp/x.png" }) });
    const verdict = await v({ rung: verifiedRungStub(), request: {}, result: { success: true } });
    expect(verdict.verified).toBe(false);
    expect(verdict.reason).toMatch(/no screen change/);
  });

  it("path 1 — screenshot gate: change detected → verified:true with source", async () => {
    const actionVerifier = {
      captureBefore: async () => ({ captured: true, path: "/tmp/b.png" }),
      captureAfter: async () => ({ captured: true, path: "/tmp/a.png" }),
      verify: async () => ({ changed: true, changePercent: 4.2 }),
      reset: () => {},
    };
    const v = makeVerifier({ verifier: actionVerifier, takeScreenshot: async () => ({ path: "/tmp/x.png" }) });
    const verdict = await v({ rung: verifiedRungStub(), request: {}, result: { success: true } });
    expect(verdict.verified).toBe(true);
    expect(verdict.source).toBe("screenshots");
  });

  it("path 1 — before-capture unavailable → falls through to request.verify()", async () => {
    const actionVerifier = {
      captureBefore: async () => ({ captured: false, path: null }),
      reset: () => {},
    };
    let requestChecked = false;
    const v = makeVerifier({ verifier: actionVerifier, takeScreenshot: async () => ({ path: "/tmp/x.png" }) });
    const verdict = await v({
      rung: verifiedRungStub(),
      request: { verify: async () => ((requestChecked = true), { verified: true }) },
      result: { success: true },
    });
    expect(requestChecked).toBe(true);
    expect(verdict.verified).toBe(true);
    expect(verdict.source).toBe("request");
  });

  it("path 2 — request.verify() rejects → verified:false", async () => {
    const v = makeVerifier({});
    const verdict = await v({
      rung: verifiedRungStub(),
      request: { verify: async () => ({ verified: false, reason: "dom still empty" }) },
      result: { success: true },
    });
    expect(verdict.verified).toBe(false);
    expect(verdict.reason).toMatch(/dom still empty/);
  });

  it("path 2 — request.verify() throws → verified:false (never fail-open on an explicit check)", async () => {
    const v = makeVerifier({});
    const verdict = await v({
      rung: verifiedRungStub(),
      request: {
        verify: async () => {
          throw new Error("boom");
        },
      },
      result: { success: true },
    });
    expect(verdict.verified).toBe(false);
    expect(verdict.reason).toMatch(/boom/);
  });

  it("path 3 — nothing available → trust (verified:true, source:trust)", async () => {
    const v = makeVerifier({});
    const verdict = await v({ rung: verifiedRungStub(), request: {}, result: { success: true } });
    expect(verdict.verified).toBe(true);
    expect(verdict.source).toBe("trust");
  });

  it("screenshot gate internal error → fail-open to request.verify(), never throws", async () => {
    const actionVerifier = {
      captureBefore: async () => {
        throw new Error("camera offline");
      },
      reset: () => {},
    };
    const v = makeVerifier({ verifier: actionVerifier, takeScreenshot: async () => ({ path: "/tmp/x.png" }) });
    const verdict = await v({
      rung: verifiedRungStub(),
      request: { verify: async () => ({ verified: true }) },
      result: { success: true },
    });
    expect(verdict.verified).toBe(true);
    expect(verdict.source).toBe("request");
  });
});

describe("W2: makeClassifier — failure memory", () => {
  it("ingests a packet per failed attempt with orchestrator/<rung> tool name", () => {
    const classify = makeClassifier({});
    classify({ rung: { key: "a11y" }, status: "failed", reason: "element not found" });
    const found = failurePatterns.search("orchestrator/a11y element not found", { limit: 5 });
    expect(found.success).toBe(true);
    expect(found.matchCount).toBeGreaterThan(0);
    const p = found.patterns[0];
    expect(p.tool).toBe("orchestrator/a11y");
    expect(p.error).toMatch(/element not found/);
  });

  it("never throws even if ingest breaks", () => {
    const classify = makeClassifier({});
    expect(() => classify(null)).not.toThrow();
    expect(() => classify({ rung: null, status: "error" })).not.toThrow();
  });
});

describe("W2: makeOnSuccess — recovery memory", () => {
  it("marks earlier failures recovered on same tool shape", async () => {
    const classify = makeClassifier({});
    classify({ rung: { key: "vision" }, status: "failed", reason: "template match timeout" });

    const hook = makeOnSuccess({});
    const out = await hook({ rung: { key: "vision" }, request: { status: "failed" }, elapsedMs: 12 });
    expect(out.marked).toBeGreaterThan(0);

    const found = failurePatterns.search("orchestrator/vision timeout", { limit: 5 });
    const recovered = found.patterns.filter((p) => p.recovered === true);
    expect(recovered.length).toBeGreaterThan(0);
  });

  it("never throws", async () => {
    const hook = makeOnSuccess({});
    await expect(hook(null)).resolves.toEqual({ marked: 0 });
  });
});

describe("W2: end-to-end — escalation gate + memory loop", () => {
  it("a rung failing verification is rejected, escalates, and leaves a pattern", async () => {
    const orch2 = new AutomationOrchestrator();
    wireVerification(orch2, {});

    // Rung 4 (browser): self-reports success but the caller's verify() rejects it.
    orch2.register("browser", async () => ({ success: true, output: "clicked" }));
    // Rung 5 (a11y): succeeds and passes verification (request.verify sees DOM change).
    orch2.register("a11y", async () => ({ success: true, output: "clicked-via-a11y" }));

    // Stateful verify: reject browser (1st call), accept a11y (2nd call) —
    // both rungs are needsVerification=true in the registry.
    let verifyCalls = 0;
    const res = await orch2.execute(
      {
        target: "app",
        action: "click",
        verify: async () => {
          verifyCalls += 1;
          return verifyCalls === 1 ? { verified: false, reason: "dom unchanged" } : { verified: true };
        },
      },
      { onlyRungs: ["browser", "a11y"] },
    );

    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("a11y"); // browser was rejected, a11y promoted
    const statuses = res.attempts.filter((a) => a.status !== "unavailable").map((a) => a.status);
    expect(statuses).toEqual(["unverified", "ok"]);

    // The rejected attempt left a failure pattern behind.
    const found = failurePatterns.search("orchestrator/browser dom unchanged", { limit: 5 });
    expect(found.matchCount).toBeGreaterThan(0);
  });

  it("verify:false option skips the gate entirely (manual override preserved from W1)", async () => {
    const orch2 = new AutomationOrchestrator();
    wireVerification(orch2, {});
    orch2.register("browser", async () => ({ success: true, output: "raw" }));

    const res = await orch2.execute(
      { target: "t", verify: async () => ({ verified: false }) },
      { onlyRungs: ["browser"], verify: false },
    );
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("browser");
  });

  it("full-suite regression: wiring does not change ladder order or contract", async () => {
    const orch2 = new AutomationOrchestrator();
    wireVerification(orch2, {});
    // Nothing registered → exhausted ladder, never throws, all unavailable.
    const res = await orch2.execute({});
    expect(res.success).toBe(false);
    expect(res.attempts.length).toBe(6); // 6 control rungs (learn excluded)
    expect(res.attempts.every((a) => a.status === "unavailable")).toBe(true);
  });
});
