/**
 * C773 刀1 — GS compression metering truth.
 *
 * WHY THIS FILE EXISTS
 * The budget ledger was fed `Math.ceil((charsIn + charsOut) / 2.5)` where
 * charsIn was the character count of the ENTIRE history — including the FULL
 * zone that is never sent to any model — and charsOut the size of the result.
 * That figure was re-recorded on EVERY turn while the in-memory compression
 * cache served the real provider calls for free.
 *
 * Measured on HugoDay's live 246-message history (2026-11-08):
 *   recorded 674,348 "tokens"  vs  111,068 chars actually sent  =>  6.07x
 * On a 500K pro_basic budget ONE such turn exhausted the month and forced a
 * paying user onto the local model — phantom debt with real consequences.
 *
 * Contract locked by these tests:
 *   1. recorded cost == real provider traffic (capped input actually sent +
 *      compressed output actually returned), never whole-history size
 *   2. cache hits cost nothing (a second pass over the same history bills 0)
 *   3. no AI available => nothing billed (passthrough is free)
 *   4. the REAL model id travels with the cost (placeholder "summarizer" is
 *      unpriced in the registry, so the $ report silently lost the spend)
 *   5. regression guard: the phantom formula can never be the source again
 */
const { describe, test, expect } = globalThis;
const fs = require("fs");
const path = require("path");
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

const GS_SRC = path.join(__dirname, "../../runtime/sdk/gs-history-compression.js");

/** Stub generative service that records exactly what it is asked to process. */
function mkStub(model) {
  const seen = { calls: 0, inputChars: 0, outputs: [] };
  return {
    seen,
    service: {
      isReady: true,
      ...(model ? { model } : {}),
      generateText: async (_prompt, input, opts = {}) => {
        seen.calls++;
        seen.inputChars += String(input || "").length;
        const out = "C".repeat(Math.min(opts.maxTokens || 50, 120));
        seen.outputs.push(out);
        return out;
      },
    },
  };
}

/** A history long enough to land messages in all four zones. */
function mkMessages(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      // [CTX-V3 W1-2] Zones are now sized from the REAL mean token cost of
      // this pass (was a global 310 tok/msg constant). 120 tiny ~140-token
      // messages fit wholly inside a 200K balanced budget and legitimately
      // compress nothing, so the fixture must be big enough to cross the
      // FULL_LIMIT: ~370 tok/msg keeps the metering contract under test.
      content: `[msg ${i}] ` + `fact-${i} budget 500000 decision-${i} `.repeat(60),
    });
  }
  return out;
}

describe("C773 刀1 — GS metering truth", () => {
  test("recorded cost is real provider traffic, not whole-history size", async () => {
    const { service, seen } = mkStub("glm-5.3-flash");
    const gs = new GraduatedSummarizer();
    gs.setGenerativeService(service);

    const msgs = mkMessages(120);
    const r = await gs.processMessages({ messages: msgs, contextWindow: 200000, acoTier: "balanced" });

    // The pass really compressed something.
    expect(r.stats.realUsage.llmCalls).toBeGreaterThan(0);
    expect(seen.calls).toBe(r.stats.realUsage.llmCalls);

    // Truthful cost == what the stub actually received/returned.
    const realTokens = Math.ceil((r.stats.realUsage.llmInputChars + r.stats.realUsage.llmOutputChars) / 2.5);
    expect(r.stats.realUsage.llmInputChars).toBe(seen.inputChars);
    expect(realTokens).toBeGreaterThan(0);

    // The OLD phantom figure (whole history in + out) must be materially larger.
    const phantomTokens = Math.ceil((r.stats.charsIn + r.stats.charsOut) / 2.5);
    expect(phantomTokens).toBeGreaterThan(realTokens * 2);
  });

  test("a second pass over the same history bills nothing (cache hits are free)", async () => {
    const { service, seen } = mkStub("glm-5.3-flash");
    const gs = new GraduatedSummarizer();
    gs.setGenerativeService(service);

    const msgs = mkMessages(120);
    const first = await gs.processMessages({ messages: msgs, contextWindow: 200000, acoTier: "balanced" });
    expect(first.stats.realUsage.llmCalls).toBeGreaterThan(0);

    const callsAfterFirst = seen.calls;
    const second = await gs.processMessages({ messages: msgs, contextWindow: 200000, acoTier: "balanced" });

    // No new provider calls, and the pass reports them as hits — so the ledger
    // (which bills llmInputChars + llmOutputChars) records zero for this turn.
    expect(seen.calls).toBe(callsAfterFirst);
    expect(second.stats.realUsage.llmCalls).toBe(0);
    expect(second.stats.realUsage.llmInputChars).toBe(0);
    expect(second.stats.realUsage.cacheHits).toBeGreaterThan(0);
  });

  test("no AI available => passthrough bills zero", async () => {
    const gs = new GraduatedSummarizer();
    gs.setGenerativeService({ isReady: false });
    const r = await gs.processMessages({ messages: mkMessages(120), contextWindow: 200000, acoTier: "balanced" });
    expect(r.stats.realUsage.llmCalls).toBe(0);
    expect(r.stats.realUsage.llmInputChars).toBe(0);
    expect(r.stats.realUsage.llmOutputChars).toBe(0);
  });

  test("the real model id travels with the cost (registry can price it)", async () => {
    const { service } = mkStub("glm-5.3-flash");
    const gs = new GraduatedSummarizer();
    gs.setGenerativeService(service);
    const r = await gs.processMessages({ messages: mkMessages(120), contextWindow: 200000, acoTier: "balanced" });
    expect(r.stats.realUsage.model).toBe("glm-5.3-flash");
  });

  test("regression guard: ledger is fed realUsage, the phantom formula is gone", () => {
    const src = fs.readFileSync(GS_SRC, "utf8");
    // Truthful source only.
    expect(src).toContain("ru.llmInputChars + ru.llmOutputChars");
    // The phantom source may not come back.
    expect(src).not.toContain("Math.ceil((gsResult.stats.charsIn");
    // Recording stays a ledger call on the summarizer bucket.
    // [2026-11-15 re-anchor] the PR adds a 4th options argument
    // ({ requestClass: "internal" }); the invariant is that the ledger is fed
    // realTokens for the graduated_summarizer — not the argument count.
    expect(src).toMatch(/recordUsage\(realTokens,\s*realModel,\s*"graduated_summarizer"/);
    // …and the phantom formula must never be what gets recorded.
    expect(src).not.toMatch(/recordUsage\((?:[^)]*charsIn[^)]*|[^)]*charsOut[^)]*)/);
  });
});
