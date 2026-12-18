/**
 * Regression: desktop-path provider cache options (SEV-1 2026-09-23)
 * ─────────────────────────────────────────────────────────────────
 * Background: `experimental_providerMetadata` was DEAD in AI SDK 6.0.141
 * (0 occurrences in runtime) — desktop-path Anthropic cacheControl never fired,
 * and OpenAI never received promptCacheKey. These tests pin the corrected
 * behaviour so the dead flag can never silently return.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

// agent.js is CommonJS (module.exports = { SDKAgent, ... }) — dynamic import
// of CJS under ESM wraps namespace as .default, so unwrap both shapes.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const agentPath = path.resolve(__dirname, "../../../src/runtime/sdk/agent.js"); // [u209 split] agent code = agent.js facade + agent-run-inner.js — guards read the union
const agentPath_RI = path.resolve(__dirname, "../../../src/runtime/sdk/agent-run-inner.js");
const _mod = await import(agentPath);
const SDKAgent = _mod.SDKAgent ?? _mod.default?.SDKAgent ?? _mod.default;

const LONG_PROMPT = "X".repeat(5000); // > 4KB so dynamic tail falls outside head slice

describe("SDKAgent._cacheRouteKey", () => {
  it("returns a stable md5 for the same static head", () => {
    const a = SDKAgent._cacheRouteKey(LONG_PROMPT);
    const b = SDKAgent._cacheRouteKey(LONG_PROMPT + " (dynamic tail)");
    // Same head (first 4KB) → same route key even if the tail differs
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });

  it("changes when the static head changes", () => {
    const a = SDKAgent._cacheRouteKey(LONG_PROMPT);
    const b = SDKAgent._cacheRouteKey("Y".repeat(1500));
    expect(a).not.toBe(b);
  });

  it("returns undefined for empty prompt", () => {
    expect(SDKAgent._cacheRouteKey("")).toBeUndefined();
    expect(SDKAgent._cacheRouteKey(undefined)).toBeUndefined();
  });
});

describe("SDKAgent._buildCacheOptions", () => {
  it("anthropic + long prompt → cacheControl ephemeral", () => {
    const o = SDKAgent._buildCacheOptions("anthropic", LONG_PROMPT);
    expect(o).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
  });

  it("anthropic + short prompt → undefined (not worth caching)", () => {
    expect(SDKAgent._buildCacheOptions("anthropic", "short")).toBeUndefined();
  });

  it("openai → promptCacheKey routing hint", () => {
    const o = SDKAgent._buildCacheOptions("openai", LONG_PROMPT);
    expect(o?.openai?.promptCacheKey).toMatch(/^[a-f0-9]{32}$/);
  });

  it("openai + empty prompt → undefined", () => {
    expect(SDKAgent._buildCacheOptions("openai", "")).toBeUndefined();
  });

  it("zai/deepseek/groq compat → undefined (implicit caching, no params)", () => {
    for (const p of ["zai", "zai-coding", "deepseek", "groq", "mistral", "qwen"]) {
      expect(SDKAgent._buildCacheOptions(p, LONG_PROMPT)).toBeUndefined();
    }
  });
});

describe("SDKAgent._mergeProviderOptions", () => {
  it("merges cache + thinking without dropping either", () => {
    const cache = { openai: { promptCacheKey: "abc123" } };
    const think = { openai: { reasoningEffort: "high" } };
    const merged = SDKAgent._mergeProviderOptions(cache, think);
    expect(merged.openai).toEqual({ promptCacheKey: "abc123", reasoningEffort: "high" });
  });

  it("preserves cache when thinking is undefined", () => {
    const cache = { anthropic: { cacheControl: { type: "ephemeral" } } };
    const merged = SDKAgent._mergeProviderOptions(cache, undefined);
    expect(merged).toEqual(cache);
  });

  it("preserves thinking when cache is undefined", () => {
    const think = { anthropic: { thinking: { type: "enabled", budgetTokens: 8000 } } };
    expect(SDKAgent._mergeProviderOptions(undefined, think)).toEqual(think);
  });

  it("returns undefined when both are undefined", () => {
    expect(SDKAgent._mergeProviderOptions(undefined, undefined)).toBeUndefined();
  });
});

describe("dead-flag guard (source-level)", () => {
  it("agent.js contains no live experimental_providerMetadata usage", () => {
    const src = fs.readFileSync(agentPath, "utf8") + "\n" + fs.readFileSync(agentPath_RI, "utf8");
    // Strip comments, then assert the identifier never appears as live code
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*/g, "");
    expect(noComments).not.toContain("experimental_providerMetadata");
  });

  it("assembly MERGEs (old overwrite assignment is gone)", () => {
    const src = fs.readFileSync(agentPath, "utf8") + "\n" + fs.readFileSync(agentPath_RI, "utf8");
    expect(src).not.toContain("if (providerOptions) streamArgs.providerOptions = providerOptions;");
    expect(src).toContain("_mergeProviderOptions(_cacheProviderOptions, providerOptions)");
  });
});

describe("relay-path prompt_cache_key parity (provider-adapters.js)", () => {
  // [AME body-assembly wave] the relay/compat body moved out of engine.js into
  // ai/provider-adapters.js. The derivation is byte-identical — the pin was
  // reading a file that no longer contains it, which is why it went red with no
  // behaviour change. Read the file that owns the assembly.
  const enginePath = path.resolve(__dirname, "../../ai/provider-adapters.js");
  const engineSrc = fs.readFileSync(enginePath, "utf8");

  // Replicate the relay-path derivation exactly as engine.js does it.
  const relayKey = (content) => {
    const sysPfx = typeof content === "string" ? String(content).slice(0, 4096) : "";
    return sysPfx ? crypto.createHash("md5").update(sysPfx, "utf8").digest("hex") : undefined;
  };

  it("hashes the first 4096 chars, not 100 (unified with desktop path)", () => {
    expect(engineSrc).toContain("slice(0, 4096)");
    expect(engineSrc).not.toMatch(/substring\(0,\s*100\)[\s\S]{0,120}promptCacheKey/);
    // one assembly site only: engine.js must not grow a second, divergent copy
    const engineOwnSrc = fs.readFileSync(path.resolve(__dirname, "../../ai/engine.js"), "utf8");
    expect(engineOwnSrc).not.toContain("prompt_cache_key");
  });

  it("emits a full 32-char md5 (not truncated to 16)", () => {
    const key = relayKey("S".repeat(4096));
    expect(key).toHaveLength(32);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is stable for identical heads and unaffected by a dynamic tail", () => {
    const head = "H".repeat(5000);
    expect(relayKey(head)).toBe(relayKey(head));
    // Tail beyond 4096 must not change the key
    expect(relayKey(head)).toBe(relayKey(head + " (dynamic tail)"));
  });

  it("DIFFERS when two prompts differ within the first 4096 chars (no shard collision)", () => {
    const a = "A".repeat(200) + "X".repeat(4000);
    const b = "A".repeat(200) + "Y".repeat(4000);
    expect(relayKey(a)).not.toBe(relayKey(b));
  });

  it("returns undefined for empty/undefined content", () => {
    expect(relayKey("")).toBeUndefined();
    expect(relayKey(undefined)).toBeUndefined();
  });

  it("parity: relay key === desktop _cacheRouteKey for the same head", () => {
    const head = "P".repeat(4096);
    expect(relayKey(head)).toBe(SDKAgent._cacheRouteKey(head));
  });
});

/**
 * Regression: 2nd Anthropic cache breakpoint (incremental conversation caching)
 * ────────────────────────────────────────────────────────────────────────────
 * The call-level cacheControl only caches the system prompt; the growing
 * conversation history was re-prefilled every turn. Marking the last STABLE
 * history message caches [system]+[history] so each turn only the new tail is
 * pre-filled. Rules pinned here come from the Anthropic docs:
 *   - min cacheable length varies by model (1024 / 2048 / 4096 tokens)
 *   - breakpoint must sit on the stable prefix tail, not the varying tail
 *   - max 4 breakpoints (we use 2)
 */
describe("SDKAgent._anthropicMinCacheTokens", () => {
  it("maps Sonnet 4.6 / Opus 4.8 to the 1024-token minimum", () => {
    expect(SDKAgent._anthropicMinCacheTokens("claude-sonnet-4-6")).toBe(1024);
    expect(SDKAgent._anthropicMinCacheTokens("claude-opus-4-8")).toBe(1024);
  });
  it("maps Haiku 4.5 / Opus 4.6 / Opus 4.5 to the 4096-token minimum", () => {
    expect(SDKAgent._anthropicMinCacheTokens("claude-haiku-4-5")).toBe(4096);
    expect(SDKAgent._anthropicMinCacheTokens("claude-opus-4-6")).toBe(4096);
    expect(SDKAgent._anthropicMinCacheTokens("claude-opus-4-5")).toBe(4096);
  });
  it("maps Opus 4.7 to the 2048-token minimum", () => {
    expect(SDKAgent._anthropicMinCacheTokens("claude-opus-4-7")).toBe(2048);
  });
  it("defaults unknown models to the conservative 1024 minimum", () => {
    expect(SDKAgent._anthropicMinCacheTokens("claude-future-xyz")).toBe(1024);
    expect(SDKAgent._anthropicMinCacheTokens(undefined)).toBe(1024);
  });
});

describe("SDKAgent._applyHistoryCacheBreakpoint", () => {
  const bigHistory = () => [
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "X".repeat(8000) }, // well above any minimum
  ];

  it("marks the last STABLE history message for Anthropic", () => {
    const out = SDKAgent._applyHistoryCacheBreakpoint(bigHistory(), "anthropic", "claude-sonnet-4-6");
    const last = out[out.length - 1];
    expect(last.providerOptions?.anthropic?.cacheControl).toEqual({ type: "ephemeral" });
  });

  it("is a no-op for non-Anthropic providers (never sends unknown params)", () => {
    const input = bigHistory();
    expect(SDKAgent._applyHistoryCacheBreakpoint(input, "openai", "gpt-6")).toBe(input);
    expect(SDKAgent._applyHistoryCacheBreakpoint(input, "zai-coding", "glm-5.3")).toBe(input);
  });

  it("does NOT mark when history is below the model minimum (nothing would cache)", () => {
    const short = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
    ];
    const out = SDKAgent._applyHistoryCacheBreakpoint(short, "anthropic", "claude-sonnet-4-6");
    expect(out).toBe(short); // same ref → unchanged
  });

  it("honours the per-model minimum (Haiku 4.5 needs 4096 tokens ≈ 16KB)", () => {
    const mid = [{ role: "user", content: "X".repeat(6000) }]; // > 1024 min, < 4096 min
    expect(SDKAgent._applyHistoryCacheBreakpoint(mid, "anthropic", "claude-sonnet-4-6")).not.toBe(mid);
    expect(SDKAgent._applyHistoryCacheBreakpoint(mid, "anthropic", "claude-haiku-4-5")).toBe(mid);
  });

  it("preserves existing message providerOptions (no clobber)", () => {
    const hist = bigHistory();
    hist[hist.length - 1] = { ...hist[hist.length - 1], providerOptions: { anthropic: { sendReasoning: true } } };
    const out = SDKAgent._applyHistoryCacheBreakpoint(hist, "anthropic", "claude-sonnet-4-6");
    const po = out[out.length - 1].providerOptions.anthropic;
    expect(po.sendReasoning).toBe(true);
    expect(po.cacheControl).toEqual({ type: "ephemeral" });
  });

  it("does not mutate the caller's array/objects", () => {
    const hist = bigHistory();
    const snapshot = JSON.stringify(hist);
    SDKAgent._applyHistoryCacheBreakpoint(hist, "anthropic", "claude-sonnet-4-6");
    expect(JSON.stringify(hist)).toBe(snapshot);
  });

  it("handles empty / malformed input safely", () => {
    expect(SDKAgent._applyHistoryCacheBreakpoint([], "anthropic", "claude-sonnet-4-6")).toEqual([]);
    expect(SDKAgent._applyHistoryCacheBreakpoint(null, "anthropic", "claude-sonnet-4-6")).toBeNull();
  });

  it("SAFETY GATE: skips entirely when history is NOT byte-stable (compressed)", () => {
    // When GraduatedSummarizer/ACO compression runs, the prefix re-writes each
    // turn → marking it would flip a cache READ into a WRITE (1.25x regression).
    const input = bigHistory();
    expect(SDKAgent._applyHistoryCacheBreakpoint(input, "anthropic", "claude-sonnet-4-6", false)).toBe(input);
    // …while a stable history is still marked.
    expect(SDKAgent._applyHistoryCacheBreakpoint(input, "anthropic", "claude-sonnet-4-6", true)).not.toBe(input);
  });
});

describe("agent.js wiring — stability gate is fed the real signal", () => {
  it("call site passes compressedHistory === cleanHistory", () => {
    const src = fs.readFileSync(agentPath, "utf8") + "\n" + fs.readFileSync(agentPath_RI, "utf8");
    expect(src).toContain("compressedHistory === cleanHistory,");
  });
});

describe("agent.js wiring — history breakpoint is applied", () => {
  it("allMessages spreads the cache-marked history, not the raw history", () => {
    const src = fs.readFileSync(agentPath, "utf8") + "\n" + fs.readFileSync(agentPath_RI, "utf8");
    // Pin the CHAIN, not one intermediate variable name. The mark flows
    //   _applyHistoryCacheBreakpoint -> _historyForCache
    //     -> sanitizeHistory -> applyPromptBudget -> _historyForWire -> allMessages
    // The old pin asserted the literal "..._historyForCache," spread. When the
    // prompt-budget stage was inserted between marking and the spread (ed37c9fe1)
    // the last hop was legitimately renamed to _historyForWire, so the test went
    // red with NO behaviour change. What must stay true is that the wire history
    // is DERIVED from the cache-marked one — a rename is not a regression.
    expect(src).toMatch(/const\s+_historyForCache\s*=\s*[^;]*_applyHistoryCacheBreakpoint\(/);
    expect(src).toMatch(/sanitizeHistory\(\s*_historyForCache\b/);
    expect(src).toMatch(/applyPromptBudget\(\s*_sanitizedHistory\b/);
    expect(src).toMatch(/const\s+_historyForWire\s*=\s*_budgeted\.messages/);
    // [beat 2242 2026-11-18] The judge-supervisor change (2026-11-18) inserts an
    // OPTIONAL `..._extraSystem` hop between the wire history and the current user
    // turn. That is a hop insertion, not a regression — exactly the class of change
    // the note above already blesses ("a rename is not a regression"). The invariant
    // this pin exists to guard is unchanged: the wire history is DERIVED from the
    // cache-marked history, and the raw `...messages` spread is gone (asserted below).
    expect(src).toMatch(
      /const allMessages = \[\s*\.\.\._historyForWire,\s*(?:\.\.\._extraSystem,\s*)?\{\s*role: "user",/,
    );
    // The raw spread must be gone — otherwise the breakpoint never reaches the wire.
    expect(src).not.toMatch(/const allMessages = \[\s*\.\.\.messages,/);
  });
});
