/**
 * [BITEMPORAL 2026-11-08] Holdout tests — Zep-style query-time validity.
 *
 * Targets the measured Cat2 temporal failure class: a fact TRUE TODAY answers
 * a question about the PAST. The demote-only contract mirrors
 * _applySupersession: order change, never deletion; queries with no time
 * reference are returned untouched; kill switch DCI_BITEMPORAL gates all.
 */
"use strict";

const { filterByQueryTime, extractQueryTime, _isValidAt } = require("../../memory-dci-pure/temporal-validity.js");

const ENV_KEY = "DCI_BITEMPORAL";

afterEach(() => {
  delete process.env[ENV_KEY];
});

describe("extractQueryTime — query as-of detection", () => {
  test("ISO full date", () => {
    expect(extractQueryTime("Where did the user live on 2026-03-15?")).toBe(Date.UTC(2026, 2, 15));
  });
  test("ISO year-month", () => {
    expect(extractQueryTime("what was the status in 2026-03?")).toBe(Date.UTC(2026, 2, 1));
  });
  test("month name + year (case-insensitive)", () => {
    expect(extractQueryTime("In March 2026 where was I working?")).toBe(Date.UTC(2026, 2, 1));
  });
  test("month name only → current year", () => {
    const t = extractQueryTime("back in march, what happened?");
    expect(t).toBe(Date.UTC(new Date().getUTCFullYear(), 2, 1));
  });
  test("bare year after preposition", () => {
    expect(extractQueryTime("during 2024 what projects ran?")).toBe(Date.UTC(2024, 0, 1));
  });
  test("no time reference → null", () => {
    expect(extractQueryTime("What is the user's favourite restaurant?")).toBeNull();
    expect(extractQueryTime(null)).toBeNull();
    expect(extractQueryTime("")).toBeNull();
  });
});

describe("_isValidAt — window semantics", () => {
  const MAR1 = Date.UTC(2026, 2, 1);
  test("valid_at before as-of → valid", () => {
    expect(_isValidAt({ valid_at: "2025-06-01" }, MAR1)).toBe(true);
  });
  test("valid_at after as-of → invalid (fact not yet true)", () => {
    expect(_isValidAt({ valid_at: "2026-09-01" }, MAR1)).toBe(false);
  });
  test("invalid_at before as-of → invalid (fact ended)", () => {
    expect(_isValidAt({ valid_at: "2024-01-01", invalid_at: "2026-01-15" }, MAR1)).toBe(false);
  });
  test("invalid_at after as-of → valid (still in window)", () => {
    expect(_isValidAt({ valid_at: "2025-01-01", invalid_at: "2026-12-01" }, MAR1)).toBe(true);
  });
  test("date fallback used when no valid_at", () => {
    expect(_isValidAt({ date: "2025-03-10" }, MAR1)).toBe(true);
  });
  test("no temporal data → always valid (fail-open)", () => {
    expect(_isValidAt({}, MAR1)).toBe(true);
  });
});

describe("filterByQueryTime — demote-only contract (kill switch ON)", () => {
  beforeEach(() => {
    process.env[ENV_KEY] = "1";
  });

  const F_NEW = { subject: "Boss", predicate: "lives in", object: "Sydney", date: "2026-06-01" };
  const F_OLD = {
    subject: "Boss",
    predicate: "lives in",
    object: "Melbourne",
    valid_at: "2024-01-01",
    invalid_at: "2026-03-01",
  };

  test("Cat2 case: past-time query demotes current-state fact that cannot answer it", () => {
    // Query as-of March 2026: F_OLD's window [2024-01, 2026-03-01] covers it
    // (end-inclusive); F_NEW only became true in June — must rank below.
    const out = filterByQueryTime([F_NEW, F_OLD], "Where did the user live in March 2026?");
    expect(out[0]).toBe(F_OLD);
    expect(out[1]).toBe(F_NEW);
  });
  test("invalid_at boundary is inclusive (month-end queries hit)", () => {
    const out = filterByQueryTime([F_NEW, F_OLD], "status on 2026-03-01");
    expect(out[0]).toBe(F_OLD);
  });
  test("no time in query → array untouched (same reference, zero churn)", () => {
    const facts = [F_NEW, F_OLD];
    expect(filterByQueryTime(facts, "favourite restaurant")).toBe(facts);
  });
  test("no out-of-window facts → original array untouched", () => {
    // F_OLD's window [2024-01, 2026-03-01] covers March 2026 → nothing demoted
    const facts = [F_OLD];
    expect(filterByQueryTime(facts, "in March 2026")).toBe(facts);
  });
  test("empty input → untouched", () => {
    expect(filterByQueryTime([], "in 2024")).toEqual([]);
  });
  test("never mutates the input array", () => {
    const facts = [F_NEW, F_OLD];
    const snapshot = [...facts];
    filterByQueryTime(facts, "in March 2026");
    expect(facts).toEqual(snapshot);
  });
  test("facts without temporal data keep their rank (no false demotion)", () => {
    const F_NONE = { subject: "Boss", predicate: "likes", object: "Nobu" };
    const out = filterByQueryTime([F_NONE, F_NEW], "Where did the user live in March 2026?");
    // F_NONE has no validity data → stays in place; F_NEW is out-of-window → tail
    expect(out[0]).toBe(F_NONE);
    expect(out[1]).toBe(F_NEW);
  });
});

describe("kill switch — default OFF", () => {
  test("filter is a strict no-op when DCI_BITEMPORAL unset", () => {
    delete process.env[ENV_KEY];
    const F_NEW = { subject: "Boss", predicate: "lives in", object: "Sydney", date: "2026-06-01" };
    const F_OLD = {
      subject: "Boss",
      predicate: "lives in",
      object: "Melbourne",
      valid_at: "2024-01-01",
      invalid_at: "2026-03-01",
    };
    const facts = [F_NEW, F_OLD];
    expect(filterByQueryTime(facts, "Where did the user live in March 2026?")).toBe(facts);
  });
  test("extractQueryTime still works when switch off (detection is free)", () => {
    delete process.env[ENV_KEY];
    expect(extractQueryTime("in March 2026")).toBe(Date.UTC(2026, 2, 1));
  });
});
