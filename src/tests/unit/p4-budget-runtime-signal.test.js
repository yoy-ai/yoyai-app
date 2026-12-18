// [P4 2026-12-01] Budget as a RUNTIME SIGNAL (plan row: "budget 變 runtime 信號").
// Gap being closed (verified on origin/main @18b0e880b): agent.js:186 has
// _getTokenBudget() but only LOADS the manager — it never consults it and the
// system prompt carries ZERO budget information on the SDK path. The relay
// path already injects formatForUSAP() (relay-prompt-methods.js:105); the SDK
// agent path is the hole.
//
// Contract under test:
//   1. src/runtime/sdk/budget-signal.js — buildBudgetSignal(manager) → "" or
//      "## TOKEN BUDGET STATUS\n…" (fail-open: null manager / any error → "").
//      Zero bytes for free / power_user / under the 70% gentle-awareness gate.
//   2. run-inner-request-preamble.js consults the manager and passes the
//      signal into buildSystemPromptAssembly.
//   3. system-prompt-assembly.js appends it AFTER the static base, with a
//      dedup guard (relay may already have injected the same heading).
//   4. Cache safety: "## TOKEN BUDGET STATUS" is already a registered
//      DYNAMIC_HEADING in prompt-cache-split.js, so the byte-stable cached
//      prefix is never touched by the growing used-token number.
import { describe, it, expect } from "vitest";
import { createRequire } from "module";
import { fileURLToPath } from "node:url";
import nodePath from "node:path";

const require = createRequire(import.meta.url);
const { buildBudgetSignal } = require("../../runtime/sdk/budget-signal");
const { buildSystemPromptAssembly } = require("../../runtime/sdk/system-prompt-assembly");
const { computePromptCacheSplit } = require("../../ai/prompt-cache-split");

const url = (p) => fileURLToPath(new URL(p, import.meta.url));
const read = (p) => require("node:fs").readFileSync(url(p), "utf8");

const mkManager = (over = {}) => ({
  formatForUSAP: () => over.usap ?? "",
  isWithinBudget: async () => over.consult ?? { allowed: true, reason: "Within budget", suggestedModel: null },
});

describe("P4 — budget runtime signal (pure)", () => {
  it("G1: null/absent manager → empty string (turn never depends on billing)", async () => {
    expect(await buildBudgetSignal(null)).toBe("");
    expect(await buildBudgetSignal(undefined)).toBe("");
  });

  it("G2: under the 70% gate / free tier → ZERO prompt bytes", async () => {
    expect(await buildBudgetSignal(mkManager())).toBe("");
  });

  it("G3: past 70% → one '## TOKEN BUDGET STATUS' block with the USAP line + consult", async () => {
    const mgr = mkManager({
      usap: "Token budget: 1.6M / 2M used (80%) — 9 days remaining in cycle",
    });
    const out = await buildBudgetSignal(mgr);
    expect(out.startsWith("## TOKEN BUDGET STATUS\n")).toBe(true);
    expect(out).toContain("80%");
    expect(out).toContain("Within budget");
  });

  it("G4: budget EXHAUSTED is surfaced even when the USAP line is empty", async () => {
    const mgr = mkManager({
      consult: {
        allowed: false,
        reason: "Monthly token budget exhausted — please top up or wait for next cycle",
        suggestedModel: "local",
      },
    });
    const out = await buildBudgetSignal(mgr);
    expect(out.startsWith("## TOKEN BUDGET STATUS\n")).toBe(true);
    expect(out).toContain("NOT allowed");
    expect(out).toContain("exhausted");
  });

  it("G5: manager methods throwing → fail-open empty string", async () => {
    const boom = {
      formatForUSAP: () => {
        throw new Error("read error");
      },
      isWithinBudget: async () => {
        throw new Error("io");
      },
    };
    expect(await buildBudgetSignal(boom)).toBe("");
  });
});

describe("P4 — budget runtime signal (assembly integration)", () => {
  const asmOpts = (extra = {}) => ({
    text: "please review the deployment pipeline status for tonight",
    finalSystemPrompt: "BASE-MARK static identity prompt",
    dnaInjection: "",
    dciMemBlockText: "",
    isTrivialMessage: () => false,
    getBrief: async () => "KB BRIEF",
    logger: { debug: () => {} },
    ...extra,
  });

  it("G6: budgetSignal is appended AFTER the static base, exactly once", async () => {
    const signal =
      "## TOKEN BUDGET STATUS\nToken budget: 1.6M / 2M used (80%) — 9 days remaining in cycle\nConsult: allowed — Within budget";
    const { effectiveSystemPrompt } = await buildSystemPromptAssembly(asmOpts({ budgetSignal: signal }));
    expect(effectiveSystemPrompt).toContain("BASE-MARK static identity prompt");
    expect(effectiveSystemPrompt.indexOf("BASE-MARK")).toBeLessThan(
      effectiveSystemPrompt.indexOf("TOKEN BUDGET STATUS"),
    );
    expect(effectiveSystemPrompt.split("TOKEN BUDGET STATUS").length - 1).toBe(1);
  });

  it("G7: dedup guard — relay already injected the heading → SDK signal dropped", async () => {
    const signal = "## TOKEN BUDGET STATUS\nSDK side duplicate";
    const { effectiveSystemPrompt } = await buildSystemPromptAssembly(
      asmOpts({
        finalSystemPrompt: "BASE-MARK\n\n## TOKEN BUDGET STATUS\nToken budget: relay already said this",
        budgetSignal: signal,
      }),
    );
    expect(effectiveSystemPrompt.split("TOKEN BUDGET STATUS").length - 1).toBe(1);
    expect(effectiveSystemPrompt).toContain("relay already said this");
    expect(effectiveSystemPrompt).not.toContain("SDK side duplicate");
  });

  it("G8: no budgetSignal → prompt byte-identical to today (no weakening)", async () => {
    const a = await buildSystemPromptAssembly(asmOpts());
    const b = await buildSystemPromptAssembly(asmOpts({ budgetSignal: "" }));
    expect(a.effectiveSystemPrompt).toBe(b.effectiveSystemPrompt);
    expect(a.effectiveSystemPrompt).not.toContain("TOKEN BUDGET STATUS");
  });
});

describe("P4 — budget runtime signal (wiring + cache safety)", () => {
  it("G9: run-inner-request-preamble.js consults budget-signal and forwards it", () => {
    const src = read("../../runtime/sdk/run-inner-request-preamble.js");
    expect(src).toContain('require("./budget-signal")');
    expect(src).toContain("budgetSignal");
    expect(src).toContain("_getTokenBudget");
  });

  it("G10: system-prompt-assembly.js accepts and appends budgetSignal", () => {
    const src = read("../../runtime/sdk/system-prompt-assembly.js");
    expect(src).toContain("budgetSignal");
    expect(src).toContain("TOKEN BUDGET STATUS");
  });

  it("G11: the budget heading splits the cache — growing numbers never bust the prefix", () => {
    const base = "X".repeat(400) + " static identity";
    const prompt = base + "\n\n## TOKEN BUDGET STATUS\nToken budget: 1.6M / 2M used (80%)";
    const split = computePromptCacheSplit(prompt);
    expect(split.splitAt).toBeGreaterThan(0);
    expect(split.prefix).not.toContain("TOKEN BUDGET STATUS");
    expect(split.tail).toContain("TOKEN BUDGET STATUS");
    expect(split.cacheable).toBe(true); // 416-byte prefix > MIN_CACHEABLE_PREFIX
  });
});
