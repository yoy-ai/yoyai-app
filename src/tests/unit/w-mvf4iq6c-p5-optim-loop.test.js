/**
 * m-mvf4iq6c P5 — unit tests for scripts/email-optim-loop.js internals.
 * Pure-function coverage: scoring, metrics aggregation, accept/reject
 * decision (rollback semantics), env mapping, candidate grid, plus a
 * hermetic resetConfig() FS test (HOME overridden ONLY around the module
 * require so CONFIG_OUT lands in a temp dir; restored on the next line).
 */
import { describe, it, expect, afterAll } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const REAL_HOME = process.env.HOME;
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "p5-optim-"));
process.env.HOME = TMP_HOME; // CONFIG_OUT/WS_DIR are computed from HOME at load
const loop = require("../../../scripts/email-optim-loop.js");
process.env.HOME = REAL_HOME; // restore immediately — microsecond window

afterAll(() => {
  fs.rmSync(TMP_HOME, { recursive: true, force: true });
});

const {
  CONCEPTS,
  LANGS,
  candidateGrid,
  DEFAULT_CFG,
  composite,
  metricsFromRows,
  decide,
  cfgToEnv,
  resetConfig,
  EPS,
  P50_TOLERANCE,
} = loop._internals;

describe("P5 optim-loop — ground truth table", () => {
  it("has 20 concepts × 5 languages (en/zh/ja/ko/es), all non-empty", () => {
    expect(CONCEPTS.length).toBe(20);
    for (const c of CONCEPTS) {
      for (const l of LANGS) expect(String(c[l]).length).toBeGreaterThan(0);
    }
  });

  it("stays in sync with the frozen table in scripts/email-hybrid-bench.js", () => {
    // Repo-relative (was REAL_HOME + "YOY/source/..." → ENOENT on CI).
    const benchSrc = fs.readFileSync(path.join(__dirname, "../../../scripts/email-hybrid-bench.js"), "utf8");
    // spot-check first / middle / last rows are textually present in the bench
    for (const c of [CONCEPTS[0], CONCEPTS[10], CONCEPTS[19]]) {
      expect(benchSrc).toContain(`"${c.en}"`);
      expect(benchSrc).toContain(`"${c.zh}"`);
      expect(benchSrc).toContain(`"${c.ja}"`);
    }
  });
});

describe("P5 optim-loop — scoring + metrics", () => {
  it("composite = 0.5*mrr + 0.25*minLangMrr + 0.25*p3", () => {
    const m = { mrr: 0.8, minLangMrr: 0.6, p3: 0.9 };
    expect(composite(m)).toBeCloseTo(0.5 * 0.8 + 0.25 * 0.6 + 0.25 * 0.9, 4);
  });

  it("metricsFromRows aggregates MRR / P@3 / per-lang / worst language; skips empty-relevance rows", () => {
    const rows = [
      { lang: "en", rel: new Set(["a"]), rr: 1, p3: 1, top1: true },
      { lang: "en", rel: new Set(["b"]), rr: 0.5, p3: 0, top1: false },
      { lang: "zh", rel: new Set(["c"]), rr: 0.25, p3: 0, top1: false },
      { lang: "ja", rel: new Set(), rr: 1, p3: 1, top1: true }, // no relevant mail → excluded
    ];
    const m = metricsFromRows(rows);
    expect(m.n).toBe(3);
    expect(m.mrr).toBeCloseTo((1 + 0.5 + 0.25) / 3, 4);
    expect(m.p3).toBeCloseTo(1 / 3, 4);
    expect(m.top1Rate).toBeCloseTo(33.3, 1);
    expect(m.byLangMrr.en).toBeCloseTo(0.75, 4);
    expect(m.byLangMrr.zh).toBeCloseTo(0.25, 4);
    expect(m.worstLang).toBe("zh");
    expect(m.minLangMrr).toBeCloseTo(0.25, 4);
  });

  it("returns zeroed metrics when nothing is scorable", () => {
    const m = metricsFromRows([{ lang: "en", rel: new Set(), rr: 0, p3: 0, top1: false }]);
    expect(m.n).toBe(0);
    expect(m.mrr).toBe(0);
    expect(m.minLangMrr).toBe(0);
  });
});

describe("P5 optim-loop — accept/reject decision (分數不升即回滾)", () => {
  const base = { mrr: 0.9, minLangMrr: 0.8, p3: 0.92, p50ms: 100 };

  it("accepts a candidate with composite gain ≥ EPS, sane latency, no MRR regression", () => {
    const cand = { mrr: 0.91, minLangMrr: 0.9, p3: 0.94, p50ms: 140 }; // latency 1.4x < 1.5x
    const d = decide(base, cand);
    expect(d.gain).toBeGreaterThanOrEqual(EPS);
    expect(d.latencyOk).toBe(true);
    expect(d.improved).toBe(true);
  });

  it("rejects below-EPS gains → NO_IMPROVEMENT rollback path", () => {
    const cand = { mrr: 0.9005, minLangMrr: 0.8005, p3: 0.9205, p50ms: 100 };
    expect(decide(base, cand).improved).toBe(false);
  });

  it("rejects latency blowups even with a big score gain (p50 > 1.5x baseline)", () => {
    const cand = { mrr: 0.99, minLangMrr: 0.95, p3: 0.99, p50ms: Math.ceil(100 * P50_TOLERANCE) + 1 };
    const d = decide(base, cand);
    expect(d.gain).toBeGreaterThanOrEqual(EPS);
    expect(d.latencyOk).toBe(false);
    expect(d.improved).toBe(false);
  });

  it("never trades away global MRR", () => {
    const cand = { mrr: 0.7, minLangMrr: 1.0, p3: 1.0, p50ms: 100 }; // minLang/p3 huge, MRR tanks
    expect(decide(base, cand).improved).toBe(false);
  });

  it("accepts a candidate exactly at the 1.5x latency boundary", () => {
    const cand = { mrr: 0.93, minLangMrr: 0.9, p3: 0.95, p50ms: 150 }; // exactly 1.5x → ok
    expect(decide(base, cand).latencyOk).toBe(true);
    expect(decide(base, cand).improved).toBe(true);
  });
});

describe("P5 optim-loop — candidate grid + env mapping", () => {
  it("grid yields unique configs, every one keeps all 5 weights + rrfK", () => {
    const cands = candidateGrid(DEFAULT_CFG);
    expect(cands.length).toBeGreaterThan(15);
    const seen = new Set();
    for (const c of cands) {
      expect(c.rrfK).toBeGreaterThan(0);
      for (const k of ["bm25", "semantic", "literal", "expanded", "bridge"]) {
        expect(c.weights[k]).toBeGreaterThan(0);
      }
      const key = JSON.stringify([c.rrfK, c.weights]);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("DEFAULT_CFG matches email-semantic.js shipped defaults", () => {
    // mirrors src/email/email-semantic.js:326-342 (env fallbacks)
    // bridge pinned to 1.3 = the 2026-10-24 P5 live sweep winner
    expect(DEFAULT_CFG.rrfK).toBe(60);
    expect(DEFAULT_CFG.weights).toEqual({ bm25: 1.3, semantic: 1.0, literal: 0.5, expanded: 0.35, bridge: 1.3 });
  });

  it("cfgToEnv maps a config to the 6 YOY_EMAIL_* env vars as strings", () => {
    const env = cfgToEnv({
      rrfK: 80,
      weights: { bm25: 1.45, semantic: 1.1, literal: 0.4, expanded: 0.5, bridge: 0.85 },
    });
    expect(Object.keys(env).sort()).toEqual([
      "YOY_EMAIL_RRF_K",
      "YOY_EMAIL_W_BM25",
      "YOY_EMAIL_W_BRIDGE",
      "YOY_EMAIL_W_EXPANDED",
      "YOY_EMAIL_W_LITERAL",
      "YOY_EMAIL_W_SEM",
    ]);
    for (const v of Object.values(env)) expect(typeof v).toBe("string");
    expect(env.YOY_EMAIL_RRF_K).toBe("80");
    expect(env.YOY_EMAIL_W_BRIDGE).toBe("0.85");
  });
});

describe("P5 optim-loop — resetConfig (hermetic: CONFIG_OUT captured under temp HOME)", () => {
  it("deletes a persisted config when present, reports false when absent", () => {
    // CONFIG_OUT was computed while HOME=TMP_HOME during require → temp path.
    const cfgOut = path.join(TMP_HOME, "YOY/Brian/workspace/projects/scripts/email-optim-config.json");
    fs.mkdirSync(path.dirname(cfgOut), { recursive: true });
    fs.writeFileSync(cfgOut, "{}");
    expect(fs.existsSync(cfgOut)).toBe(true);
    expect(resetConfig()).toBe(true);
    expect(fs.existsSync(cfgOut)).toBe(false);
    expect(resetConfig()).toBe(false); // already gone → false, no throw
  });
});

describe("P5 optim-loop — archive-scale guard (restrictGtToPool)", () => {
  const { restrictGtToPool } = loop._internals;

  it("keeps only ground-truth ids present in the indexed pool (array pool)", () => {
    const gt = [
      { concept: { en: "invoice" }, ids: new Set(["a@x", "b@x"]) },
      { concept: { en: "receipt" }, ids: new Set(["zz@x"]) },
    ];
    const r = restrictGtToPool(gt, ["a@x"]);
    expect(r.gt[0].ids.has("a@x")).toBe(true);
    expect(r.gt[0].ids.has("b@x")).toBe(false);
    expect(r.gt[1].ids.size).toBe(0);
    expect(r.keptConcepts).toBe(1);
  });

  it("accepts a Set pool (sem._meta.keys() iterator materialized)", () => {
    const gt = [{ concept: { en: "invoice" }, ids: new Set(["a@x", "b@x"]) }];
    const r = restrictGtToPool(gt, new Set(["b@x"]));
    expect(r.gt[0].ids.size).toBe(1);
    expect(r.gt[0].ids.has("b@x")).toBe(true);
  });

  it("is pure — input gt objects are not mutated", () => {
    const gt = [{ concept: { en: "invoice" }, ids: new Set(["a@x"]) }];
    restrictGtToPool(gt, []);
    expect(gt[0].ids.size).toBe(1);
  });

  it("empty pool → zero keptConcepts, all concepts empty (loop must bail, not score zeros)", () => {
    const gt = [
      { concept: { en: "invoice" }, ids: new Set(["a@x"]) },
      { concept: { en: "receipt" }, ids: new Set(["b@x"]) },
    ];
    const r = restrictGtToPool(gt, new Set());
    expect(r.keptConcepts).toBe(0);
    expect(r.gt.every((g) => g.ids.size === 0)).toBe(true);
  });

  it("disjoint-pool regression: index-pool ids never overlap archive ids → all metrics zero pre-fix; guard now drops unreachable ids", () => {
    // mirrors the live 2026-10-24 failure: 96k-file archive, index pool
    // (oldest-mtime) and ground truth (newest-date) were disjoint sets.
    const indexPool = new Set(Array.from({ length: 100 }, (_, i) => "old-" + i + "@acct"));
    const gt = [
      {
        concept: { en: "invoice" },
        ids: new Set(Array.from({ length: 100 }, (_, i) => "new-" + i + "@acct")),
      },
    ];
    const r = restrictGtToPool(gt, indexPool);
    expect(r.gt[0].ids.size).toBe(0);
    expect(r.keptConcepts).toBe(0);
    // metricsFromRows must then report n=0 (loop reports, never fake-scores)
    const m = metricsFromRows([{ lang: "en", rel: r.gt[0].ids, rr: 0, p3: 0, top1: false }]);
    expect(m.n).toBe(0);
  });
});
