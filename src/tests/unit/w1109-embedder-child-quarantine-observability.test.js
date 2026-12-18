/**
 * W1109 pin test — local-embedder-child silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 2 EMPTY — quarantine unlink fallback
 * + disconnect stdio guard). Behaviour contract: quarantine unlink failure now
 * answers with a truthful "STILL ON DISK" trail instead of a lying "deleted instead".
 * [Hugo debt beat 2026-11-18] The hand-copied 58-line espree harness (vocabulary,
 * isHandlerCall/isCounter/hasHandledNode/findCatches, parse + range-sentinel
 * filter) is consumed from its single owner helpers/silent-catch-ast.js, the
 * same discipline the other w1109 pins adopted 2026-11-14 — one copy, not N.
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "memory", "local-embedder-child.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 local-embedder-child silent-catch pin", () => {
  test("all catch blocks in local-embedder-child.js are acknowledged (census contract: 0 EMPTY)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("quarantine unlink failure answers with a truthful STILL-ON-DISK trail", () => {
    expect(src).toMatch(/unlink fallback also failed/);
    expect(src).toMatch(/STILL ON DISK/);
  });

  test("disconnect stdio guard is documented as deliberate cleanup", () => {
    expect(src).toMatch(/stdio may already be torn down mid-disconnect/);
  });
});
