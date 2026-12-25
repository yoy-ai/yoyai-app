// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
/**
 * [P2-11 2026-10-24] Provider affinity (sticky provider per conversation)
 *
 * Measured leak: long sessions failover glm-5.3 ↔ deepseek-flash and every
 * switch is a full prefix cache miss — 3×~300K tokens in one afternoon on a
 * David-scale MacBook session (~900K leaked). Prefix caches are per provider
 * ACCOUNT (key) + model, so the conversation should stay on the entry that
 * warmed its cache until cascade/skipEntries forces it off.
 *
 * Affinity gates:
 *   - engages at ≥50K cumulative input tokens on one entry (STICKY_MIN_TOKENS)
 *   - expires after 24h idle (STICKY_TTL_MS)
 *   - yields to skipEntries; terminal-quota skips the whole provider
 *   - switching entries resets accumulation (new cache pool starts cold)
 *
 * ⚠️ BOSS DIRECTIVE 2026-12-07 — affinity NEVER outranks preference.
 *   "我哋永遠用第一條 key preference one，如果有問題就跌落第二條… work 返就跳返去第一條."
 *   Affinity used to unshift the pinned entry above a selectable higher-preference key, which
 *   kept the fleet on a worse key for hours after the preferred key recovered. Selection is now
 *   strictly the user's order; affinity remains a record of what served the thread (and the
 *   cache-warmth note), not a reordering lever. The test that asserted promotion was rewritten
 *   to assert the opposite, because the opposite is now the requirement.
 */
const fs = require("fs");
const path = require("path");
const {
  getProviderAffinity,
  noteProviderSuccess,
  clearProviderAffinity,
  _providerAffinity,
} = require("../../runtime/sdk/agent-helpers");
const { selectModel } = require("../../runtime/sdk/providers");

function buildConfig() {
  return {
    apiKeys: [
      { provider: "zai-coding", key: "K1", model: "glm-5.3" },
      { provider: "zai-coding", key: "K2", model: "glm-5.3" },
      { provider: "deepseek", key: "D1", model: "deepseek-v4-flash" },
      { provider: "openai", key: "O1", model: "gpt-6" },
    ],
  };
}

describe("provider affinity store", () => {
  beforeEach(() => _providerAffinity.clear());

  it("stays dormant below 50K cumulative input tokens", () => {
    noteProviderSuccess({ threadId: "t1", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 10_000 });
    expect(getProviderAffinity("t1", "desktop")).toBeNull();
  });

  it("engages once the same entry accumulates ≥50K input tokens", () => {
    noteProviderSuccess({ threadId: "t2", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 30_000 });
    noteProviderSuccess({ threadId: "t2", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 25_000 });
    const a = getProviderAffinity("t2", "desktop");
    expect(a).toBeTruthy();
    expect(a.provider).toBe("zai-coding");
    expect(a.key).toBe("K1");
    expect(a.model).toBe("glm-5.3");
  });

  it("switching to a different entry resets the accumulation (new cache pool)", () => {
    noteProviderSuccess({ threadId: "t3", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 60_000 });
    noteProviderSuccess({
      threadId: "t3",
      provider: "deepseek",
      model: "deepseek-v4-flash",
      key: "D1",
      inputTokens: 10_000,
    });
    expect(getProviderAffinity("t3", "desktop")).toBeNull(); // 10K on D1 — below gate
  });

  it("expires after the 24h TTL", () => {
    noteProviderSuccess({ threadId: "t4", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 60_000 });
    const rec = _providerAffinity.get("t4");
    rec.lastSeen = Date.now() - 25 * 60 * 60 * 1000; // age it past TTL
    expect(getProviderAffinity("t4", "desktop")).toBeNull();
  });

  it("clearProviderAffinity removes the conversation", () => {
    noteProviderSuccess({ threadId: "t5", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 60_000 });
    clearProviderAffinity("t5", "desktop");
    expect(getProviderAffinity("t5", "desktop")).toBeNull();
  });

  it("threads and sources are independent affinity keys", () => {
    noteProviderSuccess({ threadId: "ta", provider: "zai-coding", model: "glm-5.3", key: "K1", inputTokens: 60_000 });
    expect(getProviderAffinity("tb", "desktop")).toBeNull();
    expect(getProviderAffinity(null, "telegram")).toBeNull(); // falls to source key — empty
  });
});

describe("selectModel sticky promotion", () => {
  let config;
  beforeEach(() => {
    _providerAffinity.clear();
    config = buildConfig();
  });

  it("preference WINS over affinity — a pinned lower-preference key is not promoted (Boss 2026-12-07)", () => {
    const sel = selectModel(config, "hello", {
      sticky: { provider: "zai-coding", key: "K2", model: "glm-5.3" },
    });
    expect(sel.provider).toBe("zai-coding");
    expect(sel.selectedEntry.key).toBe("K1"); // key #1 is available → key #1 is used, always
  });

  it("exact signature wins; provider-only fallback keeps the provider", () => {
    // entry K2 removed from config → provider-only fallback lands on K1 (same provider)
    config.apiKeys = config.apiKeys.filter((e) => e.key !== "K2");
    const sel = selectModel(config, "hello", {
      sticky: { provider: "zai-coding", key: "K2", model: "glm-5.3" },
    });
    expect(sel.provider).toBe("zai-coding");
    expect(sel.selectedEntry.key).toBe("K1");
  });

  it("sticky yields when the pinned entry is in skipEntries (transient failure)", () => {
    const sel = selectModel(config, "hello", {
      skipEntries: new Set([config.apiKeys[1]]), // K2 failed transiently
      sticky: { provider: "zai-coding", key: "K2", model: "glm-5.3" },
    });
    expect(sel.selectedEntry.key).toBe("K1"); // sibling key — sibling may have own quota pool
  });

  it("sticky yields when the whole provider is skipped (terminal quota cascade)", () => {
    const skipAllZai = new Set(config.apiKeys.filter((e) => e.provider === "zai-coding"));
    const sel = selectModel(config, "hello", {
      skipEntries: skipAllZai,
      sticky: { provider: "zai-coding", key: "K2", model: "glm-5.3" },
    });
    expect(sel.provider).toBe("deepseek"); // funded next provider wins — the P0 starvation path
  });

  it("no sticky → normal order (first entry)", () => {
    const sel = selectModel(config, "hello");
    expect(sel.selectedEntry.key).toBe("K1");
  });
});

// [AME C840 re-anchor] agent-helpers.js changed in PR #1580; wiring pin re-verified.
// [re-anchor 2026-12-19] agent-helpers.js changed: _friendlyError's nine bespoke
// "Error: ⚠️ …" early branches were deleted (launch policy 2026-12-13 — user-facing-failure.js
// is the ONE owner of every user-visible failure string). No pin line moved; the
// getParkedProbeTargets re-export count + mirror marker pins re-verified same-change.
describe("agent wiring — sticky is actually used (source guard)", () => {
  const agentSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent.js"), "utf8");
  const helpersSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-helpers.js"), "utf8");
  // [RE-ANCHOR 2026-12-12 David — hang fix D (provider-request heartbeat)] provider-affinity-sticky.test.js
  // reads src/runtime/sdk/providers.js to assert BEHAVIOUR and text contracts, not to pin its bytes or geometry.
  // Fix D adds a per-request ticket in resilient-fetch, a run-scoped provider-event subscription in
  // stream-timers-consume, and routes two OpenAI factories / the compat branch through resilient-fetch.
  // It changes no line these contracts read; this guard was re-run green on the D tree (26/26 owning tests).
  // guard-drift: behaviour-contract src/runtime/sdk/providers.js
  const providersSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/providers.js"), "utf8");

  it("agent.js reads affinity and passes sticky to the first selection", () => {
    // [AME C302 re-pin] §1 Select model extracted to ./select-model-entry.js —
    // affinity read now lives in the module (agent seam passes threadId/source).
    const smeSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/select-model-entry.js"), "utf8");
    expect(smeSrc).toContain("getProviderAffinity(threadId, source)");
    // [AME C349 re-point] cascade-site sticky wiring extracted verbatim to
    // ./provider-failure-recovery.js (single owner of the next-provider peek).
    const pfrSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/provider-failure-recovery.js"), "utf8"); // [AME C349] re-point
    expect(pfrSrc).toContain("sticky: _sticky || undefined");
  });

  it("agent.js records usage back into the affinity store", () => {
    // [AME C326] call site extracted to token-accounting.js (single owner) — pin re-pointed
    const tokensSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/token-accounting.js"), "utf8");
    expect(tokensSrc).toContain("noteProviderSuccess({");
    expect(tokensSrc).toContain("inputTokens: inp");
  });

  it("cascade re-selection keeps sticky consistent with the initial pick", () => {
    // [P1-8 2026-10-26] this call site was extracted twice (C302 select-model-entry,
    // then the cascade-retry path -> cascade-failover/provider-failure-recovery),
    // and the formatter wrapped the args. Pin the real home + a tolerant shape.
    const recoverySrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/provider-failure-recovery.js"), "utf8");
    expect(recoverySrc).toMatch(/selectModel\(config, text, \{\s*skipEntries: applyCircuitBreaker\(/);
    expect(recoverySrc).toMatch(
      /skipEntries: applyCircuitBreaker\([\s\S]{0,120}sticky: _sticky \|\| undefined,?\s*\}\)/,
    );
  });

  it("selectModel signature accepts sticky and exposes the b21 registry seam", () => {
    expect(providersSrc).toContain("{ skipEntries = null, sticky = null }");
    expect(providersSrc).toContain("__laneBRegistryStats");
    expect(providersSrc).toContain("registryLoaderFailures");
    expect(providersSrc).toContain("registryLookupFailures");
  });

  it("affinity store gates: 50K min tokens + 24h TTL + bounded map", () => {
    // [AME C573] affinity store extracted to agent-helpers-provider-state.js
    // (single owner, verbatim move) — pin re-pointed. Assertions unchanged.
    const stateSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-helpers-provider-state.js"), "utf8");
    expect(stateSrc).toContain("STICKY_MIN_TOKENS = 50_000");
    expect(stateSrc).toContain("STICKY_TTL_MS = 24 * 60 * 60 * 1000");
    expect(stateSrc).toContain("STICKY_MAX_CONVOS = 300");
  });

  it("[re-anchor 2026-12-09 PR #5050] agent-helpers.js re-exports getParkedProbeTargets (background parked-key probe, +2L)", () => {
    // Wiring pin re-verified same-change: the probe attempt moved from selection to a
    // background probe; relay-runtime-controllers reaches it through this re-export.
    const lines = helpersSrc.split("\n");
    const hits = lines.map((l, i) => (l === "  getParkedProbeTargets," ? i + 1 : 0)).filter(Boolean);
    expect(hits.length).toBe(2); // one destructure + one module.exports entry
    expect(helpersSrc).toContain("agent-helpers-provider-state");
  });

  it("[re-anchor 2026-12-18 PR #5207] mirror noise gate reuses the lesson-admission marker (gate added the Task:-line lifecycle rule; marker pin re-verified)", () => {
    // agent-helpers.js changed in #5052: _mirrorLearningToHub's heartbeat marker was
    // widened to the gate's shape so "Task: [SCHEDULED TASK FIRED]" can no longer slip
    // past the mirror. The wiring pin above still holds (helpersSrc is read fresh).
    const gateSrc = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/memory/lesson-admission-gate.js"), "utf8");
    const alt = "SCHEDULED TASK FIRED|SCHEDULED|AME AUTO-FIRE|LATENCY PROBE";
    expect(gateSrc).toContain(alt);
    expect(helpersSrc).toContain(alt);
    // marker must still sit inside the mirror, not somewhere unrelated
    const fnAt = helpersSrc.indexOf("function _mirrorLearningToHub(");
    expect(fnAt).toBeGreaterThan(-1);
    expect(helpersSrc.slice(fnAt, fnAt + 1400)).toContain(alt);
  });
});
