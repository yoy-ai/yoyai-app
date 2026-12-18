/**
 * m-mvf4iq6c P5 — unit tests for the auto-optimization loop's pure core.
 * The sweep itself needs the live archive + embedder (covered by --dry-run
 * and the live loop); these tests pin the decision logic that decides
 * keep-vs-rollback, so the "分數不升即回滾" contract cannot silently drift.
 */
"use strict";

const path = require("path");

const loopPath = path.resolve(__dirname, "../../../scripts/email-optim-loop.js");
const { _internals } = require(loopPath);
const {
  CONCEPTS,
  LANGS,
  candidateGrid,
  DEFAULT_CFG,
  composite,
  metricsFromRows,
  decide,
  cfgToEnv,
  EPS,
  P50_TOLERANCE,
} = _internals;

function mkMetrics(o) {
  return Object.assign(
    { n: 100, mrr: 0.8, p3: 0.85, top1Rate: 60, minLangMrr: 0.6, worstLang: "zh", byLangMrr: {}, p50ms: 40 },
    o,
  );
}

describe("P5 optim loop — ground truth table", () => {
  test("exposes 20 concepts x 5 languages (frozen 2026-10-19 parity)", () => {
    expect(CONCEPTS.length).toBe(20);
    for (const c of CONCEPTS) for (const l of LANGS) expect(typeof c[l]).toBe("string");
  });
});

describe("P5 optim loop — candidateGrid", () => {
  test("produces a deduped sweep grid anchored on the baseline", () => {
    const grid = candidateGrid(DEFAULT_CFG);
    expect(grid.length).toBeGreaterThan(10);
    const keys = new Set(grid.map((c) => JSON.stringify([c.rrfK, c.weights])));
    expect(keys.size).toBe(grid.length); // no dupes
    expect(keys.has(JSON.stringify([DEFAULT_CFG.rrfK, DEFAULT_CFG.weights]))).toBe(true); // baseline anchor present
  });

  test("mutates knobs without cross-contaminating other weights", () => {
    const grid = candidateGrid(DEFAULT_CFG);
    for (const c of grid) {
      expect(Object.keys(c.weights).sort()).toEqual(["bm25", "bridge", "expanded", "literal", "semantic"]);
      expect(c.rrfK).toBeGreaterThan(0);
    }
  });
});

describe("P5 optim loop — composite + metricsFromRows", () => {
  test("composite weights 0.5 MRR / 0.25 minLang / 0.25 P@3", () => {
    const m = mkMetrics({ mrr: 0.8, minLangMrr: 0.6, p3: 0.4 });
    expect(composite(m)).toBeCloseTo(0.5 * 0.8 + 0.25 * 0.6 + 0.25 * 0.4, 4);
  });

  test("computes MRR / P@3 / per-lang MRR from rows and skips empty-relevance rows", () => {
    const rows = [
      { lang: "en", rel: new Set(["a"]), rr: 1, p3: 1 / 3, top1: true },
      { lang: "en", rel: new Set(["b"]), rr: 0.5, p3: 0, top1: false },
      { lang: "zh", rel: new Set(["c"]), rr: 0.25, p3: 0, top1: false },
      { lang: "ko", rel: new Set(), rr: 1, p3: 1 / 3, top1: true }, // no relevant mail → excluded
    ];
    const m = metricsFromRows(rows);
    expect(m.n).toBe(3);
    expect(m.mrr).toBeCloseTo((1 + 0.5 + 0.25) / 3, 4);
    expect(m.p3).toBeCloseTo(1 / 3 / 3, 4);
    expect(m.byLangMrr.en).toBeCloseTo(0.75, 4);
    expect(m.byLangMrr.zh).toBe(0.25);
    expect(m.worstLang).toBe("zh");
    expect(m.minLangMrr).toBe(0.25);
  });

  test("returns zeroed metrics when nothing is scorable", () => {
    const m = metricsFromRows([{ lang: "en", rel: new Set(), rr: 0, p3: 0, top1: false }]);
    expect(m.n).toBe(0);
    expect(m.mrr).toBe(0);
    expect(m.byLangMrr).toEqual({});
  });
});

describe("P5 optim loop — decide (keep vs rollback contract)", () => {
  const base = mkMetrics({ mrr: 0.8, minLangMrr: 0.6, p3: 0.85, p50ms: 40 });

  test("accepts a candidate that clears EPS, latency and global-MRR guards", () => {
    const cand = mkMetrics({ mrr: 0.82, minLangMrr: 0.7, p3: 0.88, p50ms: 50 });
    const d = decide(base, cand);
    expect(d.improved).toBe(true);
    expect(d.gain).toBeGreaterThanOrEqual(EPS);
  });

  test("rejects a candidate whose gain is below EPS (ties roll back)", () => {
    const cand = mkMetrics({ mrr: 0.8005, minLangMrr: 0.6005, p3: 0.8505, p50ms: 40 });
    expect(decide(base, cand).improved).toBe(false);
  });

  test("rejects a candidate that wins composite by trading away global MRR", () => {
    const cand = mkMetrics({ mrr: 0.75, minLangMrr: 0.95, p3: 0.95, p50ms: 40 });
    const d = decide(base, cand);
    expect(d.gain).toBeGreaterThanOrEqual(EPS); // composite would rise…
    expect(d.improved).toBe(false); // …but global MRR guard vetoes
  });

  test("rejects a candidate exceeding the 1.5x p50 latency tolerance", () => {
    const cand = mkMetrics({ mrr: 0.9, minLangMrr: 0.8, p3: 0.9, p50ms: 40 * P50_TOLERANCE + 1 });
    expect(decide(base, cand).latencyOk).toBe(false);
    expect(decide(base, cand).improved).toBe(false);
  });
});

describe("P5 optim loop — cfgToEnv", () => {
  test("maps the winner config onto the YOY_EMAIL_* env contract", () => {
    const env = cfgToEnv(DEFAULT_CFG);
    expect(env).toEqual({
      YOY_EMAIL_RRF_K: "60",
      YOY_EMAIL_W_BM25: "1.3",
      YOY_EMAIL_W_SEM: "1",
      YOY_EMAIL_W_LITERAL: "0.5",
      YOY_EMAIL_W_EXPANDED: "0.35",
      YOY_EMAIL_W_BRIDGE: "1.3",
    });
    for (const v of Object.values(env)) expect(typeof v).toBe("string");
  });
});
