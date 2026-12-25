// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * [P2-13 2026-10-24] Terminal-quota circuit breaker + [P2-12] cached clamp
 *
 * Fleet incident: after a zai-coding plan died (1113 / "Insufficient balance"),
 * David burned maxRetries:3 → 4 guaranteed-dead SDK attempts EVERY turn before
 * cascade failover — one failover line every ~15 min for hours (53+ logged).
 * Terminal quota is not transient; retrying it is pure waste.
 *
 * Fix: cascade marks the provider terminal-dead (15-min TTL). Selection skips
 * dead providers up front (fail-open when ALL are dead); SDK retries drop to 0
 * for dead providers. A real success (noteProviderSuccess) revives instantly.
 *
 * P2-12: OpenAI-compat providers that report cumulative cache counters
 * (MiniMax: cached > prompt, 523% hit in fleet stats) are clamped to input —
 * cached is a subset of prompt in OpenAI/DeepSeek semantics.
 */
const fs = require("fs");
const path = require("path");
const {
  buildCascadeSkipSet,
  isEntryTerminalDead,
  clearAllEntryTerminal,
  markProviderTerminal,
  getDeadProviders,
  isProviderTerminalDead,
  clearProviderTerminal,
  noteProviderSuccess,
  applyCircuitBreaker,
} = require("../../runtime/sdk/agent-helpers");
// [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] terminal-quota-circuit-breaker.test.js
// reads src/runtime/sdk/providers.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry.
// Fix D adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
// stream-timers-consume, and routes two OpenAI factories / the compat branch through resilient-fetch.
// It changes no line these contracts read; this guard was re-run green on the D tree (26/26 owning tests).
// guard-drift: behaviour-contract src/runtime/sdk/providers.js
const { selectModel } = require("../../runtime/sdk/providers");
const { normalizeUsage, cacheHitPct } = require("../../runtime/sdk/usage-normalize");

const balanceError = () =>
  Object.assign(
    new Error("Failed after 4 attempts. Last error: Insufficient balance or no resource package. Please recharge."),
    { status: 429 },
  );

function buildConfig() {
  return {
    apiKeys: [
      { provider: "zai-coding", key: "K1", model: "glm-5.3" },
      { provider: "zai-coding", key: "K2", model: "glm-5.3" },
      { provider: "deepseek", key: "D1", model: "deepseek-v4-flash" },
    ],
  };
}

describe("terminal-quota circuit breaker — store", () => {
  beforeEach(() => clearProviderTerminal("zai-coding"));

  it("mark → dead within TTL → expired after TTL", () => {
    expect(isProviderTerminalDead("zai-coding")).toBe(false);
    markProviderTerminal("zai-coding", 60_000);
    expect(isProviderTerminalDead("zai-coding")).toBe(true);
    markProviderTerminal("zai-coding", -1); // already-expired stamp
    expect(isProviderTerminalDead("zai-coding")).toBe(false);
  });

  it("getDeadProviders prunes expired entries and lists live ones", () => {
    markProviderTerminal("zai-coding", 60_000);
    markProviderTerminal("qwen", -1);
    const dead = getDeadProviders();
    expect(dead.has("zai-coding")).toBe(true);
    expect(dead.has("qwen")).toBe(false);
    clearProviderTerminal("zai-coding");
    expect(getDeadProviders().has("zai-coding")).toBe(false);
  });

  it("noteProviderSuccess revives a dead provider immediately", () => {
    markProviderTerminal("zai-coding", 60_000);
    noteProviderSuccess({ threadId: "t", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 1000 });
    expect(isProviderTerminalDead("zai-coding")).toBe(false);
  });

  it("buildCascadeSkipSet terminal path also trips the breaker", () => {
    // P3-49 (Boss 2026-10-28): a terminal cap is per ACCOUNT/plan, so a keyed
    // failure parks that ENTRY — the provider stays selectable for its healthy
    // sibling keys. Provider-level parking is reserved for keyless entries.
    const config = buildConfig();
    clearProviderTerminal("zai-coding");
    clearAllEntryTerminal();
    buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: config.apiKeys[0],
      apiKeys: config.apiKeys,
      error: balanceError(),
    });
    expect(isEntryTerminalDead(config.apiKeys[0])).toBe(true);
    expect(isEntryTerminalDead(config.apiKeys[1])).toBe(false);
    clearProviderTerminal("zai-coding");
    clearAllEntryTerminal();
  });

  it("transient errors do NOT trip the breaker", () => {
    const config = buildConfig();
    clearProviderTerminal("zai-coding");
    buildCascadeSkipSet({
      prevSkip: null,
      failedEntry: config.apiKeys[0],
      apiKeys: config.apiKeys,
      error: new Error("fetch failed ECONNRESET"),
    });
    expect(isProviderTerminalDead("zai-coding")).toBe(false);
  });
});

describe("terminal-quota circuit breaker — applyCircuitBreaker + selectModel", () => {
  let config;
  beforeEach(() => {
    config = buildConfig();
    clearProviderTerminal("zai-coding");
    clearProviderTerminal("deepseek");
  });

  it("merges dead-provider entries into the skip set", () => {
    markProviderTerminal("zai-coding", 60_000);
    const skip = applyCircuitBreaker(config.apiKeys, null);
    expect(skip.size).toBe(2); // both sibling keys
    expect(skip.has(config.apiKeys[0])).toBe(true);
    expect(skip.has(config.apiKeys[1])).toBe(true);
    expect(skip.has(config.apiKeys[2])).toBe(false); // deepseek untouched
  });

  it("FAIL-OPEN: when every provider is dead, the dead set is ignored", () => {
    markProviderTerminal("zai-coding", 60_000);
    markProviderTerminal("deepseek", 60_000);
    const skip = applyCircuitBreaker(config.apiKeys, null);
    expect(skip.size).toBe(0); // probes rather than falsely refusing service
  });

  it("skips a dead provider entirely in selectModel (both sibling keys)", () => {
    markProviderTerminal("zai-coding", 60_000);
    const skip = applyCircuitBreaker(config.apiKeys, null);
    const sel = selectModel(config, "hello", { skipEntries: skip });
    expect(sel.provider).toBe("deepseek");
  });

  it("sticky on a dead provider yields to the next live provider", () => {
    markProviderTerminal("zai-coding", 60_000);
    const skip = applyCircuitBreaker(config.apiKeys, null);
    const sel = selectModel(config, "hello", {
      skipEntries: skip,
      sticky: { provider: "zai-coding", key: "K1", model: "glm-5.3" },
    });
    expect(sel.provider).toBe("deepseek");
  });

  it("no dead providers → returns the previous skip set unchanged", () => {
    const prev = new Set([config.apiKeys[0]]);
    const skip = applyCircuitBreaker(config.apiKeys, prev);
    expect(skip.size).toBe(1);
    expect(skip.has(config.apiKeys[0])).toBe(true);
  });
});

// [AME C840 re-anchor] agent-helpers.js changed in PR #1580; circuit-breaker pin re-verified.
// [re-anchor 2026-12-19] agent-helpers.js changed: _friendlyError's nine bespoke
// "Error: ⚠️ …" early branches were deleted (launch policy 2026-12-13 — user-facing-failure.js
// is the ONE owner of every user-visible failure string). No pin line moved; the
// applyCircuitBreaker single-owner pin + getParkedProbeTargets re-export count re-verified.
describe("terminal-quota circuit breaker — agent wiring (source guard)", () => {
  const agentSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent.js"), "utf8");
  const INNER_SRC = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-run-inner.js"), "utf8"); // [u209] _runInner moved here
  // [C838 re-anchor 2026-11-10] agent-run-inner.js +47L V6 archive rehydrate —
  // wiring pin re-verified green same-change per C771 刀3; maxRetries line untouched.
  // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L (ctx gains actionLedger +
  // toolResultDigest) — wiring pin re-verified green same-change per C771 刀3; no flips.
  const providersSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/providers.js"), "utf8");

  it("agent passes the circuit-breaker skip set to both selection sites", () => {
    // [AME C302 re-pin] §1 Select model extracted to ./select-model-entry.js —
    // first-site circuit-breaker wiring lives there now (cascade site stays in agent.js).
    const smeSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/select-model-entry.js"), "utf8");
    expect(smeSrc).toContain("applyCircuitBreaker(config?.apiKeys || [], skipEntries)");
    expect(smeSrc).toContain("skipEntries: _skipForSelect.size ? _skipForSelect : undefined");
    // [AME C349 re-point] cascade-site circuit-breaker wiring extracted verbatim to
    // ./provider-failure-recovery.js; agent.js now injects the dep (config: this.config).
    const pfrSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/provider-failure-recovery.js"), "utf8"); // [AME C349] re-point
    expect(pfrSrc).toContain("applyCircuitBreaker(config?.apiKeys || [], nextSkip)");
  });

  it("SDK retries drop to 0 for terminal-dead providers", () => {
    expect(INNER_SRC).toContain("maxRetries: isProviderTerminalDead(provider) ? 0 : 3"); // [u209] moved with _runInner
  });

  it("circuit breaker logic lives in agent-helpers, NOT providers.js (r48 head-size line)", () => {
    expect(providersSrc).not.toContain("function applyCircuitBreaker");
    // [LaneB b21 re-pin] registry failure counters remain observable while
    // preserving fail-open provider selection behaviour.
    expect(providersSrc).toContain("__laneBRegistryStats");
    expect(providersSrc).toContain("_warnedRegistryLoaderFailure");
    expect(providersSrc).toContain("_warnedRegistryLookupFailure");
    expect(require("fs").readFileSync(path.join(__dirname, "../../runtime/sdk/agent-helpers.js"), "utf8")).toContain(
      "function applyCircuitBreaker",
    );
  });

  it("[re-anchor 2026-12-09 PR #5050] agent-helpers.js re-exports getParkedProbeTargets (+2L, circuit-breaker pin re-verified)", () => {
    const helpersSrc = require("fs").readFileSync(path.join(__dirname, "../../runtime/sdk/agent-helpers.js"), "utf8");
    const lines = helpersSrc.split("\n");
    const hits = lines.map((l, i) => (l === "  getParkedProbeTargets," ? i + 1 : 0)).filter(Boolean);
    expect(hits.length).toBe(2); // one destructure + one module.exports entry
    // circuit-breaker logic still has a single owner — untouched by the re-export
    expect(helpersSrc).toContain("function applyCircuitBreaker");
  });

  it("[re-anchor 2026-12-18 PR #5207] mirror noise gate reuses the lesson-admission marker (gate added the Task:-line lifecycle rule; marker pin re-verified)", () => {
    const helpersSrc2 = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-helpers.js"), "utf8");
    const gateSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/memory/lesson-admission-gate.js"), "utf8");
    const alt = "SCHEDULED TASK FIRED|SCHEDULED|AME AUTO-FIRE|LATENCY PROBE";
    expect(gateSrc).toContain(alt);
    expect(helpersSrc2).toContain(alt);
    const fnAt = helpersSrc2.indexOf("function _mirrorLearningToHub(");
    expect(fnAt).toBeGreaterThan(-1);
    expect(helpersSrc2.slice(fnAt, fnAt + 1400)).toContain(alt);
    // circuit-breaker logic still has a single owner — untouched by the marker change
    expect(helpersSrc2).toContain("function applyCircuitBreaker");
  });
});

describe("[P2-12] normalizeUsage cached clamp (subset semantics)", () => {
  it("clamps cumulative cache counters to input (MiniMax 523% case)", () => {
    const u = normalizeUsage({ prompt_tokens: 1190, completion_tokens: 439, total_tokens: 1629, cached_tokens: 6437 });
    expect(u.cached).toBe(1190);
    expect(cacheHitPct(u)).toBeLessThanOrEqual(100);
  });

  it("normal DeepSeek subset values pass through untouched", () => {
    const u = normalizeUsage({ prompt_tokens: 1000, completion_tokens: 10, raw: { prompt_cache_hit_tokens: 960 } });
    expect(u.cached).toBe(960);
  });

  it("Anthropic-style shapes (input EXCLUDES cache) are NOT clamped", () => {
    const u = normalizeUsage({
      input_tokens: 200,
      output_tokens: 50,
      cache_read_input_tokens: 5000,
      cache_creation_input_tokens: 100,
    });
    expect(u.cached).toBe(5000);
  });
});
