import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { BetaFeedback } = require("../../account/beta-feedback.js");

/**
 * The row posted to PostgREST must match beta_reports column TYPES.
 *
 * Live bug (2026-12-23): every report_bug sync 400'd, the queue never drained
 * and no report reached HQ, because the writer posted
 *   • auto_captured       → the diagnostics OBJECT into a boolean column
 *   • steps_to_reproduce  → an ARRAY into a text column
 *   • updated_at          → a column that does not exist in the schema
 */
function rowFor(report) {
  return new BetaFeedback({})._toDbRow(report);
}

const base = {
  id: "11111111-1111-1111-1111-111111111111",
  report_type: "bug",
  status: "submitted",
  severity: "pending",
  user_id: "u-1",
  user_email: "user@example.com",
  user_display_name: "Andy",
  title: "App crashed on launch",
  description: "Crashed right after the splash screen.",
  steps_to_reproduce: ["open app", "click Send"],
  expected_behavior: "app opens",
  actual_behavior: "app quits",
  llm_summary: null,
  auto_captured: {
    os: "Darwin 24.1.0",
    os_platform: "darwin",
    app_version: "1.7.4",
    runtime: { electron: "34.4.0", node: "20.18.0" },
    locale: "en-AU",
    log_tail: "last lines",
    diag: { tools: [] },
  },
  dedup_hash: "0123456789abcdef",
  source: "chat",
  created_at: "2026-12-23T00:10:00.000Z",
  updated_at: "2026-12-23T00:10:00.000Z",
};

describe("beta_reports — the row we post is PostgREST-legal", () => {
  const row = rowFor(base);

  it("auto_captured is a boolean (column is boolean NOT NULL)", () => {
    expect(typeof row.auto_captured).toBe("boolean");
    expect(row.auto_captured).toBe(true);
  });

  it("steps_to_reproduce is one text value, not an array", () => {
    expect(Array.isArray(row.steps_to_reproduce)).toBe(false);
    expect(typeof row.steps_to_reproduce).toBe("string");
    expect(row.steps_to_reproduce).toBe("open app\nclick Send");
  });

  it("the whole captured context survives as diagnostics JSON", () => {
    expect(typeof row.diagnostics).toBe("string");
    const diag = JSON.parse(row.diagnostics);
    expect(diag.runtime.electron).toBe("34.4.0");
    expect(diag.log_tail).toBe("last lines");
    expect(diag.locale).toBe("en-AU");
  });

  it("never posts updated_at — no such column exists in the schema", () => {
    expect(Object.prototype.hasOwnProperty.call(row, "updated_at")).toBe(false);
  });

  it("promotes app_version + platform out of the diagnostics for triage", () => {
    expect(row.app_version).toBe("1.7.4");
    expect(row.platform).toBe("darwin");
  });

  it("every value in the row is a scalar (string | number | boolean | null)", () => {
    for (const [k, v] of Object.entries(row)) {
      if (v === null) continue;
      expect(["string", "number", "boolean"], `${k} must be scalar, got ${typeof v}`).toContain(typeof v);
    }
  });

  it("handles a report with no captured context at all", () => {
    const r = rowFor({ id: "x", title: "t", description: "d", steps_to_reproduce: null });
    expect(r.auto_captured).toBe(false);
    expect(r.diagnostics).toBe(null);
    expect(r.steps_to_reproduce).toBe(null);
    expect(r.app_version).toBe(null);
    expect(r.platform).toBe(null);
  });
});
