/**
 * [Boss directive 2026-11-10] Onboarding provider lineup pin.
 * Boss spec: Gemini main -> OpenAI (cheap models first) -> Grok -> DeepSeek
 *   -> Anthropic (marked priciest, last of majors) -> Qwen. Six total.
 * Removed per directive: Groq, Z.AI. MiniMax must never appear in OB_PROVIDERS.
 * Global-trust-first: no China-direct providers above DeepSeek/Qwen.
 * [Boss directive 2026-11-10 evening] Meta Llama card REMOVED — Meta has no
 *   public API key for users (xAI Grok already covers this slot).
 *
 * [Boss directive 2026-11-10 self-check] Converted from self-invoking script
 *   (throw + console.log) to proper vitest describe/it format. The old format
 *   passed standalone via `node` but vitest collected the file and reported
 *   "No test suite found" — a red FILE in every full `npm test` run (same
 *   runner-mismatch class as u3/u4/r203/r204/p2-*). Now runs in-suite: the
 *   lineup contract is enforced on every test run, not just manually.
 */
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const SRC = path.join(__dirname, "..", "..", "renderer", "js", "connect-details.js");
const src = fs.readFileSync(SRC, "utf8");

const obStart = src.indexOf("const OB_PROVIDERS = [");
const obEnd = src.indexOf("];", obStart);
const block = src.slice(obStart, obEnd);

describe("[OB lineup] onboarding provider pins — Boss 2026-11-10", () => {
  it("T1: OB_PROVIDERS block exists", () => {
    assert.ok(obStart >= 0 && block.length > 0, "OB_PROVIDERS block missing");
  });

  it("T2: exact order — google -> openai -> x-ai -> deepseek -> anthropic -> qwen (6 cards, Meta removed)", () => {
    const ids = [...block.matchAll(/id:\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(
      ids,
      ["google", "openai", "x-ai", "deepseek", "anthropic", "qwen"],
      `lineup order wrong: got ${JSON.stringify(ids)}`,
    );
  });

  it("T3: Gemini carries the ★ Recommended tag (main push)", () => {
    assert.match(block, /id:\s*"google"[\s\S]{0,400}★ Recommended/);
  });

  it("T4: Anthropic marked Premium — Priciest (honest pricing label, Boss spec)", () => {
    assert.match(block, /id:\s*"anthropic"[\s\S]{0,400}Premium — Priciest/);
  });

  it("T5: OpenAI teaches cheap models first (confidence builder)", () => {
    assert.match(block, /id:\s*"openai"[\s\S]{0,600}low-cost models/);
  });

  it("T6: removed providers stay removed — zai direct banned; groq banned after Meta Llama card removal (Meta has no user-facing API key)", () => {
    for (const banned of ['"zai"', '"groq"']) {
      assert.ok(!block.includes(banned), `banned provider ${banned} back in OB_PROVIDERS`);
    }
    assert.doesNotMatch(block, /name:\s*"Groq"/, "bare Groq-brand card must not return");
    assert.doesNotMatch(block, /Meta Llama/i, "Meta Llama card must not return (Boss 2026-11-10 evening)");
  });

  it("T7: MiniMax never in onboarding list", () => {
    assert.doesNotMatch(block, /minimax/i);
  });

  it("T8: xAI Grok entry uses the storage-correct provider id x-ai (matches api-keys.js:404)", () => {
    assert.ok(block.includes('id: "x-ai"'), "xAI entry must use storage id 'x-ai'");
  });
});
