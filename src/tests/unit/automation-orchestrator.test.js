/**
 * Automation Orchestrator — unified ladder (W1)
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   A task must never dead-end and must never fail silently.
 *
 *   The ladder is fixed and ordered (no LLM judgement about "which layer"),
 *   every attempt is reported (including unwired rungs), and a failure at any
 *   rung automatically promotes to the next one instead of returning a false
 *   success. Regression guard for findings G1 / G2 / G9 of the 2026-09-25
 *   automation stack review.
 */
const { describe, it, expect, beforeEach } = global;

const Registry = require("../../runtime/automation/rung-registry.js");
const { AutomationOrchestrator, createOrchestrator } = require("../../runtime/automation/orchestrator.js");

let orch;

beforeEach(() => {
  orch = new AutomationOrchestrator();
});

/** Attempts that actually ran (unwired rungs are reported, not executed). */
function ran(res) {
  return res.attempts.filter((a) => a.status !== "unavailable");
}

describe("rung-registry: canonical ladder", () => {
  it("defines exactly 7 rungs with ascending unique ids", () => {
    const rungs = Registry.listRungs();
    expect(rungs.length).toBe(7);
    expect(rungs.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("has globally unique keys", () => {
    const keys = Registry.rungKeys();
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("uses only declared worlds", () => {
    for (const r of Registry.listRungs()) {
      expect(Registry.VALID_WORLDS).toContain(r.world);
    }
  });

  it("keeps the feedback rung (learn) out of the control ladder", () => {
    const controlKeys = Registry.listControlRungs().map((r) => r.key);
    expect(controlKeys).not.toContain(Registry.FEEDBACK_RUNG_KEY);
    expect(controlKeys.length).toBe(6);
  });

  it("marks the pixel-level vision rung as non-deterministic and verifiable", () => {
    const vision = Registry.getRung("vision");
    expect(vision.deterministic).toBe(false);
    expect(vision.needsVerification).toBe(true);
  });

  it("resolves rungs by key and by numeric id", () => {
    expect(Registry.getRung("a11y").id).toBe(5);
    expect(Registry.getRung(5).key).toBe("a11y");
    expect(Registry.getRungIndex("builtin")).toBe(0);
  });

  it("returns null / -1 for unknown rungs instead of throwing", () => {
    expect(Registry.getRung("nope")).toBeNull();
    expect(Registry.getRung(99)).toBeNull();
    expect(Registry.getRung(null)).toBeNull();
    expect(Registry.getRungIndex("nope")).toBe(-1);
    expect(Registry.isKnownRung("nope")).toBe(false);
  });

  it("exposes a prompt-safe ladder description", () => {
    const described = Registry.describeLadder();
    expect(described.length).toBe(7);
    expect(described[0]).toHaveProperty("key");
    expect(described[0]).toHaveProperty("typicalCostMs");
  });

  it("is immutable — the ladder cannot be mutated at runtime", () => {
    expect(Object.isFrozen(Registry.RUNGS)).toBe(true);
    expect(Object.isFrozen(Registry.RUNGS[0])).toBe(true);
    // Modules run in strict mode, so writing to the frozen array throws.
    expect(() => {
      Registry.RUNGS[0] = { key: "hacked" };
    }).toThrow(TypeError);
    expect(Registry.listRungs()[0].key).toBe("builtin");
  });
});

describe("orchestrator: handler registration", () => {
  it("rejects an unknown rung key at wire-up time", () => {
    expect(() => orch.register("does-not-exist", async () => ({ success: true }))).toThrow(/unknown rung key/);
  });

  it("rejects a non-function handler", () => {
    expect(() => orch.register("builtin", "nope")).toThrow(/must be a function/);
  });

  it("reports which rungs are wired and which are still missing", () => {
    orch.register("builtin", async () => ({ success: true }));
    expect(orch.registeredKeys()).toEqual(["builtin"]);
    expect(orch.unavailableKeys()).toContain("a11y");
  });

  it("unregister is idempotent", () => {
    orch.register("builtin", async () => ({ success: true }));
    expect(orch.unregister("builtin").has("builtin")).toBe(false);
    expect(orch.unregister("builtin").has("builtin")).toBe(false);
  });
});

describe("orchestrator: escalation behaviour", () => {
  it("uses the first available rung and stops there", async () => {
    const calls = [];
    orch.register("builtin", async () => {
      calls.push("builtin");
      return { success: true, output: "native" };
    });
    orch.register("cli", async () => {
      calls.push("cli");
      return { success: true, output: "cli" };
    });

    const res = await orch.execute({ action: "do-thing" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("builtin");
    expect(res.output).toBe("native");
    expect(calls).toEqual(["builtin"]);
  });

  it("promotes to the next rung when a rung reports failure", async () => {
    orch.register("builtin", async () => ({ success: false, error: "no native path" }));
    orch.register("cli", async () => ({ success: true, output: "cli-won" }));

    const res = await orch.execute({ action: "do-thing" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("cli");
    expect(res.escalated).toBe(1);
    // The unwired app-harness rung in between is reported, never hidden.
    expect(res.attempts.map((a) => a.status)).toEqual(["failed", "unavailable", "ok"]);
    expect(ran(res).map((a) => a.status)).toEqual(["failed", "ok"]);
  });

  it("promotes when a rung THROWS instead of swallowing the error (G9)", async () => {
    orch.register("builtin", async () => {
      throw new Error("boom");
    });
    orch.register("cli", async () => ({ success: true, output: "recovered" }));

    const res = await orch.execute({ action: "do-thing" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("cli");
    expect(ran(res)[0].status).toBe("error");
    expect(ran(res)[0].reason).toBe("boom");
  });

  it("reports reserved-but-unwired rungs instead of hiding them", async () => {
    orch.register("vision", async () => ({ success: true, output: "pixel" }));

    const res = await orch.execute({ action: "do-thing" });
    expect(res.attempts.slice(0, 5).map((a) => a.status)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(res.rung.key).toBe("vision");
  });

  it("skips a rung whose handler verifies as a no-op (verification miss)", async () => {
    const verifier = async ({ rung }) => ({
      verified: rung.key !== "a11y",
      reason: "screen unchanged",
    });
    orch = new AutomationOrchestrator({ verifier });
    orch.register("a11y", async () => ({ success: true, output: "clicked" }));
    orch.register("vision", async () => ({ success: true, output: "seen" }));

    const res = await orch.execute({ target: "CanvasApp", action: "click" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("vision");
    const a11yAttempt = res.attempts.find((a) => a.rung === "a11y");
    expect(a11yAttempt.status).toBe("unverified");
    expect(a11yAttempt.reason).toBe("screen unchanged");
  });

  it("treats a throwing verifier as a verification miss, not a crash", async () => {
    orch = new AutomationOrchestrator({
      verifier: async ({ rung }) => {
        if (rung.key === "browser") throw new Error("verifier exploded");
        return { verified: true };
      },
    });
    orch.register("browser", async () => ({ success: true, output: "dom" }));
    orch.register("vision", async () => ({ success: true, output: "pixel" }));

    const res = await orch.execute({ action: "click" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("vision");
    expect(res.attempts.find((a) => a.rung === "browser").reason).toBe("verifier exploded");
  });

  it("does not require verification for deterministic rungs", async () => {
    let verifyCalls = 0;
    orch = new AutomationOrchestrator({
      verifier: async () => {
        verifyCalls += 1;
        return { verified: false };
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "done" }));

    const res = await orch.execute({ action: "write-file" });
    expect(res.success).toBe(true);
    expect(verifyCalls).toBe(0);
  });

  it("returns a structured failure with full attempt history when the ladder is exhausted", async () => {
    orch.register("builtin", async () => ({ success: false, error: "nope" }));
    orch.register("cli", async () => ({ success: false, error: "still nope" }));

    const res = await orch.execute({ action: "impossible" });
    expect(res.success).toBe(false);
    expect(res.rung).toBeNull();
    expect(res.error).toBe("still nope");
    expect(ran(res).length).toBe(2);
    expect(res.attempts.some((a) => a.status === "unavailable")).toBe(true);
  });

  it("never throws on garbage input", async () => {
    for (const bad of [null, undefined, "string", 42, [], () => {}]) {
      const res = await orch.execute(bad);
      expect(res.success).toBe(false);
      expect(Array.isArray(res.attempts)).toBe(true);
    }
  });

  it("respects maxEscalations", async () => {
    orch = new AutomationOrchestrator({ maxEscalations: 1 });
    const calls = [];
    orch.register("builtin", async () => {
      calls.push("builtin");
      return { success: false, error: "x" };
    });
    orch.register("cli", async () => {
      calls.push("cli");
      return { success: true };
    });

    const res = await orch.execute({ action: "a" });
    expect(res.success).toBe(false);
    expect(calls).toEqual(["builtin"]);
  });

  it("honours skipRungs and onlyRungs", async () => {
    orch.register("builtin", async () => ({ success: true, output: "native" }));
    orch.register("cli", async () => ({ success: true, output: "cli" }));

    const skipped = await orch.execute({}, { skipRungs: ["builtin"] });
    expect(skipped.rung.key).toBe("cli");

    const only = await orch.execute({}, { onlyRungs: ["cli"] });
    expect(only.rung.key).toBe("cli");
  });

  it("supports an object-shaped verifier with a verify() method", async () => {
    orch = new AutomationOrchestrator({
      verifier: { verify: async () => ({ verified: true }) },
    });
    orch.register("a11y", async () => ({ success: true, output: "acted" }));

    const res = await orch.execute({ target: "Preview", action: "click" });
    expect(res.success).toBe(true);
    expect(res.rung.key).toBe("a11y");
  });
});

describe("orchestrator: learning loop + observability", () => {
  it("fires the learn rung and onSuccess hook after a verified success", async () => {
    const seen = [];
    orch = new AutomationOrchestrator({
      onSuccess: async ({ rung, output }) => {
        seen.push(`hook:${rung.key}:${output}`);
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "value-1" }));
    orch.register("learn", async ({ rung, output }) => {
      seen.push(`learn:${rung.key}:${output}`);
    });

    await orch.execute({ action: "x" });
    expect(seen).toEqual(["learn:builtin:value-1", "hook:builtin:value-1"]);
  });

  it("a broken learn hook cannot turn a success into a failure", async () => {
    orch = new AutomationOrchestrator({
      onSuccess: async () => {
        throw new Error("disk full");
      },
    });
    orch.register("builtin", async () => ({ success: true, output: "ok" }));
    orch.register("learn", async () => {
      throw new Error("recipe store missing");
    });

    const res = await orch.execute({ action: "x" });
    expect(res.success).toBe(true);
  });

  it("tracks run / success / failure / escalation counters", async () => {
    orch.register("builtin", async () => ({ success: false, error: "x" }));
    orch.register("cli", async () => ({ success: true }));

    await orch.execute({ action: "a" });
    const stats = orch.getStats();
    expect(stats.runs).toBe(1);
    expect(stats.successes).toBe(1);
    expect(stats.escalations).toBe(1);
    expect(stats.perRung.cli).toBe(1);

    orch.resetStats();
    expect(orch.getStats().runs).toBe(0);
  });

  it("survives a broken classifier", async () => {
    orch = new AutomationOrchestrator({
      classifier: () => {
        throw new Error("classifier down");
      },
    });
    orch.register("builtin", async () => ({ success: false, error: "x" }));
    orch.register("cli", async () => ({ success: true }));

    const res = await orch.execute({ action: "a" });
    expect(res.success).toBe(true);
  });

  it("exposes a chainable factory", () => {
    const o = createOrchestrator();
    expect(o.register("builtin", async () => ({}))).toBe(o);
  });
});
