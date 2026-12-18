"use strict";

/**
 * P3-76 — the cascade must not die on the last key (Boss directive 2026-10-29).
 *
 * Boss: "David suddenly AI-errors with gpt-5.6-luna AGAIN — luna is one of the
 * last keys, so many keys before it can cascade and work. Why does it go to
 * OpenAI where I don't want it?"
 *
 * Fleet evidence (David, 2026-10-29 15:15:44 local, keep-alive.out):
 *   [IntRouter] LLM zai cooled down 15min — HTTP 429 (code 1302)
 *   [IntRouter] LLM failover → DeepSeek / deepseek-flash
 *   [IntRouter] LLM deepseek cooled down 15min — HTTP 429
 *   [IntRouter] LLM failover → OpenAI / gpt-5.6-luna
 *   → turn DIED: "Function tools with reasoning_effort are not supported for
 *     gpt-5.6-luna in /v1/chat/completions. To use function tools, use
 *     /v1/responses or set reasoning_effort to 'none'."
 *
 * TWO bugs, both in OUR code:
 *   A) buildReasoningParams injected reasoning_effort:"medium" for a model
 *      whose endpoint rejects the reasoning_effort+tools combo on
 *      chat/completions. We 400'd OURSELVES on the last-resort key.
 *   B) All 5 zai-coding keys shared one cooldown id (providerId "zai"), so one
 *      429 parked every sibling for 15 min and the cascade jumped the queue
 *      straight to the tail. Boss's working keys were never tried.
 */

const { buildReasoningParams, applyReasoningEffortQuirks } = require("../../ai/engine-helpers");

// Effective wire params = builder + quirk post-step (exactly what engine.js sends).
const wire = (provider, model, tools) =>
  applyReasoningEffortQuirks(provider, model, tools, buildReasoningParams(provider, model, tools));

describe("P3-76 — cascade must not die on the last key", () => {
  test("G1: gpt-5.x + tools sends reasoning_effort 'none' (provider's own guidance)", () => {
    expect(wire("openai", "gpt-5.6-luna", 3)).toEqual({ reasoning_effort: "none" });
    expect(wire("openai", "gpt-5.6-sol", 1)).toEqual({ reasoning_effort: "none" });
  });

  test("G2: o-series keeps 'medium' — that combo IS supported there", () => {
    expect(wire("openai", "o3", 3)).toEqual({ reasoning_effort: "medium" });
    expect(wire("openai", "o4-mini", 1)).toEqual({ reasoning_effort: "medium" });
  });

  test("G3: no tools → no reasoning params (unchanged)", () => {
    expect(wire("openai", "gpt-5.6-luna", 0)).toEqual({});
  });

  test("G4: non-openai providers untouched (unknown params may 400)", () => {
    expect(wire("zai", "glm-5.3", 5)).toEqual({});
    expect(wire("deepseek", "deepseek-flash", 5)).toEqual({});
  });

  test("G5: per-key cooldownId — sibling keys of one provider get unique ids", () => {
    const router = require("../../memory/internal-provider-router.js");
    const keys = [
      { provider: "zai-coding", key: "K1" },
      { provider: "zai-coding", key: "K2" },
      { provider: "zai-coding", key: "K3" },
      { provider: "deepseek", key: "K4" },
    ];
    router.scanKeys(keys, "zai-coding");
    const cands = router._debugLLMCandidates ? router._debugLLMCandidates() : null;
    if (!cands) {
      // No debug accessor: verify at source level that cooldownId is built per sibling.
      const fs = require("fs");
      const path = require("path");
      const src = fs.readFileSync(
        path.join(__dirname, "..", "..", "..", "src", "memory", "internal-provider-router.js"),
        "utf8",
      );
      expect(src).toMatch(/cooldownId: providerId \+ "#" \+ siblingIdx/);
      expect(src).toMatch(/_llmCooldown\.has\(cand\.cooldownId \|\| cand\.providerId\)/);
      return;
    }
    const ids = cands.map((c) => c.cooldownId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("G6: one key cooling does not skip its healthy sibling", () => {
    const router = require("../../memory/internal-provider-router.js");
    const keys = [
      { provider: "zai-coding", key: "K1" },
      { provider: "zai-coding", key: "K2" },
    ];
    router.scanKeys(keys, "zai-coding");
    // Cool ONLY the first candidate (its cooldownId), then ask for next.
    const first = router.getPreferredLLM();
    expect(first).toBeTruthy();
    const next = router.reportLLMFailure(first.cooldownId || first.providerId, "HTTP 429: Rate limit reached");
    // With per-key cooldown the sibling must be selected, not deepseek/openai.
    expect(next).toBeTruthy();
    expect(next.apiKey).toBe("K2");
  });
});
