/**
 * W1109 pin test — semantic-intercept-detector silent-catch sweep (2 sites -> 0 unacknowledged)
 * Census logic is NOT re-implemented here. helpers/silent-catch-ast.js is the single
 * owner (AST-level, not regex) and decides all four of these rules:
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 2 EMPTY — 1 per-example embed skip
 * in initialize() + 1 security-backup fail-open catch).
 */
const path = require("path");
// Single owner for the AST census: derives its vocabulary from
// scripts/audit-silent-catch.cjs, so this pin cannot drift from the audit.
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "runtime", "sdk", "semantic-intercept-detector.js");
const { src, unhandled } = unhandledCatches(FILE);

test("semantic-intercept-detector.js: zero unacknowledged catch sites (census pin, mirrors audit logic)", () => {
  const flaggedLines = unhandled.map((c) => `L${c.loc.start.line}`);
  if (flaggedLines.length) console.error("flagged lines:", flaggedLines.join(","));
  expect(flaggedLines).toEqual([]);
});

test("embed-failure counter: per-example skip is counted and trailed", () => {
  expect(src).toContain("embedFailures++");
  expect(src).toMatch(/embed failed for example/);
});

test("security-backup fail-open: warn-once guard + non-fatal sentinel preserved", () => {
  expect(src).toContain("_securityBackupFailedOnce");
  expect(src).toMatch(/Non-fatal by design/);
});
