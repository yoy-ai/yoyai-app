/**
 * a109-anthropic-min-cache-gate — pin: the raw-HTTP Anthropic lane must gate
 * cache_control on the MODEL'S REAL minimum cacheable block.
 *
 * W1110 2026-11-10 · lane fix/anthropic-min-cache-token-gate-w1110
 *
 * THE BUG THIS PINS AGAINST
 * ────────────────────────
 * ai/provider-adapters.js callAnthropic() gated the cache_control marker with
 *
 *     if (sysContent.length > 200)   // comment: "Anthropic minimum cacheable block"
 *
 * Anthropic's minimum is 512 / 1024 / 2048 / 4096 TOKENS depending on the model
 * family, i.e. ~2048–16384 characters. 200 chars ≈ 50 tokens is ~10x–82x below
 * the real floor. A cache_control marker on a block under the floor is silently
 * IGNORED by Anthropic: the request succeeds, nothing is cached, and the lane
 * had no way to know. The SDK lane already did this correctly since W8
 * (buildCacheOptions + history-cache-breakpoint, `minTokens * 4`), so the two
 * lanes disagreed about the same provider — the classic shape of this bug class.
 *
 * WHAT IS PINNED
 * ──────────────
 * A109-1  anthropicMinCacheChars === anthropicMinCacheTokens × 4 for every family
 * A109-2  RED PROOF: a prompt the OLD 200-char gate would mark is refused now
 * A109-3  NO REGRESSION: a prompt above the real floor still gets cacheable=true
 * A109-4  source guard: the flat `> 200` literal can never come back
 * A109-5  cross-lane parity: same constant as history-cache-breakpoint's `* 4`
 * A109-6  prefix-level: computePromptCacheSplit honours a token-derived minimum
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(__dirname, "../../..");
const require_ = createRequire(import.meta.url);

const {
  anthropicMinCacheTokens,
  anthropicMinCacheChars,
  CHARS_PER_TOKEN_EST,
} = require_(path.join(SRC, "src/runtime/sdk/anthropic-min-cache-tokens.js"));
const { computePromptCacheSplit } = require_(path.join(SRC, "src/ai/prompt-cache-split.js"));

const FAMILIES = [
  ["claude-sonnet-4-5", 1024],
  ["claude-sonnet-5", 1024],
  ["claude-opus-4-8", 1024],
  ["claude-opus-4-7", 2048],
  // [A109-1b] VERSION-FIRST ids — the canonical Anthropic form. Before the
  // W1110 regex fix these fell through to the 1024 default (wrong tier).
  ["claude-3-5-haiku-20241022", 2048],
  ["claude-3-5-haiku-latest", 2048],
  ["claude-4-5-haiku", 4096],
  ["claude-4-5-haiku-20251001", 4096],
  ["claude-haiku-4-5", 4096],
  ["claude-opus-4-5", 4096],
  ["claude-opus-4-6", 4096],
  ["claude-opus-5", 512],
  ["fable-5", 512],
  ["totally-unknown-model", 1024], // safe default
];

describe("a109 — Anthropic min-cacheable-block gate (token-aware)", () => {
  it("A109-1: anthropicMinCacheChars is always minTokens × CHARS_PER_TOKEN_EST", () => {
    for (const [model, expectedTokens] of FAMILIES) {
      expect(anthropicMinCacheTokens(model), `tokens for ${model}`).toBe(expectedTokens);
      expect(anthropicMinCacheChars(model), `chars for ${model}`).toBe(expectedTokens * CHARS_PER_TOKEN_EST);
    }
    expect(CHARS_PER_TOKEN_EST).toBe(4);
  });

  it("A109-2: RED PROOF — a 300-char prompt the OLD gate marked is now refused", () => {
    const promptChars = 300;
    // The removed gate: `sysContent.length > 200` → true → dead marker attached.
    expect(promptChars > 200).toBe(true);
    // Every family's real floor is far above 300 chars, so the new gate refuses.
    for (const [model] of FAMILIES) {
      const floor = anthropicMinCacheChars(model);
      expect(floor, `floor for ${model}`).toBeGreaterThanOrEqual(2048);
      expect(promptChars > floor, `${model} must NOT be marked at 300 chars`).toBe(false);
    }
  });

  it("A109-3: NO REGRESSION — a prompt above the real floor stays cacheable", () => {
    // Realistic YOY system prompt: static head then a per-turn tail.
    const head = "S".repeat(6000); // 6000 chars ≈ 1500 tokens
    const prompt = `${head}\n## MEMORY RECALL\nper-turn memory that changes every message\n`;
    const min = anthropicMinCacheChars("claude-sonnet-4-5"); // 4096
    const split = computePromptCacheSplit(prompt, min);
    expect(split.splitAt).toBeGreaterThan(0);
    expect(split.prefix.length).toBeGreaterThanOrEqual(min);
    expect(split.cacheable).toBe(true);
    // ...and the marker still never lands on the per-turn tail.
    expect(split.prefix).not.toContain("MEMORY RECALL");
    expect(split.tail).toContain("MEMORY RECALL");
  });

  it("A109-4: source guard — the flat `sysContent.length > 200` gate cannot return", () => {
    const src = fs.readFileSync(path.join(SRC, "src/ai/provider-adapters.js"), "utf8");
    expect(src).not.toMatch(/sysContent\.length\s*>\s*200\b/);
    expect(src).toMatch(/anthropicMinCacheChars\(model\)/);
    // and it must be used as the gate AND passed to the splitter
    expect(src).toMatch(/if \(sysContent\.length > _minCacheChars\)/);
    expect(src).toMatch(/computePromptCacheSplit\(sysContent, _minCacheChars\)/);
  });

  it("A109-5: cross-lane parity — SDK lane still uses the same ×4 estimate", () => {
    const sdk = fs.readFileSync(path.join(SRC, "src/runtime/sdk/history-cache-breakpoint.js"), "utf8");
    // SDK lane: `if (estChars < minTokens * 4) return messages;`
    expect(sdk).toMatch(/minTokens\s*\*\s*4/);
    // If either lane changes its estimate, this pin forces them to change together.
    expect(CHARS_PER_TOKEN_EST).toBe(4);
  });

  it("A109-6: prefix-level — a head below the token floor is never marked cacheable", () => {
    // Whole prompt clears nothing: head is 1000 chars (250 tokens) < Sonnet 1024 tok.
    const prompt = `${"H".repeat(1000)}\n## MEMORY RECALL\nx`;
    const min = anthropicMinCacheChars("claude-sonnet-4-5"); // 4096 chars
    const split = computePromptCacheSplit(prompt, min);
    expect(split.splitAt).toBeGreaterThan(0);
    expect(split.cacheable).toBe(false); // ← the marker must NOT be attached
    // Same split structure is preserved (wire shape unchanged, no tag churn).
    expect(split.prefix.length + split.tail.length).toBe(prompt.length);
  });
});
