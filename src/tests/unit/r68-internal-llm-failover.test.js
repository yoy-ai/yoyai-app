/**
 * R68 — internal LLM runtime failover must rotate on hard failure.
 *
 * FAIL-FIRST PROOF (regression for the bug fixed 2026-10-19):
 * internal-provider-router picked `_llmProvider` ONCE at startup and never
 * rotated it. When that key ran out of credit mid-session, every internal
 * service (summarizer, fact extraction, topic detection, reflection) failed
 * silently — exactly the 25-day silent starvation seen 8/24–9/18.
 *
 * Boss directive 2026-10-19: keep the SAME startup-ordered candidate list, cool
 * a failing provider for 15 minutes, rotate to the next one. Deliberately
 * simple: no live cross-provider price polling, no per-turn re-selection, no
 * priority re-ranking — those are what make routing fragile.
 *
 * Uses Vitest globals (describe/it/expect) — matches sibling unit tests.
 * No network calls: fake keys only.
 */
const router = require("../../memory/internal-provider-router");

const FAKE_KEYS = [
  { provider: "groq", key: "gsk_fake_test_key_aaaaaaaaaaaaaaaaaaaaaaaa", endpoint: null },
  {
    provider: "deepseek",
    key: "sk-fake_test_key_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    endpoint: null,
  },
  {
    provider: "mistral",
    key: "sk-fake_test_key_cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    endpoint: null,
  },
];

function reset() {
  router.scanKeys(FAKE_KEYS, "groq");
}

describe("R68 — internal LLM runtime failover", () => {
  beforeEach(reset);

  it("captures the full ordered candidate list at scan time", () => {
    const s = router.getLLMFailoverState();
    expect(s.candidates.length).toBeGreaterThanOrEqual(3);
    expect(s.cooling).toEqual([]);
  });

  it("starts on the user's primary provider (never forces a vendor)", () => {
    expect(router.getLLMFailoverState().current.providerId).toBe("groq");
  });

  it("rotates to a DIFFERENT saved provider on a hard failure", () => {
    const before = router.getLLMFailoverState().current.providerId;
    const next = router.reportLLMFailure(before, "401 Unauthorized: insufficient balance");
    expect(next.providerId).not.toBe(before);
    expect(router.getLLMFailoverState().cooling).toContain(before);
    expect(router.getCheapestLLM().providerId).not.toBe(before);
  });

  it("keeps rotating: two hard failures reach a third distinct provider", () => {
    const first = router.getLLMFailoverState().current.providerId;
    const second = router.reportLLMFailure(first, "429 quota exceeded").providerId;
    const third = router.reportLLMFailure(second, "402 payment required").providerId;
    expect(new Set([first, second, third]).size).toBe(3);
    expect(router.getLLMFailoverState().cooling.length).toBe(2);
  });

  it("does NOT rotate on transient failures (network / timeout)", () => {
    const cur = router.getLLMFailoverState().current.providerId;
    const coolingBefore = router.getLLMFailoverState().cooling.length;
    const after = router.reportLLMFailure(cur, "ETIMEDOUT socket hang up");
    expect(after.providerId).toBe(cur);
    expect(router.getLLMFailoverState().cooling.length).toBe(coolingBefore);
  });

  it("clears the cooldown when a provider reports success", () => {
    const before = router.getLLMFailoverState().current.providerId;
    router.reportLLMFailure(before, "401 unauthorized");
    expect(router.getLLMFailoverState().cooling).toContain(before);
    router.reportLLMSuccess(before);
    expect(router.getLLMFailoverState().cooling).not.toContain(before);
  });

  it("never returns null when every provider is cooling (services keep working)", () => {
    for (const c of router.getLLMFailoverState().candidates) {
      router.reportLLMFailure(c.providerId, "429 quota exhausted");
    }
    expect(router.getCheapestLLM()).toBeTruthy();
  });

  it("recognises provider-specific billing wording (ZAI 'no resource package')", () => {
    const cur = router.getLLMFailoverState().current.providerId;
    const next = router.reportLLMFailure(cur, "Insufficient balance or no resource package");
    expect(next.providerId).not.toBe(cur);
  });

  it("a fresh scan clears all cooldowns", () => {
    const cur = router.getLLMFailoverState().current.providerId;
    router.reportLLMFailure(cur, "401 unauthorized");
    expect(router.getLLMFailoverState().cooling.length).toBeGreaterThan(0);
    reset();
    expect(router.getLLMFailoverState().cooling).toEqual([]);
  });
});
