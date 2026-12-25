/**
 * [CTX-V3 W2-1] Zone Ledger — the partition CONTRACT for graduated compression.
 *
 * Problem this closes (defect from the CTX-V3 audit):
 *   Zone membership was always re-derived from "position from latest" inside
 *   `classify()`. That is a partition today, but NOTHING asserted it: if a
 *   boundary was ever mis-computed (or a message was dropped while building
 *   the history array), the turn would silently lose messages — a gap in the
 *   middle of the conversation, i.e. "amnesia in the middle", with no error.
 *
 * Invariants locked here (checked on every build, property-tested in CI):
 *   1. seq is 1..N, one per message, monotonic (1 = oldest, N = newest)
 *   2. every seq belongs to EXACTLY ONE zone (no duplicates)
 *   3. the zones are CONTIGUOUS: zone[k].lo === zone[k-1].hi + 1 (no gaps)
 *   4. coverage: first non-empty zone starts at 1, last ends at N
 *
 * Zone boundaries are expressed the way `classify()` already speaks them:
 * counts from the LATEST message (1 = newest). So Zone 1 (FULL) is the newest
 * messages, Zone 4 (TOPIC) is the oldest. In seq space that is the reverse.
 */

const TIERS = {
  FULL: "full",
  CONDENSED: "condensed",
  SUMMARY: "summary",
  TOPIC: "topic",
};

// Ascending seq order (oldest → newest).
const LEDGER_ORDER = [TIERS.TOPIC, TIERS.SUMMARY, TIERS.CONDENSED, TIERS.FULL];

function _toCount(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Build the zone ledger for `count` messages given zone boundaries measured
 * from the latest message (FULL_LIMIT / CONDENSED_LIMIT / SUMMARY_LIMIT).
 *
 * @param {number} count  number of messages (seq 1..count)
 * @param {object} zones  { FULL_LIMIT, CONDENSED_LIMIT, SUMMARY_LIMIT }
 * @returns {{count:number, zones:Array<{tier:string,lo:number,hi:number,count:number}>, byTier:object}}
 */
function buildZoneLedger(count, zones) {
  const n = _toCount(count);
  const z = zones || {};

  // Cumulative limits from the latest message, clamped to [0, n] and monotonic.
  const fullLim = Math.min(_toCount(z.FULL_LIMIT), n);
  const condLim = Math.min(Math.max(_toCount(z.CONDENSED_LIMIT), fullLim), n);
  const sumLim = Math.min(Math.max(_toCount(z.SUMMARY_LIMIT), condLim), n);

  // seq ranges (seq 1 = oldest, seq n = newest)
  const ranges = [
    // topic = oldest tail beyond SUMMARY_LIMIT
    { tier: TIERS.TOPIC, lo: 1, hi: n - sumLim },
    { tier: TIERS.SUMMARY, lo: n - sumLim + 1, hi: n - condLim },
    { tier: TIERS.CONDENSED, lo: n - condLim + 1, hi: n - fullLim },
    { tier: TIERS.FULL, lo: n - fullLim + 1, hi: n },
  ];

  const out = [];
  const byTier = {};
  for (const r of ranges) {
    const cnt = r.hi >= r.lo ? r.hi - r.lo + 1 : 0;
    const entry =
      cnt > 0 ? { tier: r.tier, lo: r.lo, hi: r.hi, count: cnt } : { tier: r.tier, lo: 0, hi: -1, count: 0 };
    out.push(entry);
    byTier[r.tier] = entry;
  }

  return { count: n, zones: out, byTier };
}

/**
 * Assert the partition contract. Throws (fail loud) on any violation:
 * duplicate seq, gap, overlap, wrong count, missing coverage.
 */
function assertZoneLedger(ledger) {
  if (!ledger || typeof ledger !== "object") throw new Error("[zone-ledger] ledger missing");
  const n = ledger.count;
  if (!Number.isInteger(n) || n < 0) throw new Error(`[zone-ledger] bad count: ${n}`);
  if (!Array.isArray(ledger.zones)) throw new Error("[zone-ledger] zones missing");

  if (n === 0) return true;

  const nonEmpty = ledger.zones.filter((z) => z.count > 0);
  if (nonEmpty.length === 0) throw new Error(`[zone-ledger] no zone covers count=${n}`);

  let expected = 1;
  for (const z of nonEmpty) {
    if (!Number.isInteger(z.lo) || !Number.isInteger(z.hi) || !Number.isInteger(z.count)) {
      throw new Error(`[zone-ledger] non-integer range in zone ${z.tier}`);
    }
    if (z.hi < z.lo) throw new Error(`[zone-ledger] inverted range in zone ${z.tier}: ${z.lo}..${z.hi}`);
    if (z.count !== z.hi - z.lo + 1) {
      throw new Error(`[zone-ledger] count mismatch in zone ${z.tier}: count=${z.count} range=${z.lo}..${z.hi}`);
    }
    if (z.lo !== expected) {
      const kind = z.lo < expected ? "OVERLAP/DUPLICATE" : "GAP";
      throw new Error(`[zone-ledger] ${kind} before zone ${z.tier}: expected lo=${expected}, got ${z.lo}`);
    }
    expected = z.hi + 1;
  }
  if (expected !== n + 1) {
    throw new Error(`[zone-ledger] coverage ends at ${expected - 1}, expected ${n}`);
  }
  return true;
}

/** Tier for a 1-based seq (1 = oldest). Returns null when out of range. */
function tierForSeq(ledger, seq) {
  if (!ledger || !Number.isInteger(seq) || seq < 1 || seq > ledger.count) return null;
  for (const z of ledger.zones) {
    if (z.count > 0 && seq >= z.lo && seq <= z.hi) return z.tier;
  }
  return null;
}

/** One-line summary for logs. */
function summarizeLedger(ledger) {
  if (!ledger || !Array.isArray(ledger.zones)) return "ledger(none)";
  const parts = LEDGER_ORDER.map((t) => {
    const z = ledger.byTier ? ledger.byTier[t] : ledger.zones.find((x) => x.tier === t);
    return `${t}=${z && z.count ? z.count : 0}`;
  });
  return `ledger(n=${ledger.count} ${parts.join(" ")})`;
}

module.exports = {
  TIERS,
  LEDGER_ORDER,
  buildZoneLedger,
  assertZoneLedger,
  tierForSeq,
  summarizeLedger,
};
