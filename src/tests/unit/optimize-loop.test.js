/**
 * optimize-loop.test.js — W6 acceptance test.
 *
 * Proves:
 *   - the loop completes >=3 iterations
 *   - metrics.jsonl gains >=3 records
 *   - a simulated UNRECOVERABLE failure emits an actionable next step
 *     instead of halting (no silent stop)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { runOptimizeLoop } from "../../tools/optimize-loop.js";

describe("optimize-loop — 3 iterations + metrics ledger", () => {
  it("runs 3 iterations and appends >=3 records to metrics.jsonl", async () => {
    const metricsPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "yoy-metrics-")), "metrics.jsonl");

    const res = await runOptimizeLoop({
      iterations: 3,
      metricsPath,
      step: async (i) => ({ ok: true, metric: 100 - i, note: `iter ${i}` }),
    });

    expect(res.converged).toBe(true);
    expect(res.halts).toBe(false);
    expect(res.iterations).toBe(3);
    expect(res.records.length).toBe(3);

    const lines = fs.readFileSync(metricsPath, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const first = JSON.parse(lines[0]);
    expect(first.iteration).toBe(1);
    expect(first.ok).toBe(true);
  });
});

describe("optimize-loop — no silent stop on unrecoverable failure", () => {
  it("emits an actionable next step instead of halting", async () => {
    const res = await runOptimizeLoop({
      iterations: 5,
      step: async (i) => {
        if (i === 2) {
          const e = new Error("browser binary vanished");
          e.unrecoverable = true;
          throw e;
        }
        return { ok: true, metric: i };
      },
    });

    expect(res.halts).toBe(false); // did NOT halt silently
    expect(res.converged).toBe(false);
    expect(res.iterations).toBe(2);
    expect(res.nextStep).toBeTruthy();
    expect(res.nextStep.code).toBe("OPERATOR_ACTION_REQUIRED");
    expect(res.nextStep.error).toContain("browser binary vanished");
    // the failing iteration is still recorded
    expect(res.records.length).toBe(2);
    expect(res.records[1].ok).toBe(false);
  });

  it("uses a custom onUnrecoverable mapper when provided", async () => {
    const res = await runOptimizeLoop({
      iterations: 3,
      step: async () => {
        const e = new Error("boom");
        e.unrecoverable = true;
        throw e;
      },
      onUnrecoverable: (f) => ({ code: "RETRY_AFTER_FIX", detail: f.error }),
    });
    expect(res.nextStep.code).toBe("RETRY_AFTER_FIX");
    expect(res.nextStep.detail).toBe("boom");
  });
});
