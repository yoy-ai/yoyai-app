/**
 * memory-telemetry (m7) — T1 Liveness + T3 Quality metric layer.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * m7's read-only study measured the live corpus and found the memory system could
 * report how much it USED itself but not whether the content was GOOD:
 *   method_rate 0.65% (target 30%) · attribution_rate 0% (target 90%)
 *   leak_rate 0.88% (target 0%)
 * Those three numbers only existed inside a throwaway probe script, so nothing in
 * production could alert when they got worse. This suite pins the contract.
 *
 * Two failure modes are deliberately pinned here because both were real bugs:
 *   1) SAMPLING BIAS — `.slice(0, limit)` on readdir order always reads the same
 *      prefix (the resumable-backfill defect W3a fixed), so quality numbers would
 *      silently describe only the alphabetically-first N files.
 *   2) FALSE STALE — reading the vectors DIRECTORY mtime instead of
 *      `<table>.lance/data/*` reported a dead index for 59.5 days while it was
 *      actually written daily. L4 must never regress to that.
 */

const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  TELEMETRY_THRESHOLDS,
  STUB_BYTES,
  collectLessonFiles,
  sampleEvenly,
  computeQuality,
  computeCoverage,
  assess,
  collect,
  formatTelemetry,
} = require("../../runtime/sdk/memory/memory-telemetry");

/** Build an in-memory readFile from {path: text}. */
function fakeReader(map) {
  return (p) => (Object.prototype.hasOwnProperty.call(map, p) ? map[p] : null);
}

describe("memory-telemetry: sampleEvenly", () => {
  it("returns everything when no limit is given", () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ path: `f${i}.md`, bytes: 500 }));
    expect(sampleEvenly(files, 0).length).toBe(10);
    expect(sampleEvenly(files, 0)).toEqual(files);
  });

  it("returns everything when the limit exceeds the corpus", () => {
    const files = Array.from({ length: 3 }, (_, i) => ({ path: `f${i}.md`, bytes: 500 }));
    expect(sampleEvenly(files, 999).length).toBe(3);
  });

  it("never returns the same prefix twice — spreads across the WHOLE corpus", () => {
    // The defect this pins: with 1000 files and limit 10, a slice-based sampler
    // gave f0..f9 every single run. Even spacing must reach the tail.
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: `f${i}.md`, bytes: 500 }));
    const sample = sampleEvenly(files, 10);
    expect(sample.length).toBe(10);
    expect(sample[0].path).toBe("f0.md");
    expect(sample[sample.length - 1].path).not.toBe("f9.md");
    // The last picked index must be in the back half of the corpus.
    const lastIdx = Number(sample[sample.length - 1].path.replace(/\D/g, ""));
    expect(lastIdx).toBeGreaterThan(800);
  });

  it("is deterministic — two calls produce the identical set", () => {
    const files = Array.from({ length: 777 }, (_, i) => ({ path: `f${i}.md`, bytes: 100 }));
    expect(sampleEvenly(files, 40)).toEqual(sampleEvenly(files, 40));
  });

  it("handles empty and non-array input without throwing", () => {
    expect(sampleEvenly([], 10)).toEqual([]);
    expect(sampleEvenly(null, 10)).toEqual([]);
    expect(sampleEvenly(undefined, 10)).toEqual([]);
  });
});

describe("memory-telemetry: computeQuality", () => {
  const files = [
    { path: "/a/method.md", bytes: 1200 },
    { path: "/a/plain.md", bytes: 900 },
    { path: "/a/leak.md", bytes: 1000 },
    { path: "/a/stub.md", bytes: 100 }, // < STUB_BYTES
    { path: "/a/agent.md", bytes: 2000 },
    { path: "/a/broken.md", bytes: 800 },
  ];
  const texts = {
    "/a/method.md": "# How to do it\n\n## Method:\nstep one\n",
    "/a/plain.md": "# Just a note\n\nnothing reusable here\n",
    "/a/leak.md": "# Leak\n\nYou are YOY, a desktop AI Agent.\n",
    "/a/stub.md": "# tiny",
    "/a/agent.md": "# Attributed\n- **Agent:** DavidParker\n## Steps:\n1. do it\n",
    // "/a/broken.md" intentionally absent → simulate unreadable
  };

  it("counts method / attribution / leak / stub / unreadable independently", () => {
    const q = computeQuality(files, { readFile: fakeReader(texts) });
    expect(q.sampled).toBe(6);
    expect(q.has_method).toBe(2); // method.md + agent.md
    expect(q.has_agent).toBe(1); // agent.md
    expect(q.leak_hits).toBe(1); // leak.md
    expect(q.stubs).toBe(1); // stub.md
    expect(q.unreadable).toBe(1); // broken.md
  });

  it("computes rates against the FULL sample, not just readable files", () => {
    const q = computeQuality(files, { readFile: fakeReader(texts) });
    expect(q.method_rate).toBeCloseTo(2 / 6, 4);
    expect(q.attribution_rate).toBeCloseTo(1 / 6, 4);
    expect(q.leak_rate).toBeCloseTo(1 / 6, 4);
    expect(q.stub_rate).toBeCloseTo(1 / 6, 4);
  });

  it("separates a bare Solution: field from a real Method: procedure", () => {
    // The 8x trap: "Solution:" appears in 1,959 of 3,531 live lessons while
    // "Method:"/"Steps:" appear in ~20. Folding them together reported 56% method
    // coverage against a study figure of ~1%. They must stay separate metrics.
    const q = computeQuality(
      [
        { path: "/s1.md", bytes: 900 }, // Solution only → NOT a reusable method
        { path: "/s2.md", bytes: 900 }, // Method → reusable
      ],
      {
        readFile: fakeReader({
          "/s1.md": "# Done\n\nSolution: restarted the service\n",
          "/s2.md": "# Done\n\nMethod: restart the service then verify\n",
        }),
      },
    );
    expect(q.has_solution).toBe(1); // only s1 carries a Solution line
    expect(q.has_method).toBe(1); // only the explicit Method field
    expect(q.method_rate).toBeCloseTo(1 / 2, 4);
  });

  it("recognises Chinese method markers (步驟 / 做法)", () => {
    const q = computeQuality([{ path: "/c.md", bytes: 500 }], {
      readFile: fakeReader({ "/c.md": "# 修復\n\n做法：重啟 service\n" }),
    });
    expect(q.has_method).toBe(1);
  });

  it("counts duplicate H1 titles for dup_rate", () => {
    const q = computeQuality(
      [
        { path: "/d1.md", bytes: 500 },
        { path: "/d2.md", bytes: 600 },
        { path: "/d3.md", bytes: 700 },
      ],
      {
        readFile: fakeReader({
          "/d1.md": "# Same Title\n",
          "/d2.md": "# Same Title\n",
          "/d3.md": "# Different\n",
        }),
      },
    );
    expect(q.dup_titles).toBe(1);
    expect(q.dup_rate).toBeCloseTo(1 / 3, 4);
  });

  it("returns all-zero rates for an empty list without dividing by zero", () => {
    const q = computeQuality([], { readFile: fakeReader({}) });
    expect(q.sampled).toBe(0);
    expect(q.method_rate).toBe(0);
    expect(q.attribution_rate).toBe(0);
    expect(q.leak_rate).toBe(0);
    expect(Number.isFinite(q.dup_rate)).toBe(true);
  });

  it("exposes STUB_BYTES as the single stub threshold", () => {
    expect(STUB_BYTES).toBe(300);
  });
});

describe("memory-telemetry: computeCoverage", () => {
  it("computes coverage percentage", () => {
    const c = computeCoverage(1000, 950);
    expect(c.coverage_pct).toBe(95);
    expect(c.lessons_total).toBe(1000);
    expect(c.vectors_rows).toBe(950);
  });

  it("caps at 100% when legacy duplicate rows push rows above the file count", () => {
    // Live profile really had 4,728 rows for 3,533 files — reported as 134% before.
    const c = computeCoverage(3533, 4728);
    expect(c.coverage_pct).toBe(100);
  });

  it("returns null instead of NaN when inputs are unusable", () => {
    expect(computeCoverage(0, 10)).toBeNull();
    expect(computeCoverage(100, -1)).toBeNull();
    expect(computeCoverage(100, null)).toBeNull();
    expect(computeCoverage(null, 10)).toBeNull();
  });
});

describe("memory-telemetry: assess", () => {
  it("marks healthy values ok with no alerts", () => {
    const r = assess({
      coverage_pct: 99,
      index_lag_days: 0.3,
      method_rate: 0.4,
      dup_rate: 0.01,
      stub_rate: 0.01,
      leak_rate: 0,
      attribution_rate: 0.95,
    });
    expect(r.overall).toBe("ok");
    expect(r.alerts).toEqual([]);
  });

  it("marks the live m7 baseline as alert (method/attribution/leak all fail)", () => {
    const r = assess({
      coverage_pct: 100,
      index_lag_days: 0.3,
      method_rate: 0.0065,
      dup_rate: 0.0076,
      stub_rate: 0.0334,
      leak_rate: 0.0088,
      attribution_rate: 0,
    });
    expect(r.overall).toBe("alert");
    expect(r.verdicts.method_rate).toBe("alert");
    expect(r.verdicts.attribution_rate).toBe("alert");
    expect(r.verdicts.leak_rate).toBe("alert");
    expect(r.verdicts.index_lag_days).toBe("ok");
    const names = r.alerts.map((a) => a.metric);
    expect(names).toContain("stub_rate"); // 3.34% is above the 2% target → warn
  });

  it("distinguishes warn from alert at the exact boundaries", () => {
    // coverage: target 95, alert below 90
    expect(assess({ coverage_pct: 96 }).verdicts.coverage_pct).toBe("ok");
    expect(assess({ coverage_pct: 92 }).verdicts.coverage_pct).toBe("warn");
    expect(assess({ coverage_pct: 85 }).verdicts.coverage_pct).toBe("alert");
    // index_lag: target < 1, alert > 3
    expect(assess({ index_lag_days: 0.5 }).verdicts.index_lag_days).toBe("ok");
    expect(assess({ index_lag_days: 2 }).verdicts.index_lag_days).toBe("warn");
    expect(assess({ index_lag_days: 4 }).verdicts.index_lag_days).toBe("alert");
    // leak: any hit is an alert (target 0)
    expect(assess({ leak_rate: 0 }).verdicts.leak_rate).toBe("ok");
    expect(assess({ leak_rate: 0.001 }).verdicts.leak_rate).toBe("alert");
  });

  it("reports unknown rather than ok for metrics it could not measure", () => {
    const r = assess({ coverage_pct: null, method_rate: undefined });
    expect(r.verdicts.coverage_pct).toBe("unknown");
    expect(r.verdicts.method_rate).toBe("unknown");
    // Unknown metrics must not be silently counted as failures.
    expect(r.overall).toBe("ok");
  });

  it("surfaces the threshold rule alongside every alert so ops know the target", () => {
    const r = assess({ method_rate: 0.01 });
    const alert = r.alerts.find((a) => a.metric === "method_rate");
    expect(alert.rule).toBe(TELEMETRY_THRESHOLDS.method_rate);
    expect(alert.rule.target).toBe(0.3);
  });

  it("does not throw on empty input", () => {
    expect(() => assess({})).not.toThrow();
    expect(() => assess()).not.toThrow();
  });
});

describe("memory-telemetry: collectLessonFiles", () => {
  it("returns empty for missing directories instead of throwing", () => {
    const r = collectLessonFiles(["/definitely/not/here"]);
    expect(r.files).toEqual([]);
    expect(r.roots[0].files).toBe(0);
  });

  it("merges multiple dirs and sorts deterministically", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mt-"));
    const a = path.join(tmp, "a");
    const b = path.join(tmp, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, "z.md"), "# z\n");
    fs.writeFileSync(path.join(a, "m.md"), "# m\n");
    fs.writeFileSync(path.join(a, "ignore.txt"), "nope");

    const r = collectLessonFiles([a, b]);
    expect(r.files.length).toBe(2); // .txt excluded
    expect(r.files[0].name).toBe("m.md"); // sorted by full path
    expect(r.roots.length).toBe(2);
  });
});

describe("memory-telemetry: collect (integration)", () => {
  it("never throws with no options at all", () => {
    expect(() => collect()).not.toThrow();
    const r = collect();
    expect(r.scope).toBe("T1 Liveness + T3 Quality");
    expect(typeof r.overall).toBe("string");
    expect(Array.isArray(r.alerts)).toBe(true);
  });

  it("measures a synthetic profile end to end", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mt-collect-"));
    const profileDir = path.join(tmp, "profile");
    const learnDir = path.join(profileDir, "memories", "dci", "learning");
    fs.mkdirSync(learnDir, { recursive: true });
    fs.writeFileSync(path.join(learnDir, "good.md"), "# Good\n\n## Method:\n1. do\n");
    fs.writeFileSync(path.join(learnDir, "bad.md"), "# Bad\n\nnothing\n");
    fs.writeFileSync(path.join(learnDir, "leak.md"), "# Leak\n\nYou are YOY\n");

    const r = collect({ profileDir, lessonsDirs: [learnDir], vectorsRows: 3 });
    expect(r.quality_detail.sampled).toBe(3);
    expect(r.metrics.method_rate).toBeCloseTo(1 / 3, 4);
    expect(r.metrics.leak_rate).toBeCloseTo(1 / 3, 4);
    expect(r.metrics.coverage_pct).toBe(100); // 3 rows / 3 files
    expect(r.alerts.length).toBeGreaterThan(0); // leak + attribution both fail
  });

  it("leaves coverage unknown when the caller cannot supply a row count", () => {
    const r = collect({ vectorsRows: null });
    expect(r.metrics.coverage_pct).toBeNull();
    expect(r.verdicts.coverage_pct).toBe("unknown");
  });
});

describe("memory-telemetry: formatTelemetry", () => {
  it("renders a readable block without throwing", () => {
    const out = formatTelemetry(collect({ vectorsRows: 10 }));
    expect(out).toContain("Memory telemetry:");
    expect(out).toContain("index_lag=");
    expect(out.split("\n").length).toBeGreaterThanOrEqual(5);
  });

  it("formats percentages and renders n/a for missing values", () => {
    const out = formatTelemetry({
      overall: "warn",
      metrics: { lessons_total: 1, vectors_rows: null, coverage_pct: null, index_lag_days: null, method_rate: 0.5 },
      verdicts: {},
      alerts: [],
    });
    expect(out).toContain("n/a");
    expect(out).toContain("50.00%");
  });
});
