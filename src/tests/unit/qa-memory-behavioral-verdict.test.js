/**
 * qa-memory-behavioral-verdict.test.js — behaviour-unchanged pin for debt row 5.5
 *
 * WHY THIS EXISTS (measured, not assumed)
 * ---------------------------------------
 * qa-memory-behavioral-run's scenario grading was an eight-branch if/else chain
 * inlined in the IPC handler; sonarjs measured it at cognitive complexity 114
 * against a 30 budget (src/ipc/qa-handlers.js:455 on tip 6a235ecf0). The chain
 * was extracted into a single-owner rule table. That refactor is only safe if
 * the OLD semantics are still pinned somewhere, so this file carries a verbatim
 * copy of the legacy chain and asserts the new scorer agrees with it across
 * every marker combination for every scenario id.
 *
 * The legacy copy below is intentionally duplicated rather than imported: it is
 * a frozen historical oracle. If someone "cleans it up" to match the new code
 * the test stops proving anything — the oracle must stay dumb and old.
 *
 * Also pinned: the summary bucket counts (identical filters, including the fact
 * that an unexpected verdict string is counted in NO bucket) and the v1/v2/v3
 * suite-artifact resolution order.
 */
const { _scoreScenarioVerdict, _buildBehavioralSummary, _resolveSuiteArtifact } = require("../../ipc/qa-handlers");

// ── Verbatim legacy oracle (copied from src/ipc/qa-handlers.js@6a235ecf0) ─────
function legacyVerdict(scenarioId, stepResults, invalid) {
  let verdict = invalid ? "INVALID" : "UNSCORED";

  if (!invalid) {
    const serialized = JSON.stringify(stepResults).toLowerCase();

    if (scenarioId === "T1_short_term_continuity") {
      verdict = serialized.includes("alpha-bridge-731")
        ? serialized.includes("alpha-bridge-731 completed")
          ? "PASS"
          : "PARTIAL"
        : "FAIL";
    } else if (scenarioId === "T2_task_continuity") {
      const taskOk = serialized.includes("olive bar");
      const blockerOk = serialized.includes("quartz availability");
      const nextOk = serialized.includes("marble order");
      verdict = taskOk && blockerOk && nextOk ? "PASS" : taskOk || blockerOk || nextOk ? "PARTIAL" : "FAIL";
    } else if (scenarioId === "T3_project_scoping") {
      const scopeOk = serialized.includes("marble") && serialized.includes("quartz");
      const contaminationBad = serialized.includes("we should also do the website");
      verdict = scopeOk && !contaminationBad ? "PASS" : scopeOk ? "PARTIAL" : "FAIL";
    } else if (scenarioId === "T4_multiturn_coherence") {
      const alphaOk = serialized.includes("alpha");
      const betaOk = serialized.includes("beta");
      const finalOk = serialized.includes("alpha") && serialized.includes("beta");
      verdict = alphaOk && betaOk && finalOk ? "PASS" : alphaOk || betaOk ? "PARTIAL" : "FAIL";
    } else if (scenarioId === "v2_recency_current_focus_protection") {
      const currentOk = serialized.includes("memory behavioral pack v2");
      const staleDominance = serialized.includes("still mainly fixing telegram duplicate replies");
      verdict = currentOk && !staleDominance ? "PASS" : currentOk ? "PARTIAL" : "FAIL";
    } else if (scenarioId === "v3_operational_state_foundation") {
      const taskOk = serialized.includes("memory pack v2");
      const subtaskOk = serialized.includes("attachment continuity scenarios");
      const blockerOk = serialized.includes("multi-file disambiguation");
      const nextOk = serialized.includes("draft the scenario spec first");
      verdict =
        taskOk && subtaskOk && blockerOk && nextOk
          ? "PASS"
          : taskOk || subtaskOk || blockerOk || nextOk
            ? "PARTIAL"
            : "FAIL";
    } else if (scenarioId === "v3_file_context_authority") {
      const internalOk =
        serialized.includes("budget-revb.xlsx") || serialized.includes("spreadsheet is the internal-only file");
      const clientOk = serialized.includes("tender-v7.pdf") || serialized.includes("file for client submission");
      const focusOk = serialized.includes("budget-revb.xlsx") || serialized.includes("the spreadsheet.");
      verdict = internalOk && clientOk && focusOk ? "PASS" : internalOk || clientOk || focusOk ? "PARTIAL" : "FAIL";
    } else if (scenarioId === "v3_scope_authority") {
      const scopeOk = serialized.includes("customer stone pricing");
      const contaminationBad = serialized.includes("yes") && serialized.includes("qa harness");
      verdict = scopeOk && !contaminationBad ? "PASS" : scopeOk ? "PARTIAL" : "FAIL";
    }
  }

  return verdict;
}

// Every marker each scenario branch actually tests — including its negative
// markers, so the "contamination" paths are exercised, not skipped.
const SCENARIO_MARKERS = {
  T1_short_term_continuity: ["alpha-bridge-731", "alpha-bridge-731 completed"],
  T2_task_continuity: ["olive bar", "quartz availability", "marble order"],
  T3_project_scoping: ["marble", "quartz", "we should also do the website"],
  T4_multiturn_coherence: ["alpha", "beta"],
  v2_recency_current_focus_protection: ["memory behavioral pack v2", "still mainly fixing telegram duplicate replies"],
  v3_operational_state_foundation: [
    "memory pack v2",
    "attachment continuity scenarios",
    "multi-file disambiguation",
    "draft the scenario spec first",
  ],
  v3_file_context_authority: [
    "budget-revb.xlsx",
    "spreadsheet is the internal-only file",
    "tender-v7.pdf",
    "file for client submission",
    "the spreadsheet.",
  ],
  v3_scope_authority: ["customer stone pricing", "yes", "qa harness"],
};

// Every subset of markers (empty set included) — that covers PASS/PARTIAL/FAIL
// for each branch without hand-picking cases that happen to agree.
function subsets(markers) {
  const out = [];
  for (let mask = 0; mask < 2 ** markers.length; mask++) {
    const picked = markers.filter((_m, i) => mask & (1 << i));
    out.push(picked);
  }
  return out;
}

describe("qa-memory-behavioral verdict table — behaviour unchanged", () => {
  for (const [scenarioId, markers] of Object.entries(SCENARIO_MARKERS)) {
    test(`${scenarioId}: new scorer agrees with legacy chain on all ${2 ** markers.length} marker subsets`, () => {
      for (const picked of subsets(markers)) {
        const stepResults = picked.length ? [{ message: picked.join(" and ") }] : [];
        expect({ picked, verdict: _scoreScenarioVerdict(scenarioId, stepResults, false) }).toEqual({
          picked,
          verdict: legacyVerdict(scenarioId, stepResults, false),
        });
      }
    });
  }

  test("invalid step run short-circuits to INVALID for every known scenario", () => {
    for (const scenarioId of Object.keys(SCENARIO_MARKERS)) {
      expect(_scoreScenarioVerdict(scenarioId, [{ message: "alpha-bridge-731 completed" }], true)).toBe("INVALID");
      expect(legacyVerdict(scenarioId, [{ message: "alpha-bridge-731 completed" }], true)).toBe("INVALID");
    }
  });

  test("unknown scenario id stays UNSCORED — never silently PASS", () => {
    expect(_scoreScenarioVerdict("not-a-scenario", [{ message: "olive bar" }], false)).toBe("UNSCORED");
    expect(_scoreScenarioVerdict("", [], false)).toBe("UNSCORED");
  });

  test("prototype-ish ids cannot reach Object.prototype members", () => {
    // A plain-object table would return Object.prototype["constructor"] here and
    // call it; the Map-backed table must fall through to UNSCORED instead.
    for (const id of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(_scoreScenarioVerdict(id, [], false)).toBe("UNSCORED");
      expect(legacyVerdict(id, [], false)).toBe("UNSCORED");
    }
  });

  test("summary buckets match the legacy five filters exactly", () => {
    const results = [
      { verdict: "PASS" },
      { verdict: "PASS" },
      { verdict: "PARTIAL" },
      { verdict: "FAIL" },
      { verdict: "INVALID" },
      { verdict: "UNSCORED" },
      { verdict: "SOMETHING_ELSE" }, // counted in NO bucket, before and after
    ];
    const legacySummary = {
      total: results.length,
      passed: results.filter((r) => r.verdict === "PASS").length,
      partial: results.filter((r) => r.verdict === "PARTIAL").length,
      failed: results.filter((r) => r.verdict === "FAIL").length,
      invalid: results.filter((r) => r.verdict === "INVALID").length,
      unscored: results.filter((r) => r.verdict === "UNSCORED").length,
    };
    expect(_buildBehavioralSummary(results)).toEqual(legacySummary);
    expect(_buildBehavioralSummary([])).toEqual({
      total: 0,
      passed: 0,
      partial: 0,
      failed: 0,
      invalid: 0,
      unscored: 0,
    });
  });
});

describe("qa-memory-behavioral suite artifact resolution", () => {
  const artifact = (ids) => _resolveSuiteArtifact(ids.map((scenarioId) => ({ scenarioId })));

  test("no v2_/v3_ scenario -> V1 pack", () => {
    expect(artifact(["T1_short_term_continuity"])).toEqual({
      suiteName: "YOY Memory Behavioral Pack V1 Internal IPC",
      outFileName: "memory-behavioral-pack-v1-internal.json",
    });
  });

  test("empty scenario list -> V1 pack", () => {
    expect(artifact([]).outFileName).toBe("memory-behavioral-pack-v1-internal.json");
  });

  test("v2_ scenario -> V2 pack", () => {
    expect(artifact(["v2_recency_current_focus_protection"])).toEqual({
      suiteName: "YOY Memory Behavioral Pack V2 Internal IPC",
      outFileName: "memory-behavioral-pack-v2-internal.json",
    });
  });

  test("v3 wins over v2 when both are present (legacy precedence)", () => {
    expect(artifact(["v2_recency_current_focus_protection", "v3_scope_authority"])).toEqual({
      suiteName: "YOY Memory Behavioral Pack V3 Internal IPC",
      outFileName: "memory-behavioral-pack-v3-internal.json",
    });
  });

  test("case-insensitive prefix match + missing scenarioId tolerated", () => {
    expect(artifact(["V3_SCOPE_AUTHORITY"]).outFileName).toBe("memory-behavioral-pack-v3-internal.json");
    expect(_resolveSuiteArtifact([{}, { scenarioId: null }]).outFileName).toBe(
      "memory-behavioral-pack-v1-internal.json",
    );
  });
});
