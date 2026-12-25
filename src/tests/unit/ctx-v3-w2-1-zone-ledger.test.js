/**
 * [CTX-V3 W2-1] Zone Ledger — the partition contract for graduated compression.
 *
 * Audit defect: zone membership was always re-derived from "position from
 * latest" inside classify(). That is a partition today, but NOTHING asserted
 * it — a mis-computed boundary (or a message dropped while building the
 * history array) would silently lose messages in the MIDDLE of the
 * conversation ("amnesia in the middle") with no error anywhere.
 *
 * Contract locked here:
 *   1. for ANY N ≥ 1 and any zone boundaries, the ledger tiles seq 1..N
 *      exactly: no gap, no duplicate, no overlap
 *   2. tierForSeq agrees with classify() (position from latest)
 *   3. assertZoneLedger FAILS LOUD on gap / overlap / wrong count
 *   4. boundaries larger than N clamp (never negative ranges)
 */
const { describe, test, expect } = globalThis;
const { buildZoneLedger, assertZoneLedger, tierForSeq, summarizeLedger } = require("../../runtime/sdk/zone-ledger.js");
const { __buildZoneLedger, __assertZoneLedger, __tierForSeq } = require("../../runtime/sdk/graduated-summarizer.js");

// classify() semantics: 1 = newest.
function classifyPos(pos, z) {
  if (pos <= z.FULL_LIMIT) return "full";
  if (pos <= z.CONDENSED_LIMIT) return "condensed";
  if (pos <= z.SUMMARY_LIMIT) return "summary";
  return "topic";
}

const ZONE_SETS = [
  { FULL_LIMIT: 30, CONDENSED_LIMIT: 80, SUMMARY_LIMIT: 150 },
  { FULL_LIMIT: 10, CONDENSED_LIMIT: 10, SUMMARY_LIMIT: 10 },
  { FULL_LIMIT: 0, CONDENSED_LIMIT: 5, SUMMARY_LIMIT: 20 },
  { FULL_LIMIT: 1, CONDENSED_LIMIT: 2, SUMMARY_LIMIT: 3 },
  { FULL_LIMIT: 500, CONDENSED_LIMIT: 900, SUMMARY_LIMIT: 1200 },
];

describe("CTX-V3 W2-1 — zone ledger partition contract", () => {
  test("property: every N (1..200) × every zone set tiles 1..N exactly", () => {
    for (const z of ZONE_SETS) {
      for (let n = 1; n <= 200; n++) {
        const ledger = buildZoneLedger(n, z);
        expect(assertZoneLedger(ledger)).toBe(true);

        // explicit coverage check, independent of the assert helper
        const seen = new Array(n + 1).fill(0);
        for (const zz of ledger.zones) {
          for (let seq = zz.lo; seq <= zz.hi; seq++) seen[seq]++;
        }
        for (let seq = 1; seq <= n; seq++) expect(seen[seq]).toBe(1);

        // counts add up to the message count
        const total = ledger.zones.reduce((a, b) => a + b.count, 0);
        expect(total).toBe(n);
      }
    }
  });

  test("tierForSeq matches classify() for every position (1 = newest)", () => {
    for (const z of ZONE_SETS) {
      for (let n = 1; n <= 120; n++) {
        const ledger = buildZoneLedger(n, z);
        for (let i = 0; i < n; i++) {
          const seq = i + 1; // 1 = oldest
          const posFromLatest = n - i;
          expect(tierForSeq(ledger, seq)).toBe(classifyPos(posFromLatest, z));
        }
      }
    }
  });

  test("assertZoneLedger FAILS LOUD on a gap in the middle", () => {
    const ledger = buildZoneLedger(100, ZONE_SETS[0]);
    // punch a hole: drop the last seq of the summary zone from coverage
    const bad = {
      count: ledger.count,
      zones: ledger.zones.map((z) => ({ ...z })),
    };
    const summary = bad.zones.find((z) => z.tier === "summary");
    summary.count -= 1;
    summary.hi -= 1;
    expect(() => assertZoneLedger(bad)).toThrow(/GAP|coverage/i);
  });

  test("assertZoneLedger FAILS LOUD on a duplicate / overlap", () => {
    const ledger = buildZoneLedger(100, ZONE_SETS[0]);
    const bad = { count: ledger.count, zones: ledger.zones.map((z) => ({ ...z })) };
    const full = bad.zones.find((z) => z.tier === "full");
    full.lo -= 1;
    full.count += 1;
    expect(() => assertZoneLedger(bad)).toThrow(/OVERLAP|DUPLICATE/i);
  });

  test("assertZoneLedger FAILS LOUD on an incoherent count", () => {
    const ledger = buildZoneLedger(100, ZONE_SETS[0]);
    const bad = { count: ledger.count, zones: ledger.zones.map((z) => ({ ...z })) };
    bad.zones.find((z) => z.tier === "full").count += 3;
    expect(() => assertZoneLedger(bad)).toThrow(/count mismatch/i);
  });

  test("boundaries larger than N clamp — never a negative range", () => {
    const ledger = buildZoneLedger(7, { FULL_LIMIT: 30, CONDENSED_LIMIT: 80, SUMMARY_LIMIT: 150 });
    expect(assertZoneLedger(ledger)).toBe(true);
    expect(ledger.byTier.full.count).toBe(7);
    expect(ledger.byTier.topic.count).toBe(0);
    expect(ledger.byTier.summary.count).toBe(0);
  });

  test("count 0 is a valid empty ledger", () => {
    const ledger = buildZoneLedger(0, ZONE_SETS[0]);
    expect(assertZoneLedger(ledger)).toBe(true);
    expect(tierForSeq(ledger, 1)).toBeNull();
  });

  test("graduated-summarizer re-exports the ledger helpers (wiring is real)", () => {
    expect(typeof __buildZoneLedger).toBe("function");
    expect(typeof __assertZoneLedger).toBe("function");
    expect(typeof __tierForSeq).toBe("function");
    const l = __buildZoneLedger(50, ZONE_SETS[0]);
    expect(__assertZoneLedger(l)).toBe(true);
    expect(summarizeLedger(l)).toContain("n=50");
  });
});
