/**
 * R03-F001 regression: auth failures must not be lumped into UNKNOWN.
 *
 * WHY: classifyError() only inspected `status` for 429. A bare 401/403 with a
 * generic body ("Unauthorized") fell through to UNKNOWN, whose handler does NOT
 * set a cooldown — so a revoked key was re-tried on EVERY turn, and every turn
 * paid the failed round-trip. Meanwhile a quota death got parked 30 minutes.
 *
 * Contract (R03 acceptance: 錯誤分類唔一刀切):
 *   - 401/403, or auth-shaped bodies => AUTH_FAILED (park key, try next)
 *   - 429 => RATE_LIMITED (unchanged)
 *   - terminal quota / billing => NON_RETRYABLE_QUOTA (unchanged, takes precedence)
 *   - context-window blowout => NON_RETRYABLE_QUOTA (unchanged)
 *   - genuinely unrecognised => UNKNOWN (unchanged)
 */
const { describe, test, expect } = globalThis;
const path = require("path");

const REPO = path.join(__dirname, "../../..");
const { classifyError, ERROR_CLASS } = require(path.join(REPO, "src/ai/failover.js"));

const err = (message, status) => ({ message, status });

describe("R03-F001 failover auth classification", () => {
  test("bare 401 (generic body) => AUTH_FAILED, not UNKNOWN", () => {
    expect(classifyError(err("Unauthorized", 401))).toBe(ERROR_CLASS.AUTH_FAILED);
  });

  test("bare 403 => AUTH_FAILED", () => {
    expect(classifyError(err("Forbidden", 403))).toBe(ERROR_CLASS.AUTH_FAILED);
  });

  test("auth-shaped body without a status => AUTH_FAILED", () => {
    expect(classifyError(err("invalid_api_key"))).toBe(ERROR_CLASS.AUTH_FAILED);
    expect(classifyError(err("Incorrect API key provided"))).toBe(ERROR_CLASS.AUTH_FAILED);
    expect(classifyError(err('{"code":40101,"msg":"auth failed"}'))).toBe(ERROR_CLASS.AUTH_FAILED);
  });

  test("429 still classifies as RATE_LIMITED (unchanged)", () => {
    expect(classifyError(err("Too Many Requests", 429))).toBe(ERROR_CLASS.RATE_LIMITED);
    expect(classifyError(err("rate limit exceeded"))).toBe(ERROR_CLASS.RATE_LIMITED);
  });

  test("terminal quota precedence preserved: revoked-key wording stays quota class", () => {
    expect(classifyError(err("invalid api key"))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
    expect(classifyError(err("Your api key has been revoked"))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
    expect(classifyError(err("insufficient_quota", 401))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  test("context-window blowout and unknown errors unchanged", () => {
    expect(classifyError(err("context_length_exceeded"))).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
    expect(classifyError(err("upstream exploded", 500))).toBe(ERROR_CLASS.UNKNOWN);
    expect(classifyError(null)).toBe(ERROR_CLASS.UNKNOWN);
  });

  // DEBT (2026-11-13 Brian): was a byte-pin — grepped failover.js source for
  // "AUTH_COOLDOWN_MS" and proved nothing at runtime. Same contract, observed live.
  test("behavioural contract: AUTH_FAILED parks the key (cooldown) before advancing", async () => {
    const { UniversalFailover } = require(path.join(REPO, "src/ai/failover.js"));
    const fo = new UniversalFailover({ dataDir: "" });
    const attempts = [],
      before = Date.now();
    const keys = [
      { key: "sk-dead00000000", provider: "openai", model: "gpt-4o", name: "dead", priority: 1 },
      { key: "sk-live00000000", provider: "groq", model: "llama", name: "live", priority: 2 },
    ];
    const r = await fo.callWithFailover(keys, [{ role: "user", content: "hi" }], {}, async (k) => {
      attempts.push(k.name);
      if (k.name === "dead") throw Object.assign(new Error("Unauthorized"), { status: 401 });
      return { response: "ok", usage: null };
    });
    expect(r.success).toBe(true); // cascade advanced past the dead credential
    expect(attempts).toEqual(["dead", "live"]); // tried ONCE — never retried
    expect(r.failovers[0].authFailed).toBe(true);
    const until = fo.quotaCooldowns.get("openai:sk-dead0");
    expect(until).toBeGreaterThan(before + 29 * 60 * 1000); // parked ~30min
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60 * 1000 + 1000);
  });
});
