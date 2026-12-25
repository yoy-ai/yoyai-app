"use strict";

// cache-split unify (2026-12-21) — the internal static-prefix cut and the
// provider cache split must agree on where the byte-stable head ends.
//
// PRE-FIX: _cutAtPerTurnTail() knew only TWO hard-coded markers
// ("## QUERY-AWARE CONTEXT", "## DYNAMIC CONTEXT (changes per turn)"), while
// the provider lane splits at the EARLIEST of DYNAMIC_HEADINGS. Because
// per-turn blocks such as "## ⚡ MEMORY RECALL" are emitted BEFORE
// QUERY-AWARE CONTEXT, the internal "static" prefix silently kept per-turn
// bytes that the provider had already stopped caching — the two lanes
// disagreed about where "static" ends.

const path = require("path");
const BUILDER = path.join(__dirname, "../../runtime/sdk/system-prompt-builder.js");
const SPLIT = path.join(__dirname, "../../ai/prompt-cache-split.js");

const { _cutAtPerTurnTail } = require(BUILDER);
const { computePromptCacheSplit, earliestDynamicHeadingIndex } = require(SPLIT);

const BASE = "## SOUL\nYou are YOY.\n" + "s".repeat(300);
const RECALL = "## ⚡ MEMORY RECALL — this turn\nper-turn recalled memory";
const QAC = "## QUERY-AWARE CONTEXT (per-message)\nquery junk";

describe("cache-split unify — internal cut === provider split", () => {
  it("cuts at the EARLIEST dynamic heading (MEMORY RECALL before QUERY-AWARE)", () => {
    const prompt = `${BASE}\n\n${RECALL}\n\n${QAC}`;
    const out = _cutAtPerTurnTail(prompt);
    expect(out).toBe(BASE);
    expect(out).not.toContain("MEMORY RECALL");
    expect(out).not.toContain("recalled memory");
  });

  it("agrees with computePromptCacheSplit on the same prompt", () => {
    const prompt = `${BASE}\n\n${RECALL}\n\n${QAC}`;
    const { prefix, splitAt } = computePromptCacheSplit(prompt);
    expect(splitAt).toBeGreaterThan(0);
    expect(_cutAtPerTurnTail(prompt)).toBe(prefix.trim());
  });

  it("decorated heading (emoji) is honoured — decoration tolerance", () => {
    const prompt = `${BASE}\n\n## ⛔️ ACTIVE DIRECTIVES\n- per-turn directive`;
    expect(_cutAtPerTurnTail(prompt)).toBe(BASE);
  });

  it("no dynamic heading → whole string (no 1-char shave)", () => {
    expect(_cutAtPerTurnTail(BASE)).toBe(BASE);
    expect(earliestDynamicHeadingIndex(BASE)).toBe(-1);
  });

  it("legacy markers still cut (QUERY-AWARE / DYNAMIC CONTEXT)", () => {
    expect(_cutAtPerTurnTail(`${BASE}\n\n${QAC}\nmore`)).toBe(BASE);
    expect(_cutAtPerTurnTail(`${BASE}\n\n## DYNAMIC CONTEXT (changes per turn)\nmore`)).toBe(BASE);
  });
});
