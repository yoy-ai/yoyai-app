// u1-parallel-tool-calls.test.js — regression tests for m-64380a85 u1
// [2026-10-23] OpenAI parallel tool calls: GPT models default to sequential tool
// execution → multi-step agent loops stall ("talks, then stops doing").
// Fix: body.parallel_tool_calls = true for provider "openai" ONLY.
// GLM / DeepSeek / compat providers must remain byte-identical (zero regression).
import { describe, it, expect } from "vitest";
import { shouldUseParallelToolCalls } from "../../ai/engine-helpers.js";

describe("shouldUseParallelToolCalls (u1 m-64380a85)", () => {
  it("enables parallel calls for the OpenAI provider only", () => {
    expect(shouldUseParallelToolCalls("openai")).toBe(true);
  });

  it("NEVER touches GLM / DeepSeek / Google / Anthropic / compat providers", () => {
    expect(shouldUseParallelToolCalls("zai-coding")).toBe(false);
    expect(shouldUseParallelToolCalls("deepseek")).toBe(false);
    expect(shouldUseParallelToolCalls("deepseek-cn")).toBe(false);
    expect(shouldUseParallelToolCalls("google")).toBe(false);
    expect(shouldUseParallelToolCalls("anthropic")).toBe(false);
    expect(shouldUseParallelToolCalls("groq")).toBe(false);
    expect(shouldUseParallelToolCalls("mistral")).toBe(false);
    expect(shouldUseParallelToolCalls("openai-compatible")).toBe(false);
  });

  it("handles edge inputs safely (no throw, no accidental true)", () => {
    expect(shouldUseParallelToolCalls("")).toBe(false);
    expect(shouldUseParallelToolCalls("OpenAI")).toBe(false); // case-sensitive on purpose
    expect(shouldUseParallelToolCalls(null)).toBe(false);
    expect(shouldUseParallelToolCalls(undefined)).toBe(false);
  });
});

// Static wiring proof: both body-assembly sites must consult the helper
// (engine.js desktop path + api-request.js stateless path), and the flag must
// be gated — a stray unconditional `body.parallel_tool_calls = true` anywhere
// would regress GLM/DeepSeek.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// [AME body-assembly wave] The chat-completions body is no longer built inside
// engine.js: the compat body (tools/tool_choice/parallel_tool_calls/cache params)
// moved verbatim into ai/provider-adapters.js. This pin used to read engine.js and
// went red purely because of the move — the gate itself never changed. It now
// reads the file that OWNS the assembly, and asserts the old owner is empty so a
// second, divergent copy cannot quietly appear in engine.js again.
describe("u1 wiring (static proof)", () => {
  const adaptersSrc = readFileSync(join(ROOT, "ai/provider-adapters.js"), "utf8");
  const engineSrc = readFileSync(join(ROOT, "ai/engine.js"), "utf8");
  const apiSrc = readFileSync(join(ROOT, "api-request.js"), "utf8");

  it("provider-adapters.js gate uses the helper (no unconditional inline gate)", () => {
    expect(adaptersSrc).toContain("if (shouldUseParallelToolCalls(provider)) body.parallel_tool_calls = true;");
    expect(adaptersSrc).not.toContain('if (provider === "openai") body.parallel_tool_calls');
    expect(engineSrc).not.toContain("body.parallel_tool_calls");
  });

  it("api-request.js gate uses the helper via lazy require", () => {
    expect(apiSrc).toContain("shouldUseParallelToolCalls(provider)");
  });

  it("flag only appears inside the tools.length / oaiTools guard block (both files)", () => {
    for (const [name, src] of [["provider-adapters.js", adaptersSrc], ["api-request.js", apiSrc]]) {
      const lines = src.split("\n");
      const flagLines = lines
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => l.includes("parallel_tool_calls"));
      expect(flagLines.length, name).toBeGreaterThan(0);
      for (const { l, i } of flagLines) {
        const above = lines.slice(Math.max(0, i - 12), i).join("\n");
        expect(above.includes('tools.length > 0') || above.includes('oaiTools && oaiTools.length > 0'), `${name}:${i + 1}`).toBe(true);
      }
    }
  });
});
