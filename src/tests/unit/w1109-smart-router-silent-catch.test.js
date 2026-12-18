/**
 * W1109 pin test — smart-router silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 1 SILENT — resolve() health-monitor
 * isCoolingDown probe + 1 EMPTY — _routeKey fingerprint crypto catch).
 * Behaviour contract: a throwing isCoolingDown() leaves a debug trail instead of
 * silently disabling health-sink.
 * 2026-11-14: the fingerprint catch itself was deleted (dead guard — node:crypto
 * is a core module, require at module top cannot fail; the nofp branch was
 * unreachable). This test now pins the direct sha256 fingerprint shape.
 * Template: w1109-nerve-bus-silent-catch (1948 corrected logic, range-based sentinel + subtree walk).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "chatroom", "smart-router.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 smart-router silent-catch pin", () => {
  test("all catch blocks in smart-router.js are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("health-monitor probe failure leaves a debug trail instead of vanishing", () => {
    expect(src).toMatch(/isCoolingDown\(\) threw for .* — treating as viable/);
    // fail-open semantics preserved: throwing probe must NOT sink healthy keys
    expect(src).toMatch(/down = false;\s*\n\s*}/);
  });

  test("_routeKey fingerprints directly via module-top node:crypto (dead catch deleted)", () => {
    expect(src).toMatch(/const \{ createHash \} = require\("node:crypto"\);/);
    expect(src).toMatch(/createHash\("sha256"\)/);
    expect(src).toMatch(/update\(provider \+ ":" \+ tail\)/);
    expect(src).not.toMatch(/nofp/); // unreachable branch removed with the guard
  });

  test("recovery timer unref teardown pattern still intact (W1109 interval contract)", () => {
    expect(src).toMatch(/this\._recoveryTimer\.unref/);
    expect(src).toMatch(/clearInterval\(this\._recoveryTimer\)/);
  });
});
