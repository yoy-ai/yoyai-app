/**
 * V6 P2 — R08 guard: archive-projected messages are never AI-compressed again.
 *
 * Projected messages arrive with `_fromArchive: true` — history-projection has
 * already shaped them to a token budget. If GS compressed them a second time we
 * would be back to compress-of-compress, which is exactly what Boss rejected:
 * the far tail gets summarised, then summarised again, and facts die.
 */
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

describe("V6 P2 — R08 guard covers archive-projected messages", () => {
  let gs;
  beforeEach(() => {
    gs = new GraduatedSummarizer();
    // Any real compression call is a failure for this test: stub it so a call
    // would be both visible and impossible to hide behind a network error.
    gs._compressWithAI = async (content) => {
      throw new Error("AI compression must NOT run for _fromArchive messages");
    };
  });

  it("passes projected messages through untouched (no second compression)", async () => {
    const projected = [];
    for (let i = 0; i < 60; i++) {
      projected.push({
        role: i % 2 ? "assistant" : "user",
        content: `projected turn ${i} — older history that must stay as-is`,
        text: `projected turn ${i} — older history that must stay as-is`,
        timestamp: 1000 + i,
        _fromArchive: true,
        _tier: i < 20 ? TIERS.TOPIC : i < 40 ? TIERS.SUMMARY : TIERS.CONDENSED,
      });
    }

    const out = await gs.processMessages({
      messages: projected,
      contextWindow: 128000,
      contextProfile: "balanced",
    });

    expect(out).toBeTruthy();
    const list = Array.isArray(out) ? out : out.messages;
    expect(Array.isArray(list)).toBe(true);
    // Same count: nothing folded, nothing dropped, nothing re-summarised.
    expect(list.length).toBe(projected.length);
    for (let i = 0; i < projected.length; i++) {
      expect(list[i].content).toBe(projected[i].content);
    }
  });
});
