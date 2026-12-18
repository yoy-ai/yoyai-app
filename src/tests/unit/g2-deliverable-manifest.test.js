/**
 * Unit tests — G2 deliverable-manifest (report-storm fix, 2026-11-05)
 * Covers: slug stability, token extraction, overlap math, record→check
 * round-trip (reuse hit), unrelated topic (allow), stale entry expiry.
 *
 * [C756 2026-11-07] Two fixes to the HARNESS (production logic untouched):
 *   1. Manifest dir isolated via the C747 env override (YOY_DELIVERABLE_MANIFEST_DIR)
 *      → the suite never reads/writes the real shared-knowledge manifests, and
 *      unrelated-topic assertions can't be polluted by live machine manifests.
 *   2. The reuse-path test now creates the REAL file before check(). D35-F002
 *      (2026-11-06) made reuse point only at files that actually exist on disk
 *      (stale probe → fall through to allow). The old test recorded a phantom
 *      /tmp path, so reuse correctly degraded to allow and the test went red.
 *      The production guard is the fix that caught a real d35 bug — the test
 *      now honours it: write the file, assert reuse, clean up.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const MOD_PATH = path.join(__dirname, "..", "..", "runtime", "deliverable-manifest.js");
const { check, record, _slug, _tokens, _overlap } = require(MOD_PATH);

// C747 isolation: point _manifestDir() at a throwaway temp dir for this suite.
const MANIFEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "g2-manifest-test-"));
process.env.YOY_DELIVERABLE_MANIFEST_DIR = MANIFEST_DIR;

// [debt beat 2026-11-13] Single owner for best-effort temp cleanup.
// Replaces THREE bare empty-catch copies. The afterEach copy also cleared
// `created` inside its own loop, so only the FIRST artefact was ever removed
// and the rest leaked into later tests. rmSync({force,recursive}) cannot throw
// for a missing path; if it ever does, the failure is logged ONCE per path
// shape instead of vanishing.
const _cleanupWarned = new Set();
function _bestEffortRemove(target) {
  if (!target) return;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    const site = path.basename(String(target)).replace(/\d+/g, "#");
    if (_cleanupWarned.has(site)) return;
    _cleanupWarned.add(site);
    console.warn(`[g2-manifest-test] cleanup could not remove (${site}): ${(e && e.message) || e}`);
  }
}

describe("deliverable-manifest (G2 report-storm dedup)", () => {
  const created = [];

  afterEach(() => {
    // splice(0) empties the ledger BEFORE removing, so every artefact is
    // cleaned (the old loop zeroed `created` mid-iteration, keeping only one).
    for (const f of created.splice(0)) _bestEffortRemove(f);
  });

  afterAll(() => {
    delete process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    _bestEffortRemove(MANIFEST_DIR);
  });

  test("slug: stable, lowercase, CJK kept, trimmed to 64", () => {
    expect(_slug("Tokyo Trip Report!!")).toBe(_slug("tokyo trip report"));
    expect(_slug("東京旅行報告")).toContain("東京旅行報告");
    expect(_slug("a".repeat(200)).length).toBeLessThanOrEqual(64);
  });

  test("tokens: stop-words + numbers dropped, CJK runs kept", () => {
    const t = _tokens("Tokyo 14 Spots FINAL Report v2");
    expect(t.has("tokyo")).toBe(true);
    expect(t.has("spots")).toBe(true);
    expect(t.has("report")).toBe(false); // stop-word
    expect(t.has("14")).toBe(false); // pure number
  });

  test("[2026-11-11 bigram] CJK paraphrase titles share bigrams — storm bypass closed", () => {
    // Pre-fix: each CJK run was ONE opaque token, so "收尾計劃" vs "收尾實況"
    // shared ZERO tokens and the gate passed → 4 near-identical reports/30min.
    const plan = _tokens("AME Outstanding 收尾計劃");
    const act = _tokens("AME Outstanding 收尾實況");
    expect(_overlap(plan, act)).toBeGreaterThanOrEqual(0.6);
    expect(plan.has("收尾")).toBe(true); // sliding bigram
    // short latin stems now participate (was >=4 chars → "ame" dropped)
    expect(plan.has("ame")).toBe(true);
    // single-char CJK run still counts
    expect(_tokens("AME 測").has("測")).toBe(true);
  });

  test("overlap: symmetric-ish min-set ratio", () => {
    const a = _tokens("tokyo spots ghibli");
    const b = _tokens("tokyo spots ghibli museum");
    expect(_overlap(a, b)).toBe(1); // a fully inside b
    expect(_overlap(_tokens("tokyo"), _tokens("plumbing sinks"))).toBe(0);
  });

  test("record → check: same topic returns reuse with existingPath", () => {
    const fp = path.join(os.tmpdir(), "g2-test-dup.docx");
    fs.writeFileSync(fp, "probe"); // [D35-F002] reuse requires a REAL file on disk
    created.push(fp);
    expect(record({ title: "G2 Storm Probe Alpha", filePath: fp, source: "test" })).toBe(true);
    created.push(path.join(MANIFEST_DIR, _slug("G2 Storm Probe Alpha") + ".json"));
    const gate = check({ title: "G2 Storm Probe Alpha Report FINAL" });
    expect(gate.action).toBe("reuse");
    expect(gate.existingPath).toBe(fp);
    expect(gate.matchedTopic).toContain("G2 Storm Probe Alpha");
  });

  test("check: phantom recorded path degrades to allow (D35-F002 stale-probe contract)", () => {
    // The exact regression this suite hit: manifest entry whose file does NOT
    // exist must NOT be reported as reuse — fall through to allow.
    const phantom = path.join(os.tmpdir(), "g2-test-phantom-gone.docx");
    _bestEffortRemove(phantom);
    expect(record({ title: "G2 Phantom Probe Gamma", filePath: phantom, source: "test" })).toBe(true);
    created.push(path.join(MANIFEST_DIR, _slug("G2 Phantom Probe Gamma") + ".json"));
    const gate = check({ title: "G2 Phantom Probe Gamma Report" });
    expect(gate.action).toBe("allow");
  });

  test("check: unrelated topic → allow", () => {
    const gate = check({ title: "Kitchen Renovation Quote Breakdown Q3" });
    expect(gate.action).toBe("allow");
  });

  test("check: stale entry (>dedupHours) → allow", () => {
    const slug = _slug("G2 Stale Probe Beta");
    const file = path.join(MANIFEST_DIR, slug + ".json");
    const stale = {
      slug,
      topic: "G2 Stale Probe Beta",
      files: [
        {
          path: "/tmp/old.docx",
          title: "G2 Stale Probe Beta",
          source: "test",
          at: new Date(Date.now() - 25 * 36e5).toISOString(),
        },
      ],
      updatedAt: new Date(Date.now() - 25 * 36e5).toISOString(),
    };
    fs.mkdirSync(MANIFEST_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(stale));
    created.push(file);
    const gate = check({ title: "G2 Stale Probe Beta", dedupHours: 24 });
    expect(gate.action).toBe("allow");
  });

  test("dedup must never throw — garbage input returns allow", () => {
    expect(check({ title: null, outPath: undefined }).action).toBe("allow");
    expect(record({})).toBe(false);
  });
});
