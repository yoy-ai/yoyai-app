// u2-anti-stall.test.js — regression tests for m-64380a85 u2
// [2026-10-23] Anti-stall nudge: GPT reasoning models sometimes answer in prose
// instead of calling tools mid-task ("talks, then stops doing"). After 2
// consecutive no-tool-call turns, engine injects a continuation nudge.
// OpenAI provider ONLY — GLM/DeepSeek/compat never nudged, zero regression.
import { describe, it, expect } from "vitest";
import {
  shouldInjectAntiStallNudge,
  ANTI_STALL_MAX_CONSECUTIVE,
  ANTI_STALL_NUDGE_TEXT,
} from "../../ai/engine-helpers.js";

describe("shouldInjectAntiStallNudge (u2 m-64380a85)", () => {
  it("nudges openai on the first two consecutive no-tool turns", () => {
    expect(shouldInjectAntiStallNudge("openai", 0)).toBe(true);
    expect(shouldInjectAntiStallNudge("openai", 1)).toBe(true);
  });

  it("stops nudging after the cap (2) — never an infinite loop", () => {
    expect(ANTI_STALL_MAX_CONSECUTIVE).toBe(2);
    expect(shouldInjectAntiStallNudge("openai", 2)).toBe(false);
    expect(shouldInjectAntiStallNudge("openai", 3)).toBe(false);
    expect(shouldInjectAntiStallNudge("openai", 99)).toBe(false);
  });

  it("NEVER touches GLM / DeepSeek / Google / Anthropic / compat providers", () => {
    expect(shouldInjectAntiStallNudge("zai-coding", 0)).toBe(false);
    expect(shouldInjectAntiStallNudge("deepseek", 0)).toBe(false);
    expect(shouldInjectAntiStallNudge("google", 0)).toBe(false);
    expect(shouldInjectAntiStallNudge("anthropic", 0)).toBe(false);
    expect(shouldInjectAntiStallNudge("groq", 0)).toBe(false);
  });

  it("handles edge inputs safely", () => {
    expect(shouldInjectAntiStallNudge("", 0)).toBe(false);
    expect(shouldInjectAntiStallNudge(null, 0)).toBe(false);
    expect(shouldInjectAntiStallNudge(undefined, undefined)).toBe(false);
  });

  it("nudge text is a directive to CONTINUE WORKING (not a question)", () => {
    expect(ANTI_STALL_NUDGE_TEXT.length).toBeGreaterThan(20);
    expect(ANTI_STALL_NUDGE_TEXT).toMatch(/continue/i);
  });
});

// Static wiring proof: engine.js must (a) declare the counter before the tool
// loop, (b) reset it when tool calls execute, (c) consult the helper at the
// no-tool-call exit, (d) push ANTI_STALL_NUDGE_TEXT (not a duplicated string).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const engineSrc = readFileSync(join(ROOT, "ai/engine.js"), "utf8");
// [row 8.1 re-pin 2026-11-17] The row-8.0 carve moved both provider tool-round
// bodies (and the counter reset / nudge gate / nudge push they contain) into
// engine-provider-clamps.js, where the counter rides on `ctx`. engine.js keeps
// only the declaration and the `for` loop. Pins below are split accordingly.
const clampsSrc = readFileSync(join(ROOT, "ai/engine-provider-clamps.js"), "utf8");

describe("u2 wiring (static proof)", () => {
  it("counter is declared before the tool loop", () => {
    const declIdx = engineSrc.indexOf("let consecutiveNoToolTurns = 0;");
    const loopIdx = engineSrc.indexOf("for (let round = 0; round <= MAX_TOOL_ROUNDS; round++)");
    expect(declIdx).toBeGreaterThan(-1);
    expect(loopIdx).toBeGreaterThan(declIdx);
  });

  it("counter resets when tool calls execute (inside the tool-call branch)", () => {
    // both anchors must be found before their order means anything
    const resetIdx = clampsSrc.indexOf("if (ctx.consecutiveNoToolTurns > 0) ctx.consecutiveNoToolTurns = 0;");
    const tcBranchIdx = clampsSrc.indexOf('rawToolCalls.length > 0) && choice.finish_reason !== "length"');
    expect(tcBranchIdx).toBeGreaterThan(-1);
    expect(resetIdx).toBeGreaterThan(-1);
    expect(resetIdx).toBeGreaterThan(tcBranchIdx); // reset INSIDE the branch
  });

  it("nudge gate sits at the OpenAI no-tool-call exit and continues the loop", () => {
    const gateIdx = clampsSrc.indexOf("shouldInjectAntiStallNudge(provider, ctx.consecutiveNoToolTurns)");
    const exitIdx = clampsSrc.indexOf("return { response: reply, usage };");
    expect(exitIdx).toBeGreaterThan(-1);
    expect(gateIdx).toBeGreaterThan(-1);
    expect(gateIdx).toBeLessThan(exitIdx); // gate BEFORE the surrender-return
    // post-carve the round "continues" by returning continueRound:true to the
    // engine loop instead of an in-body `continue;` — same contract, new shape.
    expect(clampsSrc).toMatch(/shouldInjectAntiStallNudge\(provider, ctx\.consecutiveNoToolTurns\)[\s\S]{0,400}continueRound: true/);
  });

  it("nudge message uses the shared constant (no duplicated string)", () => {
    expect(clampsSrc).toContain('content: ANTI_STALL_NUDGE_TEXT');
    // and the raw nudge sentence is never inlined anywhere in the surface
    expect(engineSrc).not.toMatch(/content:\s*["'`]You stopped/);
  });
});
