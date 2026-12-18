/**
 * W1110 pin — executor-execute-family silent-degrade trail.
 *
 * Pre-fix, src/tool-handlers/executor-execute-family.js had SIX catch sites that
 * swallowed the failure into an empty body (audit-silent-catch EMPTY): activity
 * stamp, safe-zones probe, flow-metrics start, repeat-guard notice, dna-recall
 * hint, flow-metrics end.  All six sit in executeTool(), i.e. on EVERY tool
 * call.  Consequence: "tool metrics went dark mid-turn", "the repeat guard
 * stopped warning", "the dna-recall hint silently vanished" were all
 * unactionable — no trail anywhere, and no way to tell a working observer from
 * a dead one.
 *
 * Contract this pin locks:
 *   (a) every one of the six sites routes its failure into ONE bounded,
 *       redacted trail sink (logError: one line per code per process, cap 10);
 *   (b) the sink never throws and never emits err.message (it carries absolute
 *       user paths) — identity only (err.code || err.name);
 *   (c) the guards still swallow: no rethrow, no behaviour change for callers.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
// Read-through indirection so the same pin can be run against the PRE-FIX file
// (fail-first proof) instead of silently grading the fixed copy.
const TARGET = process.env.YOY_EXEC_TARGET || path.join(REPO, "tool-handlers", "executor-execute-family.js");

const SOURCE = fs.readFileSync(TARGET, "utf8");

const CODES = [
  "activity_stamp",
  "safe_zones_probe",
  "flow_metrics_start",
  "repeat_guard_notice",
  "dna_recall_hint",
  "flow_metrics_end",
];

// Extract the bounded-trail helper (module-scope, not exported) so its runtime
// behaviour can be pinned, not just its text.
function extractHelper(src) {
  const start = src.indexOf("const _EXEC_DEGRADE_LIMIT");
  if (start < 0) throw new Error("bounded-trail helper block not found");
  const fnStart = src.indexOf("function logError(code, err) {", start);
  if (fnStart < 0) throw new Error("logError() not found");
  let i = src.indexOf("{", fnStart);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced helper block");
}

function buildHelper(loggerStub) {
  const block = extractHelper(SOURCE);
  const factory = new Function(
    "logger",
    block + "\nreturn { logError: logError, failures: function () { return _execDegradeFailures; } };",
  );
  return factory(loggerStub);
}

describe("W1110 executor-execute-family — 6 invisible degrades -> bounded trail", () => {
  test("S1: all six sites route into the trail (no empty catch left in file)", () => {
    for (const code of CODES) {
      const hits = SOURCE.split(`logError("${code}", _)`).length - 1;
      expect(hits, `${code} wired exactly once`).toBe(1);
    }
    // The pre-fix shape must be gone. Scoped to the exact comments this fix
    // consumed (5x "/* never fatal */", 1x "/* observability only — never
    // fatal */") so unrelated guards that the audit already accepts — e.g. the
    // fallback pair inside killActivePids() ("/* non-fatal */", "/* optional */")
    // — are not mis-graded by this pin.
    const PREFIX_SHAPE = /catch \(_\) \{\s*\/\* (?:observability only \u2014 )?never fatal \*\/\s*\}/;
    expect(SOURCE).not.toMatch(PREFIX_SHAPE);
  });

  test("S2: guards still swallow — no rethrow added at any of the six sites", () => {
    const body = SOURCE.slice(SOURCE.indexOf("async executeTool("));
    expect(body).not.toMatch(/catch \(_\) \{\s*(logError\(\s*"[a-z_]+",\s*_\);\s*)?throw/);
  });

  test("B1: one line per code — repeated failures of the same code stay silent", () => {
    const lines = [];
    const h = buildHelper({ warn: (m) => lines.push(m) });
    h.logError("flow_metrics_end", { code: "EACCES" });
    h.logError("flow_metrics_end", { code: "EACCES" });
    h.logError("flow_metrics_end", { code: "EACCES" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("flow_metrics_end");
    expect(lines[0]).toContain("EACCES");
  });

  test("B2: redacted — err.message is never emitted", () => {
    const lines = [];
    const h = buildHelper({ warn: (m) => lines.push(m) });
    h.logError("safe_zones_probe", {
      code: "ENOENT",
      message: "/Users/someone/private/project/.env",
      name: "Error",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("/Users/");
    expect(lines[0]).not.toContain("private");
    expect(lines[0]).toContain("ENOENT");
  });

  test("B3: hard cap 10 codes — an executeTool hot path cannot become a log bomb", () => {
    const lines = [];
    const h = buildHelper({ warn: (m) => lines.push(m) });
    for (let i = 0; i < 25; i++) h.logError("code_" + i, { code: "E" + i });
    expect(lines).toHaveLength(10);
    expect(h.failures()).toBe(15); // dropped codes counted, not silently lost
  });

  test("B4: a throwing logger never propagates into the tool call", () => {
    const h = buildHelper({
      warn: () => {
        throw new Error("logger exploded");
      },
    });
    expect(() => h.logError("activity_stamp", { code: "X" })).not.toThrow();
    expect(h.failures()).toBe(1); // counted as a failure, still not fatal
  });

  test("B5: missing err / missing identity degrades to 'unknown', never 'undefined'", () => {
    const lines = [];
    const h = buildHelper({ warn: (m) => lines.push(m) });
    h.logError("dna_recall_hint", null);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("unknown");
    expect(lines[0]).not.toContain("undefined");
  });
});
