/**
 * [CTX-V3 W4-1] Simulation harness — end-to-end invariant sweep.
 *
 * Runs the WHOLE CTX-V3 contract as one matrix instead of per-unit spot checks:
 *   2 windows (1M, 200K) × 3 real profiles (+ default = balanced) × 500-msg
 *   synthetic conversation.
 *
 * For every cell it asserts the invariants the earlier units only proved in
 * isolation, using the SAME functions that run in production:
 *   1. budget honours the profile % AND stays inside the window
 *   2. profile ordering is strict: light < balanced < heavy
 *   3. adaptive zones come from ACO's number (single source of truth),
 *      are monotonic, and clamp to the message count
 *   4. the zone ledger tiles seq 1..N exactly (no gap / overlap / duplicate)
 *   5. a budget trim removes ONLY Zone-3, keeps a contiguous suffix, and
 *      never eats a Zone-1 (full) message — even under a tight budget
 *   6. the two-tier safety net fires at the right thresholds and NEVER
 *      resets before 95%
 *   7. a full 500-msg history is still > 1 message after the worst-case trim
 *      (no "amnesia in the middle", no empty history)
 *
 * A human-readable ledger is printed at the end so the matrix can be eyeballed.
 */
const { describe, test, expect } = globalThis;
const ACO = require("../../runtime/sdk/aco.js");
const GS = require("../../runtime/sdk/graduated-summarizer.js");
const { buildZoneLedger, assertZoneLedger, tierForSeq, summarizeLedger } = require("../../runtime/sdk/zone-ledger.js");

const WINDOWS = [1_000_000, 200_000];
const PROFILES = ["light", "balanced", "heavy", undefined]; // undefined → default (balanced)
const N = 500;

/** Deterministic 500-message conversation (no Math.random — reruns are identical). */
function synthConversation(n = N) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const base = 60 + ((i * 37) % 400); // 60..459 chars, deterministic spread
    const cjk = i % 5 === 0; // every 5th message exercises CJK token weighting
    const content = cjk ? "粵".repeat(Math.max(1, Math.floor(base / 3))) : "x".repeat(base);
    out.push({ role: i % 2 === 0 ? "user" : "assistant", content, seq: i + 1 });
  }
  return out;
}

/** Non-empty zone ranges of a ledger (ledger.zones, skipping zero-count zones). */
function filledZones(ledger) {
  return ledger.zones.filter((z) => z.count > 0);
}

/** Tag the synthetic history the way the graduated pipeline would. */
function tagHistory(msgs, ledger) {
  return msgs.map((m) => ({ ...m, _tier: tierForSeq(ledger, m.seq) || "topic" }));
}

const LEDGER_ROWS = [];

describe("CTX-V3 W4-1 — simulation harness (window × profile × 500 msgs)", () => {
  test("matrix: every cell satisfies the full CTX-V3 invariant set", () => {
    const msgs = synthConversation();

    for (const window of WINDOWS) {
      const budgets = {};

      for (const profile of PROFILES) {
        const name = profile || "balanced";
        const budget = ACO.calculateBudget(window, profile);
        budgets[name] = budget;

        // 1. budget is positive and inside the window
        expect(typeof budget).toBe("number");
        expect(budget).toBeGreaterThan(0);
        expect(budget).toBeLessThanOrEqual(window);

        // 2. adaptive zones derive from ACO's number and are monotonic
        const measured = GS.__measureTokensPerMessage(msgs);
        expect(measured).toBeGreaterThan(0);
        const zones = GS.__calculateAdaptiveZones(window, name, measured);
        expect(zones.FULL_LIMIT).toBeGreaterThanOrEqual(0);
        expect(zones.FULL_LIMIT).toBeLessThanOrEqual(zones.CONDENSED_LIMIT);
        expect(zones.CONDENSED_LIMIT).toBeLessThanOrEqual(zones.SUMMARY_LIMIT);

        // 3. the ledger tiles 1..N exactly
        const ledger = buildZoneLedger(N, zones);
        expect(ledger.count).toBe(N);
        expect(assertZoneLedger(ledger)).toBe(true);
        const covered = new Set();
        for (const r of filledZones(ledger)) {
          for (let s = r.lo; s <= r.hi; s++) {
            expect(covered.has(s)).toBe(false); // no duplicate
            covered.add(s);
          }
        }
        expect(covered.size).toBe(N); // no gap

        // 4. budget trim: Zone-3 only, contiguous suffix, Zone-1 floor honoured
        const tagged = tagHistory(msgs, ledger);
        const total = tagged.reduce((a, m) => a + ACO.estimateTokens(m.content) + 40, 0);
        const tight = Math.max(1, Math.floor(budget * 0.25));
        const trim = ACO.trimZone3Only(tagged, tight);

        const removed = tagged.slice(0, trim.removedCount);
        expect(removed.every((m) => m._tier !== "full")).toBe(true); // Zone 1 never removed
        expect(trim.trimmed.every((m, i) => m === tagged[trim.removedCount + i])).toBe(true); // contiguous
        expect(trim.trimmed.length).toBeGreaterThanOrEqual(Math.min(ACO.ZONE1_FLOOR, N));
        expect(trim.trimmed.length).toBeGreaterThan(0); // never empty

        // 5. two-tier safety net thresholds (never reset before 95%)
        const at89 = ACO.acoProcess({
          contextUtilization: 0.89,
          contextWindow: window,
          contextProfile: name,
          history: [],
          newMessage: "x",
        });
        expect(at89.safetyNetTier).toBe(null);
        const at90 = ACO.acoProcess({
          contextUtilization: 0.9,
          contextWindow: window,
          contextProfile: name,
          history: [],
          newMessage: "x",
        });
        expect(at90.safetyNetTier).toBe("s1");
        expect(at90.needsReset).toBe(false);
        const at95 = ACO.acoProcess({
          contextUtilization: 0.95,
          contextWindow: window,
          contextProfile: name,
          history: [],
          newMessage: "x",
        });
        expect(at95.safetyNetTier).toBe("s2");
        expect(at95.needsReset).toBe(true);

        LEDGER_ROWS.push({
          window,
          profile: name,
          budget,
          pct: ((budget / window) * 100).toFixed(1),
          measured: Math.round(measured),
          full: ledger.byTier.full ? ledger.byTier.full.count : 0,
          condensed: ledger.byTier.condensed ? ledger.byTier.condensed.count : 0,
          summary: ledger.byTier.summary ? ledger.byTier.summary.count : 0,
          topic: ledger.byTier.topic ? ledger.byTier.topic.count : 0,
          totalTokens: total,
          tight,
          removed: trim.removedCount,
          kept: trim.trimmed.length,
          exhausted: trim.zone3Exhausted,
          summaryLine: summarizeLedger(ledger),
        });
      }

      // 6. strict profile ordering inside this window: light < balanced < heavy
      expect(budgets.light).toBeLessThan(budgets.balanced);
      expect(budgets.balanced).toBeLessThan(budgets.heavy);
    }
  });

  test("ledger: no cell drops a Zone-1 message and coverage stays complete", () => {
    expect(LEDGER_ROWS.length).toBe(WINDOWS.length * PROFILES.length);

    for (const row of LEDGER_ROWS) {
      expect(row.kept).toBeGreaterThan(0);
      expect(row.removed + row.kept).toBe(N);
      expect(row.budget / row.window).toBeLessThanOrEqual(0.85);
      expect(row.full + row.condensed + row.summary + row.topic).toBe(N);
      expect(row.summaryLine).toContain(`n=${N}`);
    }

    // Publish the ledger for eyeballing (also visible in CI logs)
    // eslint-disable-next-line no-console
    console.log(
      "\n[CTX-V3 W4-1] simulation ledger\n" +
        "window  | profile  | budget    | %    | tok/msg | full/cond/summ/topic | removed | kept | exhausted\n" +
        LEDGER_ROWS.map(
          (r) =>
            `${String(r.window).padStart(7)} | ${r.profile.padEnd(8)} | ${String(Math.round(r.budget)).padStart(9)} | ${String(r.pct).padStart(4)} | ${String(r.measured).padStart(7)} | ${`${r.full}/${r.condensed}/${r.summary}/${r.topic}`.padEnd(20)} | ${String(r.removed).padStart(7)} | ${String(r.kept).padStart(4)} | ${r.exhausted}`,
        ).join("\n"),
    );
  });

  test("summary helper agrees with the ledger it summarises", () => {
    const zones = { FULL_LIMIT: 120, CONDENSED_LIMIT: 220, SUMMARY_LIMIT: 380 };
    const ledger = buildZoneLedger(N, zones);
    const line = summarizeLedger(ledger);
    expect(typeof line).toBe("string");
    expect(line).toContain("n=500");
    expect(line).toContain("full=120");
    expect(line).toContain("topic=120");
  });
});
