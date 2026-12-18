import { describe, it, expect } from "vitest";

const hp = require("../../runtime/sdk/history-projection");

/**
 * [2026-11-22 launch] Live defect: Ivan's chat history held `ARC …` and
 * `CLEAN …` as complete assistant turns. A 6-char reply ("ARCH-1") rendered at a
 * 0.5 tier ratio floors to 3 chars + " …", and that card was then persisted and
 * re-read by the model on the next turn.
 *
 * Rule: a message too short to lose anything is never truncated.
 */
describe("short messages are never rendered as a card (2026-11-22)", () => {
  const rows = [];
  for (let i = 0; i < 40; i++) {
    rows.push({ ts: 1000 + i * 1000, role: i % 2 ? "assistant" : "user", text: `message number ${i}` });
  }
  rows.push({ ts: 99_000, role: "assistant", text: "ARCH-1" });

  it("keeps a short reply whole in every tier that carries it", () => {
    const p = hp.project(rows, 400, { topicId: "home" });
    const all = [...p.tiers.verbatim, ...p.tiers.condensed, ...p.tiers.summary, ...p.tiers.topic];
    const hit = all.find((c) => String(c.text).startsWith("ARCH"));
    expect(hit).toBeTruthy();
    expect(hit.text).toBe("ARCH-1");
    expect(hit.text).not.toContain("…");
  });

  it("never emits a card shorter than the floor for long messages either", () => {
    const long = "word ".repeat(400);
    const p = hp.project([{ ts: 5000, role: "assistant", text: long }], 2000, { topicId: "home" });
    const all = [...p.tiers.verbatim, ...p.tiers.condensed, ...p.tiers.summary, ...p.tiers.topic];
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) {
      if (c.originalChars > 240) expect(String(c.text).length).toBeGreaterThanOrEqual(120);
    }
  });
});
