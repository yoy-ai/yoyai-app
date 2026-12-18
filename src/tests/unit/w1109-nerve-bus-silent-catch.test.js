/**
 * W1109 pin test — nerve-bus silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 2 EMPTY — _loadState corrupt-state
 * + _persistState best-effort write). Behaviour contract: corrupt health state
 * now answers with a logger.warn fresh-start trail instead of vanishing silently.
 * Template: w1109-embedder-child-quarantine-observability (1948 corrected logic).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "chatroom", "nerve-bus.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 nerve-bus silent-catch pin", () => {
  test("all catch blocks in nerve-bus.js are acknowledged (census contract: 0 EMPTY)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("corrupt health state answers with a fresh-start warn trail, not silence", () => {
    expect(src).toMatch(/Health state unreadable — starting fresh/);
    expect(src).toMatch(/non-fatal.*:/s);
  });

  test("persist failure is documented as deliberate best-effort (save-timer cycle)", () => {
    expect(src).toMatch(/persistence is best-effort/);
    expect(src).toMatch(/must not\s*\n\s*\*\s*crash YOY|crash YOY/);
  });
});
