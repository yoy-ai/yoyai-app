import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ACTIVATION_THRESHOLD,
  DEFAULT_MIN_SAMPLE,
  GATE_DAY,
  REMEDY,
  normaliseCounts,
  computeActivation,
  checkActivation,
} from "../../account/activation-gate.js";
import { rollup } from "../../account/admin-launch-readiness.js";

/**
 * W133 — ACTIVATION LAUNCH GATE (activation-gate.js, Bible §10).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Bible §10 is the only launch rule with a hard brake on it:
 *
 *   "Day 60: if activation rate < 30% → STOP marketing, fix onboarding first.
 *    80% of potential revenue evaporates in onboarding, not marketing."
 *
 * The launch-readiness audit shipped in W116/W117 with five checks, and all
 * five answer "is the machinery wired?". Not one of them could answer "do new
 * users actually GET value?", so the §10 brake physically could not fire. This
 * suite pins the gate itself, and pins the two failure modes that make a gate
 * worthless:
 *
 *   A. A FALSE "READY" — declaring go on zero data, or on 3 installs out of 7.
 *      A gate that waves you through on no evidence is more dangerous than no
 *      gate, because it launders a bad decision into an official verdict.
 *   B. A FALSE "BLOCKED" — shouting STOP on noise, which trains the operator
 *      to ignore the panel (the exact W117 lesson).
 *
 * It also pins the doctrine shared with every other surface in this
 * workstream: MISSING DATA IS A TODO, NEVER AN ERROR (Bible §5 "never silent").
 */

const ROOT = path.resolve(__dirname, "../../..");
const READINESS_SRC = fs.readFileSync(path.join(ROOT, "src/account/admin-launch-readiness.js"), "utf8");

function counts(installed, signedIn, firstDeepTask) {
  return { installed, signedIn, firstDeepTask };
}

// The row shape the audit's OTHER five checks emit when they pass. It was
// hand-copied nine times across the three rollup() fixtures below, so each
// fixture owned the shape; `verdict: "ready"` is rollup()'s input contract,
// not fixture data, and must have exactly one owner.
const readyCheck = (id) => ({ id, verdict: "ready" });

describe("W133 — the §10 threshold is locked", () => {
  it("ACTIVATION_THRESHOLD is exactly 30% (Bible §10, not tunable)", () => {
    expect(ACTIVATION_THRESHOLD).toBe(0.3);
  });

  it("the Day-60 decision point is recorded", () => {
    expect(GATE_DAY).toBe(60);
  });

  it("the sample guard is an engineering guard, kept separate from the business rule", () => {
    // Deliberately NOT derived from the threshold — one is statistics, one is
    // Boss-locked pricing-era policy, and conflating them hides a drift.
    expect(DEFAULT_MIN_SAMPLE).toBe(100);
    expect(DEFAULT_MIN_SAMPLE).not.toBe(Math.round(ACTIVATION_THRESHOLD * 100));
  });

  it("the remedy states the actual instruction, not a vague warning", () => {
    expect(REMEDY).toMatch(/STOP marketing/i);
    expect(REMEDY).toMatch(/onboarding/i);
  });
});

describe("W133 — activation is defined as FIRST DEEP TASK, not signup", () => {
  it("uses the first-deep-task count as the numerator", () => {
    const r = computeActivation(counts(1000, 900, 400), { minSample: 100 });
    // 400/1000, NOT 900/1000 — signup is not activation.
    expect(r.ratePct).toBe(40);
    expect(r.detail.firstDeepTask).toBe(400);
  });

  it("states the stage definition so nobody re-defines it silently later", () => {
    const r = computeActivation(counts(200, 150, 80), { minSample: 100 });
    expect(r.detail.stageDefinition).toMatch(/FIRST deep task/i);
  });

  it("treats a heavy-signup / zero-deep-task product as a hard failure, not a success", () => {
    // 1000 signups, 0 first deep tasks. Vanity metric says "great"; §10 says stop.
    const r = computeActivation(counts(1000, 1000, 0), { minSample: 100 });
    expect(r.verdict).toBe("blocked");
    expect(r.ratePct).toBe(0);
  });
});

describe("W133 — the decision boundary behaves exactly at 30%", () => {
  it("blocks below the threshold and speaks the remedy", () => {
    const r = computeActivation(counts(1000, 700, 299), { minSample: 100 });
    expect(r.verdict).toBe("blocked");
    expect(r.instruction).toBe(REMEDY);
    expect(r.headline).toMatch(/below the §10 gate/i);
    expect(r.todos).toContain(REMEDY);
  });

  it("passes exactly AT the threshold (>= 30%, not > 30%)", () => {
    const r = computeActivation(counts(1000, 700, 300), { minSample: 100 });
    expect(r.verdict).toBe("ready");
    expect(r.ratePct).toBe(30);
    expect(r.instruction).toBe(null);
  });

  it("clears comfortably above the threshold", () => {
    const r = computeActivation(counts(500, 400, 260), { minSample: 100 });
    expect(r.verdict).toBe("ready");
    expect(r.ratePct).toBe(52);
  });

  it("blocks just one activation short of the boundary", () => {
    const r = computeActivation(counts(100, 60, 29), { minSample: 100 });
    expect(r.verdict).toBe("blocked");
    expect(r.ratePct).toBe(29);
  });

  it("never returns an empty verdict or a silent result", () => {
    for (const input of [counts(1000, 500, 100), counts(10, 2, 1), {}, null]) {
      const r = computeActivation(input, { minSample: 100 });
      expect(["ready", "warning", "blocked"]).toContain(r.verdict);
      expect(typeof r.headline).toBe("string");
      expect(r.headline.length).toBeGreaterThan(10);
    }
  });
});

describe("W133 — NEVER A FALSE 'READY' (the whole point of the gate)", () => {
  it("no data at all is a TODO warning, never ready and never a crash", () => {
    const r = computeActivation({}, { minSample: 100 });
    expect(r.verdict).toBe("warning");
    expect(r.rate).toBe(null);
    expect(r.todos.join(" ")).toMatch(/OPEN WIRING \(data\)/);
  });

  it("a null / undefined / garbage source never claims readiness", () => {
    for (const src of [null, undefined, "nonsense", 42, []]) {
      const r = computeActivation(src, { minSample: 100 });
      expect(r.verdict).not.toBe("ready");
    }
  });

  it("zero installs divides by zero safely instead of producing Infinity/NaN", () => {
    const r = computeActivation(counts(0, 0, 0), { minSample: 100 });
    expect(r.verdict).toBe("warning");
    expect(r.rate).toBe(null);
    expect(r.ratePct).toBe(null);
    expect(Number.isNaN(r.rate)).toBe(false);
  });

  it("a tiny but perfect sample is directional only — NOT a pass", () => {
    // 7 installs, 3 activated = 43%. Over threshold, but statistically noise.
    const r = computeActivation(counts(7, 5, 3), { minSample: 100 });
    expect(r.verdict).toBe("warning");
    expect(r.ratePct).toBe(42.9);
    expect(r.todos.join(" ")).toMatch(/Sample too small/i);
  });

  it("a catastrophic rate on a small sample is still just directional (no shouting yet)", () => {
    const r = computeActivation(counts(9, 1, 0), { minSample: 100 });
    expect(r.verdict).toBe("warning");
    expect(r.headline).toMatch(/directional only/i);
  });

  it("every non-ready verdict carries at least one actionable todo", () => {
    // The sample must EXERCISE the non-ready branch. Guarding the assertion with
    // `if (verdict !== "ready")` made this test unfalsifiable: a regression that
    // returned "ready" for all four inputs ran zero assertions and stayed green —
    // i.e. the suite could not detect the very false-READY it exists to catch.
    const results = [{}, counts(0, 0, 0), counts(10, 5, 1), counts(1000, 500, 10)].map((input) =>
      computeActivation(input, { minSample: 100 }),
    );
    const nonReady = results.filter((r) => r.verdict !== "ready");
    expect(nonReady.length).toBe(results.length);
    for (const r of nonReady) expect(r.todos.length).toBeGreaterThan(0);
  });
});

describe("W133 — payload tolerance (the data will arrive from somewhere)", () => {
  it("accepts the obvious alias spellings for each stage", () => {
    const a = computeActivation({ installs: 200, signups: 150, activated: 80 }, { minSample: 100 });
    const b = computeActivation(
      { machines: 200, accounts: 150, first_deep_task: 80 },
      {
        minSample: 100,
      },
    );
    expect(a.rate).toBe(b.rate);
    expect(a.ratePct).toBe(40);
  });

  it("parses numbers written with separators or as strings", () => {
    const r = computeActivation(
      { installed: "1,200", signedIn: "900", firstDeepTask: " 420 " },
      {
        minSample: 100,
      },
    );
    expect(r.detail.installed).toBe(1200);
    expect(r.detail.firstDeepTask).toBe(420);
    expect(r.ratePct).toBe(35);
  });

  it("clamps a broken funnel (activated > installed) and says so", () => {
    const r = computeActivation(counts(100, 90, 500), { minSample: 100 });
    expect(r.detail.firstDeepTask).toBeLessThanOrEqual(100);
    expect(r.todos.join(" ")).toMatch(/funnel integrity/i);
  });

  it("does not evaluate an unclamped rate above 100%", () => {
    const r = computeActivation(counts(100, 90, 500), { minSample: 100 });
    expect(r.rate).toBeLessThanOrEqual(1);
  });

  it("normaliseCounts reports which stages were actually supplied", () => {
    const { supplied } = normaliseCounts({ installed: 10 });
    expect(supplied.installed).toBe(true);
    expect(supplied.firstDeepTask).toBe(false);
  });
});

describe("W133 — readiness-audit adapter contract", () => {
  it("returns the same {id, verdict, todos, detail} shape as every other check", () => {
    const c = checkActivation({ activation: counts(1000, 700, 299) });
    expect(c.id).toBe("activation");
    expect(c.verdict).toBe("blocked");
    expect(Array.isArray(c.todos)).toBe(true);
    expect(typeof c.detail).toBe("object");
  });

  it("surfaces the headline and the instruction for the operator panel", () => {
    const c = checkActivation({ activation: counts(1000, 700, 100) });
    expect(c.detail.headline).toMatch(/Activation/);
    expect(c.detail.instruction).toBe(REMEDY);
    expect(c.detail.thresholdPct).toBe(30);
  });

  it("reads counts from an injected source function", () => {
    const c = checkActivation({ activationSource: () => counts(400, 300, 200) });
    expect(c.verdict).toBe("ready");
    expect(c.detail.installed).toBe(400);
  });

  it("a crashing source degrades to warning, it does not take the audit down", () => {
    const c = checkActivation({
      activationSource: () => {
        throw new Error("supabase exploded");
      },
    });
    expect(c.verdict).toBe("warning");
    expect(c.todos.join(" ")).toMatch(/fail-open/);
  });

  it("no deps at all is a warning with a TODO, not a throw", () => {
    const c = checkActivation();
    expect(c.verdict).toBe("warning");
    expect(c.todos.length).toBeGreaterThan(0);
  });

  it("honours a per-call threshold override without mutating the locked constant", () => {
    const c = computeActivation(counts(1000, 700, 350), { minSample: 100, threshold: 0.5 });
    expect(c.verdict).toBe("blocked");
    expect(ACTIVATION_THRESHOLD).toBe(0.3);
  });
});

describe("W133 — wiring: the gate is actually part of the launch audit", () => {
  it("admin-launch-readiness registers an 'activation' check", () => {
    // W135: the flag flipped false -> true because the check now RESOLVES its
    // own counts (activation-funnel-source.js) before judging them, and that
    // resolution may await the Supabase RPC. It must stay in the jobs table and
    // must stay awaited — a sync call would push a Promise into `checks`.
    expect(READINESS_SRC).toMatch(/\["activation", checkActivation, true\]/);
  });

  it("the adapter is exported so callers cannot bypass it", () => {
    expect(READINESS_SRC).toMatch(/^\s*checkActivation,\s*$/m);
  });

  it("the gate delegates the threshold to activation-gate.js (one source of truth)", () => {
    expect(READINESS_SRC).toMatch(/require\("\.\/activation-gate\.js"\)/);
    // The 0.3 must NOT be re-typed into the aggregator.
    expect(READINESS_SRC).not.toMatch(/0\.3(?![\d])/);
  });

  it("an activation blocker makes the whole launch verdict NOT ready", () => {
    const summary = rollup([
      ...["stripe", "entitlements", "referral", "supabase", "signup"].map(readyCheck),
      checkActivation({ activation: counts(1000, 700, 100) }),
    ]);
    expect(summary.verdict).toBe("blocked");
    expect(summary.readyToLaunch).toBe(false);
    expect(summary.blockedCount).toBe(1);
  });

  it("a warning-only activation result keeps launch out of 'ready' but not blocked", () => {
    const summary = rollup([
      ...["stripe", "entitlements"].map(readyCheck),
      checkActivation({ activation: counts(8, 6, 5) }),
    ]);
    expect(summary.verdict).toBe("warning");
    expect(summary.readyToLaunch).toBe(false);
  });

  it("a clearing activation result lets an otherwise-clean audit go ready", () => {
    const summary = rollup([
      ...["stripe", "entitlements"].map(readyCheck),
      checkActivation({ activation: counts(1000, 900, 450) }),
    ]);
    expect(summary.verdict).toBe("ready");
    expect(summary.readyToLaunch).toBe(true);
  });
});
