// W1110-1717 — the silent-catch census must not count an already-instrumented
// catch as silent just because the reporting goes through a local helper.
//
// Measured this tick: five production files route every swallow through one
// bounded warn-once helper (`_accTrail`, `_imgTrail`, `_ddTrail`,
// `_welcomeTrail`, `_attTrail`). All 36 of their catch sites record a real,
// deduped, cap-limited, code-only trail line — yet every one scored SILENT,
// because the classifier only recognised console/logger member names. The
// fleet number 1046 therefore overstated real silence by 36.
//
// These pins keep the correction narrow: the helper must be declared in the
// same file AND its own body must call a real handler, so a do-nothing stub
// named `fooTrail` cannot buy a pass for the catches that use it.
const fs = require("fs");
const path = require("path");

describe("W1110-1717 — census trail-helper rule cannot be gamed", () => {
  const audit = fs.readFileSync(path.join(__dirname, "../../../scripts/audit-silent-catch.cjs"), "utf8");

  test("A1 helper must be declared in the same file (no global name whitelist)", () => {
    expect(audit).toMatch(/LOCAL_TRAIL_HELPERS\s*=\s*collectTrailHelpers\(ast/);
    expect(audit).toMatch(/collectTrailHelpers/);
  });

  test("A2 a helper only counts if its own body calls a real handler (strict check)", () => {
    expect(audit).toMatch(/hasHandler\(node\.body,\s*false\)/);
  });

  test("A3 the identifier rule is trail-gated, not unconditional", () => {
    expect(audit).toMatch(/allowTrail\s*&&\s*LOCAL_TRAIL_HELPERS\.has\(c\.name\)/);
  });
});
