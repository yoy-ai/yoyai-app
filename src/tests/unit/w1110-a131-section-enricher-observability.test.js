/**
 * Pin test — W1110-A131: section-enricher failure observability.
 *
 * WHY: src/runtime/sdk/section-enricher.js is the Phase 4c seam that runs once
 * per 4h session (ONE controlled LLM call) to keep the relationship / emotional
 * sections of the system prompt fresh. Both of its failure modes sat in bare
 * `catch (_) {}` blocks, so a permanent outage (corrupt enricher state, bad
 * generativeService wiring, emotional store unreadable) was indistinguishable
 * from "enricher ran, had nothing to add" — the only symptom being slightly
 * blander replies over weeks.
 *
 * Contract pinned here (behavioural, via a require.cache-injected harness):
 *   1. Non-fatal: a throwing dep never escapes fireSectionEnricher, never
 *      raises unhandledRejection, and the healthy dep still runs.
 *   2. Degraded ≠ dark: emotional-store failure still calls enrichSections with
 *      emotionalMemory: [] and the real sessionCount (no silent skip).
 *   3. Counters: emoMemFailures / enrichFailures increment per occurrence and
 *      are readable via getSectionEnricherStats().
 *   4. Log hygiene: one warn per site per process — repeat failures bump the
 *      counter without spamming. Happy path warns ZERO times.
 *   5. Fire-and-forget: returns undefined synchronously (host does not await).
 *   6. Hostile error objects (getter that throws) cannot break diagnostics.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const SRC = path.resolve(__dirname, "..", "..");
const MOD = path.join(SRC, "runtime", "sdk", "section-enricher.js");
const HARNESS = path.join(SRC, "tests", "fixtures", "w1110-a131-section-enricher-harness.js");

let out = null;
let runErr = null;

describe("W1110-A131 section-enricher observability", () => {
  beforeAll(() => {
    const r = spawnSync(process.execPath, [HARNESS, SRC], { encoding: "utf8", timeout: 30000 });
    if (r.status !== 0) {
      runErr = `harness exit ${r.status}: ${(r.stderr || "").slice(0, 400)}`;
      return;
    }
    try {
      out = JSON.parse(r.stdout);
    } catch (_e) {
      runErr = `harness output not JSON: ${(r.stdout || "").slice(0, 400)}`;
    }
  });

  it("harness runs clean", () => {
    expect(runErr).toBe(null);
    expect(out).toBeTruthy();
  });

  it("source: both catch sites carry real counters (no bare empty catch)", () => {
    const src = fs.readFileSync(MOD, "utf8");
    expect(src).toContain("emoMemFailures += 1");
    expect(src).toContain("enrichFailures += 1");
    expect(src).toContain("getSectionEnricherStats");
    // the two original silent paths still exist as catches — now instrumented
    expect((src.match(/catch \(_e\)/g) || []).length).toBe(2);
    expect((src.match(/catch \(_err\)/g) || []).length).toBe(1); // hostile-getter guard
    expect(src).not.toMatch(/catch \(_\) \{\s*\}/);
  });

  it("S1: emotional-store failure degrades, still enriches, warns once", () => {
    const s = out.scenarios.s1;
    expect(s.returnValue).toBe("undefined");
    expect(s.calls).toBe(1);
    expect(s.emotionalMemory).toEqual([]);
    expect(s.sessionCount).toBe(7);
    expect(s.gs).toBe("GS");
    expect(s.warns.length).toBe(1);
    expect(s.warns[0]).toContain("emotional memory unavailable");
    expect(s.warns[0]).toContain("emo-store corrupt");
    expect(s.delta).toEqual({ emoMemFailures: 1, enrichFailures: 0 });
  });

  it("S2: enrichSections throw stays non-fatal and is counted", () => {
    const s = out.scenarios.s2;
    expect(s.warns.length).toBe(1);
    expect(s.warns[0]).toContain("section enrichment failed");
    expect(s.warns[0]).toContain("enricher state unreadable");
    expect(s.delta).toEqual({ emoMemFailures: 0, enrichFailures: 1 });
  });

  it("S3: repeat failures bump counter without duplicate warns", () => {
    const s = out.scenarios.s3;
    expect(s.warns).toEqual([]);
    expect(s.delta).toEqual({ emoMemFailures: 2, enrichFailures: 0 });
  });

  it("S4: happy path forwards emotional context and warns zero times", () => {
    const s = out.scenarios.s4;
    expect(s.emotionalMemory).toEqual(["[joy] happy", "[calm] "]);
    expect(s.sessionCount).toBe(12);
    expect(s.userText).toBe("q");
    expect(s.aiText).toBe("answer text");
    expect(s.warns).toEqual([]);
    expect(s.delta).toEqual({ emoMemFailures: 0, enrichFailures: 0 });
  });

  it("S5: hostile error getter cannot break the seam or diagnostics", () => {
    const s = out.scenarios.s5;
    expect(s.threw).toBe(null);
    expect(s.delta.enrichFailures).toBe(1);
  });

  it("no unhandled rejections anywhere in the run", () => {
    expect(out.unhandled).toEqual([]);
  });
});
