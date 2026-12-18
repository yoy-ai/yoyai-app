/**
 * history-cap.test.js — 2026-09-25 root-cause fix
 *
 * Regression guard for the unbounded history.json growth (observed up to 15.6MB).
 *
 * Two guarantees under test:
 *   1. DURABLE COMPACTION — messages at/below a compacted disk file's cutoff
 *      must NOT be resurrected by a later merge, while genuinely new messages
 *      (ts > cutoff) are preserved. (isCompacted / compactionCutoff / maxTs)
 *   2. BYTE-CAP — capHistoryBytes() bounds the FINAL write set in BYTES by
 *      evicting oldest messages, never below minKeep, preferring to keep
 *      gs_summary gist messages.
 *
 * Also proves the helper is wired into B4's buildCompactedHistory (marker).
 */
const hc = require("../../runtime/history-cap.js");
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

describe("history-cap — byte budget + durable compaction", () => {
  it("isCompacted only true for compacted:true", () => {
    expect(hc.isCompacted({ compacted: true })).toBe(true);
    expect(hc.isCompacted({ compacted: false })).toBe(false);
    expect(hc.isCompacted({})).toBe(false);
    expect(hc.isCompacted(null)).toBe(false);
  });

  it("compactionCutoff prefers the explicit marker, else falls back to newest disk ts", () => {
    const msgs = [{ timestamp: 10 }, { timestamp: 5000 }, { timestamp: 3000 }];
    expect(hc.compactionCutoff({ compacted: true, compactedThroughTs: 1234 }, msgs)).toBe(1234);
    expect(hc.compactionCutoff({ compacted: true }, msgs)).toBe(5000);
  });

  it("maxTs is mixed-format safe (numbers + ISO strings)", () => {
    expect(hc.maxTs([{ timestamp: 100 }, { timestamp: "2026-09-25T00:00:00Z" }])).toBe(
      Date.parse("2026-09-25T00:00:00Z"),
    );
    expect(hc.maxTs([])).toBe(0);
  });

  it("DURABLE COMPACTION: incoming at/below cutoff is NOT resurrected; new msgs kept", () => {
    // Simulate a compacted disk file: 1 summary + 3 kept raw, cutoff = 3000.
    const disk = {
      compacted: true,
      compactedThroughTs: 3000,
      messages: [
        { role: "assistant", text: "[Graduated summary — 40 folded]", timestamp: 1, type: "gs_summary" },
        { role: "user", text: "kept-1", timestamp: 1000 },
        { role: "assistant", text: "kept-2", timestamp: 2000 },
        { role: "user", text: "kept-3", timestamp: 3000 },
      ],
    };
    // Raw in-memory array (loaded BEFORE compaction) — contains the folded old
    // messages that must NOT come back, plus 2 genuinely new messages.
    const incoming = [
      { role: "user", text: "FOLDED-old-1", timestamp: 100 },
      { role: "user", text: "FOLDED-old-2", timestamp: 200 },
      { role: "user", text: "kept-1", timestamp: 1000 },
      { role: "assistant", text: "kept-2", timestamp: 2000 },
      { role: "user", text: "kept-3", timestamp: 3000 },
      { role: "user", text: "NEW-user", timestamp: 9001 },
      { role: "assistant", text: "NEW-assistant", timestamp: 9002 },
    ];

    // [FIX T-019] Call the REAL production rule — hc.mergeCompactedHistory(),
    // the exact function both save paths (relay-channel-methods.saveHistory and
    // topic-manager.saveTopicHistory) now invoke. The previous version copied the
    // algorithm into the test, so it asserted on its own copy and could never
    // catch a regression in production. Now it cannot pass unless production holds.
    const res = hc.mergeCompactedHistory(disk, disk.messages, incoming);
    expect(res.cutoff).toBe(3000); // honours the explicit marker
    expect(res.appended).toBe(2); // only ts>cutoff msgs appended - never folded ones
    const merged = res.messages;

    const texts = merged.map((m) => m.text);
    expect(texts).not.toContain("FOLDED-old-1"); // not resurrected
    expect(texts).not.toContain("FOLDED-old-2"); // not resurrected
    expect(texts).toContain("NEW-user"); // new work preserved
    expect(texts).toContain("NEW-assistant");
    expect(texts).toContain("[Graduated summary — 40 folded]");
    // 4 disk + 2 new = 6 (newIn excludes the 3 kept duplicates by ts<=cut? they are <=cut so excluded, but present via disk)
    expect(merged.length).toBe(6);
  });

  it("BYTE-CAP: bounds bytes by evicting oldest, never below minKeep", () => {
    const msgs = [];
    for (let i = 0; i < 100; i++) {
      msgs.push({ role: "user", text: "x".repeat(50000), timestamp: i });
    }
    const r = hc.capHistoryBytes(msgs, 500000, { minKeep: 5 });
    expect(r.evicted).toBeGreaterThan(0);
    expect(r.messages.length).toBeGreaterThanOrEqual(5); // floor respected (never below)
    expect(r.messages.length).toBeLessThan(msgs.length); // eviction happened
    expect(r.bytes).toBeLessThanOrEqual(500000); // bounded by budget
    // newest preserved
    expect(r.messages[r.messages.length - 1].timestamp).toBe(99);
  });

  it("BYTE-CAP: under budget ⇒ no eviction", () => {
    const msgs = [{ role: "user", text: "hi", timestamp: 1 }];
    const r = hc.capHistoryBytes(msgs, 100000);
    expect(r.evicted).toBe(0);
    expect(r.messages.length).toBe(1);
  });

  it("BYTE-CAP: keeps gs_summary gist messages preferentially", () => {
    const msgs = [
      { role: "assistant", text: "[Graduated summary — 99 folded]", timestamp: 1, type: "gs_summary" },
    ];
    for (let i = 0; i < 60; i++) msgs.push({ role: "user", text: "y".repeat(50000), timestamp: 100 + i });
    const r = hc.capHistoryBytes(msgs, 200000, { minKeep: 3 });
    const hasSummary = r.messages.some((m) => m.type === "gs_summary");
    expect(hasSummary).toBe(true);
  });
});

  it(
    "REVERSE VERIFICATION: rule MUST append only ts>cutoff (resurrection is a hard failure)",
    () => {
      // If mergeCompactedHistory ever regresses to a plain union, the folded
      // messages come back and this assertion fires. Proven to go red by
      // temporarily breaking history-cap.js (see commit message).
      const disk = {
        compacted: true,
        compactedThroughTs: 3000,
        messages: [
          { role: "user", text: "kept-1", timestamp: 1000 },
          { role: "user", text: "kept-3", timestamp: 3000 },
        ],
      };
      const incoming = [
        { role: "user", text: "FOLDED-old-1", timestamp: 100 },
        { role: "user", text: "kept-1", timestamp: 1000 },
        { role: "user", text: "kept-3", timestamp: 3000 },
        { role: "user", text: "NEW-user", timestamp: 9001 },
      ];
      const r = hc.mergeCompactedHistory(disk, disk.messages, incoming);
      const texts = r.messages.map((m) => m.text);
      expect(texts).not.toContain("FOLDED-old-1");
      expect(texts).toContain("NEW-user");
      expect(r.messages.length).toBe(3); // 2 disk + 1 new, dedup holds
      expect(r.appended).toBe(1);
    },
  );
describe("history-cap — B4 marker wiring", () => {
  it("buildCompactedHistory returns compactedThroughTs = newest folded timestamp", () => {
    const gs = new GraduatedSummarizer();
    const older = [];
    for (let i = 0; i < 10; i++) {
      older.push({ role: "user", text: "old " + i, content: "old " + i, timestamp: 100 + i, _tier: TIERS.CONDENSED });
    }
    const full = [];
    for (let i = 0; i < 40; i++) {
      full.push({ role: "user", text: "full " + i, content: "full " + i, timestamp: 1000 + i, _tier: TIERS.FULL });
    }
    const res = gs.buildCompactedHistory([...older, ...full], { keepRecent: 30, topicId: "home" });
    expect(res.foldedCount).toBe(20);
    // Folded set = 10 older (ts 100-109) + 10 oldest FULL (ts 1000-1009) → max ts 1009
    expect(res.compactedThroughTs).toBe(1009);
  });
});
