// guard-drift: behaviour-contract ai-model-registry.json — reads the registry to assert SCHEMA/cache BEHAVIOUR; no byte, hash, size or geometry assertion (guard-drift re-anchor for #5148).
/**
 * w8-cache-coverage.test.js — prompt-cache coverage is a TESTED PROPERTY,
 * not a convention.
 *
 * WHY: PROVIDER_CACHE_PROFILES is a lookup table, and a lookup MISS is silent —
 * providerCacheMode() returns "none" and the provider quietly pays full input
 * price on every turn, forever, with no failing test. That is exactly how
 * three providers sat at a 0% cache hit rate without anyone noticing:
 *
 *   anthropic — MISSING from the matrix entirely, and its SDK-lane marker sat
 *               on a PER-TURN-MUTATING block (agent-run-inner passed the full
 *               system prompt incl. QUERY-AWARE CONTEXT to `system:`), so the
 *               cache block changed every turn and could never hit.
 *   xai       — registry ids it "xai", the table only knew "x-ai" ⇒ miss.
 *   google    — classified "none" while its implicit cache sat unused
 *               (fixed in W7 by splitting inside the native adapter).
 *
 * This file pins:
 *   1. every chat provider in ai-model-registry.json has a DECIDED entry
 *      ("none" is allowed only when it is written down on purpose);
 *   2. the two-spelling traps resolve identically ("xai"/"x-ai");
 *   3. Claude and Gemini are cache-capable, never "none";
 *   4. the Anthropic SDK-lane split produces a BYTE-STABLE cached block while
 *      the dynamic tail still reaches the model;
 *   5. the Anthropic marker is gated on the MODEL's minimum cacheable prefix.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../../..");

const profiles = require(path.join(root, "src/ai/provider-cache-profiles.js"));
const { splitAnthropicSystem } = require(path.join(root, "src/runtime/sdk/anthropic-system-split.js"));
const { buildCacheOptions } = require(path.join(root, "src/runtime/sdk/cache-provider-options.js"));

const registry = JSON.parse(fs.readFileSync(path.join(root, "src/ai/ai-model-registry.json"), "utf8"));

// Media providers have no prompt cache — excluded from the coverage assertion.
const MEDIA_PROVIDERS = new Set([
  "elevenlabs",
  "fal",
  "runway",
  "kling",
  "stability",
  "ideogram",
  "suno",
  "kokoro",
  "replicate",
  "leonardo",
]);

function registryProviderIds() {
  const provs = registry.providers || registry;
  return (Array.isArray(provs) ? provs.map((p) => p.id || p.name) : Object.keys(provs)).filter(
    (id) => !MEDIA_PROVIDERS.has(id),
  );
}

describe("cache profile coverage — no silent 'none'", () => {
  it("every chat provider in the model registry has a DECIDED cache profile", () => {
    const undecided = registryProviderIds().filter(
      (id) => !Object.prototype.hasOwnProperty.call(profiles.PROVIDER_CACHE_PROFILES, id),
    );
    expect(
      undecided,
      `undecided providers (lookup would silently fall through to none): ${undecided.join(", ")}`,
    ).toEqual([]);
  });

  it("Claude and Gemini are cache-capable, not 'none'", () => {
    expect(profiles.providerCacheMode("anthropic")).not.toBe("none");
    expect(profiles.providerCacheMode("google")).not.toBe("none");
  });

  it("both spellings of Grok resolve to the same non-none profile", () => {
    expect(profiles.providerCacheMode("xai")).toBe(profiles.providerCacheMode("x-ai"));
    expect(profiles.providerCacheMode("xai")).not.toBe("none");
  });

  it("providers without a published cache contract are none ON PURPOSE", () => {
    // Documented decisions, not fall-throughs. If one of these flips, the
    // evidence has to land in the profile table with a citation.
    for (const p of ["perplexity", "hunyuan", "cohere", "yi", "meta", "amazon", "stepfun"]) {
      expect(profiles.providerCacheMode(p), `${p} must stay a deliberate none`).toBe("none");
    }
  });

  it("unknown providers still default to none (byte-identical wire)", () => {
    expect(profiles.providerCacheMode("totally-unknown")).toBe("none");
    expect(profiles.providerCacheMode(undefined)).toBe("none");
    expect(profiles.providerCacheMode(null)).toBe("none");
  });
});

describe("Anthropic SDK-lane split — the cached block must be byte-stable", () => {
  const staticHead = "## IDENTITY\nYou are YOY.\n" + "## TOOL RULES\nAlways use tools.\n".repeat(200);
  const dynamicTail = "## QUERY-AWARE CONTEXT (per-message)\nCURRENT DATE/TIME: 04/11/2026, 10:46 pm\n";

  it("moves the per-turn tail out of the cached block", () => {
    const messages = [{ role: "user", content: "hello" }];
    const out = splitAnthropicSystem(staticHead + dynamicTail, messages);

    expect(out.split).toBe(true);
    expect(out.system).toBe(staticHead);
    expect(out.system).not.toContain("QUERY-AWARE CONTEXT");
    expect(out.messages[0].content).toContain("QUERY-AWARE CONTEXT");
    expect(out.messages[0].content.endsWith("hello")).toBe(true);
  });

  it("two turns with different tails produce the SAME cached block", () => {
    const turn = (tail) => splitAnthropicSystem(staticHead + tail, [{ role: "user", content: "q" }]);
    const a = turn(dynamicTail);
    const b = turn("## QUERY-AWARE CONTEXT (per-message)\nCURRENT DATE/TIME: 05/11/2026, 1:02 am\n");
    expect(a.system).toBe(b.system);
  });

  it("keeps the tail inside the LAST user turn (never inside history)", () => {
    const messages = [
      { role: "user", content: "first" },
      { role: "assistant", content: "reply" },
      { role: "user", content: "second" },
    ];
    const out = splitAnthropicSystem(staticHead + dynamicTail, messages);
    expect(out.messages[0].content).toBe("first");
    expect(out.messages[1].content).toBe("reply");
    expect(out.messages[2].content).toContain("QUERY-AWARE CONTEXT");
  });

  it("handles structured (parts-array) content without dropping blocks", () => {
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", image: "x" },
        ],
      },
    ];
    const out = splitAnthropicSystem(staticHead + dynamicTail, messages);
    expect(Array.isArray(out.messages[0].content)).toBe(true);
    expect(out.messages[0].content).toHaveLength(3);
    expect(out.messages[0].content[0].text).toContain("QUERY-AWARE CONTEXT");
    expect(out.messages[0].content[2].type).toBe("image");
  });

  it("zero regression: no dynamic heading ⇒ untouched (same array reference)", () => {
    const messages = [{ role: "user", content: "hi" }];
    const out = splitAnthropicSystem("plain rules, nothing per-turn", messages);
    expect(out.split).toBe(false);
    expect(out.messages).toBe(messages);
    expect(out.system).toBe("plain rules, nothing per-turn");
  });

  it("tool-only step with no user turn is left untouched", () => {
    const messages = [{ role: "assistant", content: "thinking" }];
    const out = splitAnthropicSystem(staticHead + dynamicTail, messages);
    expect(out.split).toBe(false);
    expect(out.messages).toBe(messages);
  });
});

describe("Anthropic cache marker — gated on the MODEL's minimum cacheable prefix", () => {
  const chars = (n) => "x".repeat(n);

  it("Opus 4.5 (4096-token floor ≈ 16K chars) gets no useless marker below it", () => {
    expect(buildCacheOptions("anthropic", chars(8000), "claude-opus-4-5")).toBeUndefined();
    expect(buildCacheOptions("anthropic", chars(20000), "claude-opus-4-5")).toBeTruthy();
  });

  it("Sonnet (1024-token floor ≈ 4K chars) caches from ~4K chars", () => {
    expect(buildCacheOptions("anthropic", chars(8000), "claude-sonnet-4-5")).toBeTruthy();
    expect(buildCacheOptions("anthropic", chars(3000), "claude-sonnet-4-5")).toBeUndefined();
  });

  it("missing model falls back to the 1024-token default", () => {
    expect(buildCacheOptions("anthropic", chars(20000))).toBeTruthy();
    expect(buildCacheOptions("anthropic", "short")).toBeUndefined();
  });

  it("non-anthropic providers never receive Anthropic markers", () => {
    for (const p of ["zai", "deepseek", "groq", "qwen", "google", "xai"]) {
      expect(buildCacheOptions(p, chars(50000))).toBeUndefined();
    }
  });
});
