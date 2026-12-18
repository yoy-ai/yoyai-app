/**
 * W1109 pin test — backup-handlers silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 2 EMPTY — _getDCIBase() probe catches
 * at L23/L32: dci-index resolve probe + electron userData probe).
 * Behaviour contract: three-tier fallback resolver order unchanged —
 * dci-index.DCI_DIRS -> electron userData -> canonical homedir default.
 * Template: w1109-smart-router-silent-catch (1948 corrected logic, range-based sentinel + subtree walk).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "ipc", "backup-handlers.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 backup-handlers silent-catch pin", () => {
  test("all catch blocks in backup-handlers.js are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("_getDCIBase() tier-1 probe (dci-index) documents fallback as expected path", () => {
    expect(src).toMatch(/expected — dci-index not resolvable in this context/);
    expect(src).toMatch(/dci\.DCI_DIRS && dci\.DCI_DIRS\.facts\) return path\.dirname\(dci\.DCI_DIRS\.facts\)/);
  });

  test("_getDCIBase() tier-2 probe (electron userData) documents fallback as non-fatal", () => {
    expect(src).toMatch(/expected — electron app path unavailable outside Electron runtime/);
    expect(src).toMatch(/non-fatal, fall through to canonical homedir default/);
  });

  test("_getDCIBase() tier-3 canonical homedir default still the final return (order unchanged)", () => {
    expect(src).toMatch(
      /path\.join\(os\.homedir\(\), "Library", "Application Support", "YOY AI", "profile", "memories", "dci"\)/,
    );
  });

  test("backup registration contract intact (8 ipcMain.handle calls still present)", () => {
    const handles = src.match(/ipcMain\.handle\(/g) || [];
    expect(handles.length).toBe(8);
  });
});
