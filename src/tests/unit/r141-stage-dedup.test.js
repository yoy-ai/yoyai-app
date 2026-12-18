/**
 * r141-stage-dedup.test.js — [AME C141] guards.
 * G1 lib exposes the four shared reporter helpers (additive property exports;
 * r139 G1 main exports line stays verbatim); G2 reporter requires lib, zero
 * local helper bodies; G3 pctNearestRank nearest-rank semantics verbatim;
 * G4 segSpan null-on-missing; G5 fmtMs verbatim; G6 stageStatFiles shape;
 * G7 golden CLI line on a deterministic fixture (end-to-end through lib).
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const SRC = path.join(__dirname, "..", "..", "..");
const libSrc = fs.readFileSync(path.join(SRC, "src/ai/stage-stats-lib.js"), "utf8");
const repSrc = fs.readFileSync(path.join(SRC, "scripts/stage-stats.cjs"), "utf8");
const lib = require(path.join(SRC, "src/ai/stage-stats-lib.js"));

describe("r141 stage-stats dedup [AME C141]", () => {
  it("G1: lib exposes shared reporter helpers; r139 G1 exports line verbatim", () => {
    expect(typeof lib.pctNearestRank).toBe("function");
    expect(typeof lib.segSpan).toBe("function");
    expect(typeof lib.fmtMs).toBe("function");
    expect(typeof lib.stageStatFiles).toBe("function");
    expect(libSrc).toContain("module.exports = { STAGE_SPANS, computeStageStats, loadStageEntries, stageStatsLine };");
    expect(libSrc).toContain("module.exports.pctNearestRank = pctNearestRank;");
  });

  it("G2: CLI reporter requires the lib — zero local helper copies", () => {
    expect(repSrc).toContain('require("../src/ai/stage-stats-lib.js")');
    expect(repSrc).not.toContain("const pct = (arr, p) =>");
    expect(repSrc).not.toContain("const seg = (r, a, b) =>");
    expect(repSrc).not.toContain("const fmt = (v) =>");
    expect(repSrc).not.toContain("Array.from({ length: daysBack }"); // enumeration also deduped
  });

  it("G3: pctNearestRank — verbatim C69 nearest-rank (no garbage filter, null on empty)", () => {
    expect(lib.pctNearestRank([], 50)).toBeNull();
    expect(lib.pctNearestRank([30, 10, 20], 50)).toBe(20);  // ceil(1.5)-1 = 1
    expect(lib.pctNearestRank([30, 10, 20], 90)).toBe(30);  // ceil(2.7)-1 = 2
    expect(lib.pctNearestRank([5], 99)).toBe(5);            // clamp
    expect(lib.pctNearestRank([-100, 9e6], 50)).toBe(-100); // reporter semantics: NO filter (a filter would drop -100 and return 9e6)
  });

  it("G4: segSpan — numeric diff or null on missing field", () => {
    expect(lib.segSpan({ stages: { a: 100, b: 250 } }, "a", "b")).toBe(150);
    expect(lib.segSpan({ stages: { a: 100 } }, "a", "b")).toBeNull();
    expect(lib.segSpan({ stages: {} }, "a", "b")).toBeNull();
  });

  it("G5: fmtMs — em-dash null, ms under 1s, one-decimal s above", () => {
    expect(lib.fmtMs(null)).toBe("—");
    expect(lib.fmtMs(999)).toBe("999ms");
    expect(lib.fmtMs(1000)).toBe("1.0s");
    expect(lib.fmtMs(1234)).toBe("1.2s");
  });

  it("G6: stageStatFiles — every returned path exists and is a dated .jsonl", () => {
    const files = lib.stageStatFiles(3);
    expect(Array.isArray(files)).toBe(true);
    for (const f of files) {
      expect(f.endsWith(".jsonl")).toBe(true);
      expect(fs.existsSync(f)).toBe(true);
      expect(path.basename(f)).toMatch(/^\d{4}-\d{2}-\d{2}\.jsonl$/);
    }
  });

  it("G7: golden CLI run on deterministic fixture flows through the shared lib", () => {
    const fx = path.join(require("os").tmpdir(), "r141-fixture.jsonl");
    const row = { stages: { agentStart: 0, preLLM: 1500, recallStart: 0, recallDone: 1000, llmCall: 1600, llmFirstToken: 2600, memDone: 800, lessDone: 700 } };
    fs.writeFileSync(fx, JSON.stringify(row) + "\nnot-json-partial");
    const out = execSync("node scripts/stage-stats.cjs --file " + JSON.stringify(fx), { cwd: SRC, encoding: "utf8" });
    expect(out).toContain("rows=1 withStages=1");
    expect(out).toContain("preLLM window (agentStart→preLLM) p50=1.5s p90=1.5s n=1");
    expect(out).toContain("TTFT (llmCall→llmFirstToken) p50=1.0s p90=1.0s n=1");
    expect(out).toContain("saved n=1 p50=500ms");
    expect(out).toContain("post-recall (recallDone→preLLM) p50=500ms n=1");
  });
});
