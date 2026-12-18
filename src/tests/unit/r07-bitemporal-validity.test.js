/**
 * BT — DCI memory: bi-temporal validity (valid_at / invalid_at)
 *
 * Guards the Zep-style bi-temporal addition:
 *   - A superseded fact carries valid_at (when it became true) and
 *     invalid_at (when a newer fact displaced it).
 *   - The surviving fact carries valid_at and invalid_at === null (open-ended).
 *   - Repeat events (same object) and exempt categories never get intervals.
 *   - formatFacts renders the window so the model can reason "true then, not now".
 *   - Kill switch DCI_DISABLE_BITEMPORAL=1 removes the fields entirely
 *     (proves the change is additive and reversible).
 *
 * NOTE: _applySupersession mutates the fact objects it is given (pre-existing
 * R07 behaviour), so every test builds a FRESH copy — otherwise one test's
 * stamped valid_at leaks into the next test's fixtures.
 *
 * Additive metadata only — disk .facts.json is never rewritten.
 */
const path = require("path");

const MOD = path.resolve(__dirname, "../../memory-dci-pure/fact-extractor.js");

function fresh(rows) {
  return rows.map((r) => ({ ...r }));
}

function mkIndex() {
  const { FactIndex } = require(MOD);
  const idx = Object.create(FactIndex.prototype);
  idx._facts = [];
  idx._byEntity = new Map();
  idx._byCategory = new Map();
  idx._bySession = new Map();
  idx._loaded = true;
  idx._idf = null;
  return idx;
}

const CORRECTION_ROWS = [
  { subject: "Andy", predicate: "lives in", object: "Sydney", category: "personal", date: "2026-01-10" },
  { subject: "Andy", predicate: "lives in", object: "Melbourne", category: "personal", date: "2026-09-01" },
];

const REPEAT_EVENT_ROWS = [
  { subject: "Andy", predicate: "visited", object: "Japan", category: "travel", date: "2026-03-01" },
  { subject: "Andy", predicate: "visited", object: "Japan", category: "travel", date: "2026-08-01" },
];

describe("BT bi-temporal validity — valid_at / invalid_at", () => {
  it("superseded fact gets valid_at = its own date, invalid_at = displacing date", () => {
    const idx = mkIndex();
    const out = idx._applySupersession(fresh(CORRECTION_ROWS));
    const sydney = out.find((f) => f.object === "Sydney");
    expect(sydney.superseded).toBe(true);
    expect(sydney.valid_at).toBe("2026-01-10");
    expect(sydney.invalid_at).toBe("2026-09-01");
  });

  it("surviving fact is open-ended: valid_at set, invalid_at === null", () => {
    const idx = mkIndex();
    const out = idx._applySupersession(fresh(CORRECTION_ROWS));
    const melb = out.find((f) => f.object === "Melbourne");
    expect(melb.superseded).toBeFalsy();
    expect(melb.valid_at).toBe("2026-09-01");
    expect(melb.invalid_at).toBeNull();
  });

  it("repeat events (same object) get no interval — timeline stays intact", () => {
    const idx = mkIndex();
    const out = idx._applySupersession(fresh(REPEAT_EVENT_ROWS));
    for (const f of out) {
      expect(f.superseded).toBeFalsy();
      expect(f.invalid_at).toBeUndefined();
    }
  });

  it("single fact is untouched — intervals are stamped only on real corrections", () => {
    // No opposing fact ⇒ no supersession group ⇒ no validity window. Keeps the
    // change strictly additive: metadata appears only where a correction
    // actually happened.
    const idx = mkIndex();
    const out = idx._applySupersession(fresh([CORRECTION_ROWS[0]]));
    expect(out.length).toBe(1);
    expect(out[0].valid_at).toBeUndefined();
    expect(out[0].invalid_at).toBeUndefined();
  });

  it("formatFacts renders the validity window", () => {
    const idx = mkIndex();
    const out = idx._applySupersession(fresh(CORRECTION_ROWS));
    const sydney = out.find((f) => f.object === "Sydney");
    const line = idx.formatFacts([sydney]);
    expect(line).toContain("SUPERSEDED");
    expect(line).toContain("Melbourne");
    expect(line).toContain("2026-01-10");
    expect(line).toContain("2026-09-01");
    expect(line).toContain("valid");
  });

  it("kill switch DCI_DISABLE_BITEMPORAL=1 removes the fields (reversible)", () => {
    // Vitest intercepts `require` through Vite's module graph, so deleting
    // require.cache does not reload module-level constants. Prove the kill
    // switch in a real child process instead — that is the actual deploy path.
    const { execFileSync } = require("child_process");
    const script = `
      const { FactIndex } = require(${JSON.stringify(MOD)});
      const idx = Object.create(FactIndex.prototype);
      idx._facts = []; idx._byEntity = new Map(); idx._byCategory = new Map();
      idx._bySession = new Map(); idx._loaded = true; idx._idf = null;
      const out = idx._applySupersession(${JSON.stringify(CORRECTION_ROWS)});
      const sydney = out.find((f) => f.object === "Sydney");
      const line = idx.formatFacts([sydney]);
      process.stdout.write(JSON.stringify({
        superseded: sydney.superseded,
        valid_at: sydney.valid_at === undefined ? "__undef__" : sydney.valid_at,
        invalid_at: sydney.invalid_at === undefined ? "__undef__" : sydney.invalid_at,
        line,
      }));
    `;
    const raw = execFileSync(process.execPath, ["-e", script], {
      timeout: 120000,
      encoding: "utf8",
      env: { ...process.env, DCI_DISABLE_BITEMPORAL: "1" },
    });
    const res = JSON.parse(raw);
    expect(res.superseded).toBe(true); // supersession itself unaffected
    expect(res.valid_at).toBe("__undef__");
    expect(res.invalid_at).toBe("__undef__");
    expect(res.line).not.toContain("valid 2026");
  });
});
