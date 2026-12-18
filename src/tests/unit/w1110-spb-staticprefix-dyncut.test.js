"use strict";

// W1110-A105 — pin for _cutAtPerTurnTail(): the static-prefix cut must be
// "-1 safe" and must cut at the EARLIEST per-turn tail marker.
//
// Pre-fix inline expression:
//   system.slice(0, system.indexOf("\n\n## QUERY-AWARE CONTEXT")).trim() || system.trim()
// When that single marker is absent, indexOf() === -1 and slice(0, -1) removes
// exactly ONE character instead of returning "" — so the cached "static" prefix
// silently retains whatever per-turn tail was appended (date/time, daily log,
// project state …) and the cache-hit fast path reuses+re-appends it.
//
// REACHABILITY (measured 2026-11-10, not assumed): today _dynParts is always
// empty (the ## markers are produced only by section builders and pushed into
// _dynSections, never composed into `system`) and _hdrSection always returns
// text, so both markers are effectively always present. This is therefore
// HARDENING against a latent -1 landmine, not a live user-visible bug. The
// behavioural tests below document today's real behaviour; the semantic tests
// pin the helper so the landmine can never come back.

const FAMILY = require.resolve("../../runtime/sdk/context-prompt-family");
const BUILDER = require.resolve("../../runtime/sdk/system-prompt-builder");

const { _cutAtPerTurnTail } = require(BUILDER);
const QAC = "## QUERY-AWARE CONTEXT";
const DYN = "## DYNAMIC CONTEXT (changes per turn)";

const BASE = "You are YOY.\n\n## RULES\nbe good";

// The exact pre-fix implementation, kept here as the negative control.
function legacyCut(system) {
  return system.slice(0, system.indexOf("\n\n## QUERY-AWARE CONTEXT")).trim() || system.trim();
}

describe("W1110-A105 _cutAtPerTurnTail — -1 safe tail cut", () => {
  it("A105-1: NO marker at all → whole system, never a 1-char shave (the -1 landmine)", () => {
    const out = _cutAtPerTurnTail(BASE);
    expect(out).toBe(BASE);
    // negative control: the legacy expression loses the last character
    const legacy = legacyCut(BASE);
    expect(legacy).not.toBe(BASE);
    expect(legacy.length).toBe(BASE.length - 1);
    expect(legacy).toBe(BASE.slice(0, -1));
    // and the new helper must not behave like it
    expect(out).not.toBe(legacy);
  });

  it("A105-2: only the DYNAMIC CONTEXT tail present → tail fully removed", () => {
    const prompt = `${BASE}\n\n${DYN}\nCURRENT DATE/TIME: stale\n## DAILY LOG\nold log`;
    const out = _cutAtPerTurnTail(prompt);
    expect(out).toBe(BASE);
    expect(out).not.toContain("stale");
    expect(out).not.toContain("DAILY LOG");
    // negative control: legacy keeps the whole tail
    expect(legacyCut(prompt)).toContain(DYN);
  });

  it("A105-3: both tails present → cut at the EARLIEST marker", () => {
    const prompt = `${BASE}\n\n${DYN}\nper-turn junk\n\n${QAC}\nquery junk`;
    const out = _cutAtPerTurnTail(prompt);
    expect(out).toBe(BASE);
    expect(out).not.toContain("per-turn junk");
    expect(out).not.toContain("query junk");
  });

  it("A105-4: only the QUERY-AWARE tail present → still cut (no regression on the old path)", () => {
    const prompt = `${BASE}\n\n${QAC}\nquery junk`;
    expect(_cutAtPerTurnTail(prompt)).toBe(BASE);
  });

  it("A105-5: real buildSystemPrompt → staticPrefix carries no tail and is an exact prefix", () => {
    const family = require(FAMILY);
    delete require.cache[BUILDER];
    const builder = require(BUILDER);
    const out = builder.buildSystemPrompt({ personality: { aiName: "YOY" } }, "", "test", "test-model", "test");
    const p = family._sysPromptCache.staticPrefix;
    expect(out).toContain(QAC); // precondition: a tail really was appended
    expect(p).toBeTruthy();
    expect(p).not.toContain(QAC);
    expect(p).not.toContain(DYN);
    expect(out.trim().startsWith(p)).toBe(true);
    expect(p).toBe(p.trim());
  });

  it("A105-6: cache-hit turn appends the tail exactly once (no stale duplication)", () => {
    delete require.cache[BUILDER];
    const builder = require(BUILDER);
    const count = (s, n) => s.split(n).length - 1;
    const first = builder.buildSystemPrompt({ personality: { aiName: "YOY" } }, "", "test", "test-model", "test");
    const second = builder.buildSystemPrompt({ personality: { aiName: "YOY" } }, "", "test", "test-model", "test");
    expect(count(first, QAC)).toBe(1);
    expect(count(second, QAC)).toBe(1);
    expect(second).not.toContain(DYN);
  });
});
