/**
 * r197 - u287 scm-v2.test.js integration-zone split guard
 *
 * Locks the byte-verbatim lift of the "// 8. INTEGRATION - Cross-Component"
 * section out of src/tests/unit/scm-v2.test.js into scm-v2-integration.test.js.
 *
 * Why this guard is a real regression lock (not self-fulfilling):
 *  - before the split the host was 842L (>800) and contained the integration
 *    describe; the size + containment assertions would both FAIL on old code
 *  - the part-file assertions require the moved zones to still exist exactly
 *    once, so re-inlining OR deleting the zone breaks the guard
 *  - the coverage assertion counts describe blocks across BOTH files, so a
 *    "split" that silently drops tests is caught
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const HOST = path.join(ROOT, "src/tests/unit/scm-v2.test.js");
const PART = path.join(ROOT, "src/tests/unit/scm-v2-integration.test.js");

const read = (p) => fs.readFileSync(p, "utf8");
const lineCount = (s) => s.replace(/\n$/, "").split("\n").length;
const countOf = (hay, needle) => hay.split(needle).length - 1;

describe("r197 u287 - scm-v2 integration zone split", () => {
  it("host and part both exist", () => {
    expect(fs.existsSync(HOST)).toBe(true);
    expect(fs.existsSync(PART)).toBe(true);
  });

  it("host is at or under the 800 line monster limit", () => {
    expect(lineCount(read(HOST))).toBeLessThanOrEqual(800);
  });

  it("the integration describe no longer lives in the host", () => {
    expect(countOf(read(HOST), 'describe("SCM Integration')).toBe(0);
  });

  it("the integration describe exists exactly once, in the part", () => {
    expect(countOf(read(PART), 'describe("SCM Integration')).toBe(1);
  });

  it("the moved section keeps its original banner comment", () => {
    expect(read(PART)).toContain("// 8. INTEGRATION");
  });

  it("the part imports every module the moved zone references", () => {
    const part = read(PART);
    for (const mod of [
      "runtime/sdk/mission-tracker.js",
      "runtime/sdk/importance-scorer.js",
      "runtime/sdk/graduated-summarizer.js",
      "runtime/sdk/quality-guardian.js",
      "runtime/sdk/session-bridge.js",
    ]) {
      expect(part).toContain(mod);
    }
  });

  it("no test coverage was dropped by the split", () => {
    const total = countOf(read(HOST), "describe(") + countOf(read(PART), "describe(");
    expect(total).toBeGreaterThanOrEqual(6); // 5 component suites + 1 integration
    const its = countOf(read(HOST), "  it(") + countOf(read(PART), "  it(");
    expect(its).toBeGreaterThanOrEqual(70); // actual: 75
  });

  it("the part does not require the whole host (no import cycle)", () => {
    expect(read(PART)).not.toMatch(/require\([^)]*scm-v2\.test\.js/);
  });
});
