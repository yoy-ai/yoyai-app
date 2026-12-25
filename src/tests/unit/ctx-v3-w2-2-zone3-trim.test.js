/**
 * [CTX-V3 W2-2] Zone-1 floor + continuous Zone-3-only trim (audit defect D).
 *
 * BEFORE (defect D): trimToFitBudget() dropped the oldest messages one by one
 * with NO zone awareness and NO floor. Under a tight budget it ate the NEWEST
 * verbatim (Zone 1) messages — the part of the conversation the user just had.
 *
 * Contract locked here:
 *   1. a budget trim may ONLY remove Zone-3 messages (summary / topic tiers)
 *   2. removal is CONTINUOUS from the oldest end — remaining is a contiguous
 *      suffix, there is never a hole in the middle
 *   3. Zone 1 (verbatim "_tier === full") is NEVER removed, even at budget 1
 *   4. at least ZONE1_FLOOR messages always survive
 *   5. when Zone 3 alone is not enough, the trim STOPS and reports
 *      zone3Exhausted: true (the S1/S2 safety net owns the rest)
 *   6. untagged legacy arrays keep the old oldest-first behaviour byte-for-byte
 */
const { describe, test, expect } = globalThis;
const ACO = require("../../runtime/sdk/aco.js");
const { buildZoneLedger, assertZoneLedger } = require("../../runtime/sdk/zone-ledger.js");

// 10 summary (zone 3) + 10 condensed (zone 2) + 10 full (zone 1)
// each message = 100 Latin chars + 40 envelope = 140 units
function taggedHistory(nSummary = 10, nCondensed = 10, nFull = 10) {
  const out = [];
  for (let i = 0; i < nSummary; i++) out.push({ content: "s".repeat(100), _tier: "summary", seq: i + 1 });
  for (let i = 0; i < nCondensed; i++)
    out.push({ content: "c".repeat(100), _tier: "condensed", seq: nSummary + i + 1 });
  for (let i = 0; i < nFull; i++)
    out.push({
      content: "f".repeat(100),
      _tier: "full",
      seq: nSummary + nCondensed + i + 1,
    });
  return out;
}

describe("CTX-V3 W2-2 — Zone-1 floor + continuous Zone-3-only trim", () => {
  test("removes ONLY Zone-3 (summary/topic); Zone 2 and Zone 1 are intact", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 3500); // total 4200 → need to shed 5

    expect(r.removedCount).toBe(5);
    expect(r.zone3Removed).toBe(5);
    expect(r.zone3Exhausted).toBe(false);
    expect(r.trimmed.length).toBe(25);
    // every removed message was Zone 3, every survivor is untouched
    const removed = msgs.slice(0, r.removedCount);
    expect(removed.every((m) => m._tier === "summary")).toBe(true);
    expect(r.trimmed.every((m, i) => m === msgs[r.removedCount + i])).toBe(true);
    expect(r.trimmed.filter((m) => m._tier === "full").length).toBe(10);
    expect(r.trimmed.filter((m) => m._tier === "condensed").length).toBe(10);
  });

  test("removal is CONTINUOUS from the oldest end — no hole in the middle", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 2500); // shed 12 → Zone 3 only has 10

    expect(r.removedCount).toBe(10);
    // leftover is a contiguous suffix: seq values are consecutive, never skipped
    const seqs = r.trimmed.map((m) => m.seq);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1] + 1);
    expect(seqs[0]).toBe(11);
    expect(seqs[seqs.length - 1]).toBe(30);
  });

  test("Zone 1 (verbatim full) is NEVER removed — even at budget=1", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 1, { floor: 0 });

    expect(r.trimmed.filter((m) => m._tier === "full").length).toBe(10);
    expect(r.trimmed.filter((m) => m._tier === "condensed").length).toBe(10);
    expect(r.removedCount).toBe(10); // stopped exactly at the Zone-3 boundary
    expect(r.trimmed[0]._tier).toBe("condensed");
  });

  test("floor: at least ZONE1_FLOOR messages survive any trim", () => {
    const msgs = taggedHistory();
    // floor 25 → only 5 messages may ever be removed
    const r = ACO.trimZone3Only(msgs, 1, { floor: 25 });
    expect(r.trimmed.length).toBe(25);
    expect(r.removedCount).toBe(5);

    // default floor also holds on a 12-message history with a tiny budget
    const small = taggedHistory(4, 4, 4); // n=12, floor=10 → max removable 2
    const r2 = ACO.trimZone3Only(small, 1);
    expect(r2.trimmed.length).toBe(ACO.ZONE1_FLOOR);
  });

  test("Zone 3 exhausted → trim STOPS and reports (does not eat Zone 2)", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 1000);

    expect(r.zone3Exhausted).toBe(true);
    expect(r.totalChars).toBeGreaterThan(1000);
    expect(r.removedCount).toBe(10);
    expect(r.trimmed.every((m) => m._tier !== "summary")).toBe(true);
  });

  test("budget already fits → nothing removed, exact passthrough", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 99999);
    expect(r.removedCount).toBe(0);
    expect(r.zone3Removed).toBe(0);
    expect(r.zone3Exhausted).toBe(false);
    expect(r.trimmed).toBe(msgs);
  });

  test("topic tier counts as Zone 3 (oldest is trimmed first)", () => {
    const msgs = [
      { content: "t".repeat(100), _tier: "topic", seq: 1 },
      { content: "t".repeat(100), _tier: "topic", seq: 2 },
      { content: "f".repeat(100), _tier: "full", seq: 3 },
    ];
    const r = ACO.trimZone3Only(msgs, 400, { floor: 1 }); // 420 → shed 1 (floor 1 keeps 2)
    expect(r.removedCount).toBe(1);
    expect(r.trimmed[0]._tier).toBe("topic");
    expect(r.trimmed[r.trimmed.length - 1]._tier).toBe("full");
  });

  test("zone-tagged history is routed to the zone-aware path by trimToFitBudget", () => {
    const msgs = taggedHistory();
    const r = ACO.trimToFitBudget(msgs, 3500);
    expect(r.zone3Removed).toBe(5);
    expect(r.zone3Exhausted).toBe(false);
    expect(r.trimmed.every((m, i) => m === msgs[5 + i])).toBe(true);
  });

  test("untagged legacy arrays keep the original oldest-first behaviour", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({ content: "a".repeat(100), seq: i + 1 }));
    const r = ACO.trimToFitBudget(msgs, 1500); // 2800 → remove 10 (no floor, no tiers)
    expect(r.removedCount).toBe(10);
    expect(r.trimmed.length).toBe(10);
    expect(r.zone3Removed).toBeUndefined(); // legacy shape untouched
  });

  test("survivors still satisfy the W2-1 ledger partition (no gap/duplicate)", () => {
    const msgs = taggedHistory();
    const r = ACO.trimZone3Only(msgs, 3500);
    const ledger = buildZoneLedger(r.trimmed.length, {
      FULL_LIMIT: 10,
      CONDENSED_LIMIT: 20,
      SUMMARY_LIMIT: 30,
    });
    expect(assertZoneLedger(ledger)).toBe(true);
    expect(ledger.byTier.full.count).toBe(10);
  });
});
