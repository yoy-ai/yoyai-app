/**
 * W1109 pin test — boot-workspace silent-catch sweep (2 sites -> 0 unacknowledged)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Census contract: file findings = 0 (was 2 EMPTY — migrateAppDataIfNeeded
 * fresh-install path: mkdirSync(newRoot) + writeFileSync(flagFile) at L23/L26).
 * Behaviour contract: fresh-install path still creates the data root, still writes
 * the .migrated-from-appdata flag, and still returns early (no legacy copy attempted).
 * Template: w1109-backup-handlers-silent-catch (range-based sentinel + subtree walk).
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "main", "boot-workspace.js");
const { src, unhandled } = unhandledCatches(FILE);

describe("W1109 boot-workspace silent-catch pin", () => {
  test("all catch blocks in boot-workspace.js are acknowledged (census contract: 0 findings)", () => {
    expect(unhandled.map((c) => `L${c.loc.start.line}`)).toEqual([]);
  });

  test("fresh-install mkdir failure now surfaces a non-fatal trail instead of swallowing", () => {
    expect(src).toMatch(/Could not create new data root \(non-fatal\)/);
    expect(src).toMatch(/console\.error\("\[Migration\] ⚠️ Could not create new data root/);
  });

  test("flag-write failure surfaces a non-fatal trail (silent retry loops killed)", () => {
    expect(src).toMatch(/Could not write migration flag \(non-fatal\)/);
    expect(src).toMatch(/console\.error\("\[Migration\] ⚠️ Could not write migration flag/);
  });

  test("fresh-install behaviour preserved: mkdir -> flag write -> early return, no legacy copy", () => {
    expect(src).toMatch(/fs\.mkdirSync\(newRoot, \{ recursive: true \}\)/);
    expect(src).toMatch(/fs\.writeFileSync\(flagFile, new Date\(\)\.toISOString\(\)\)/);
    expect(src).toMatch(/if \(!fs\.existsSync\(oldRoot\)\) \{/);
  });

  test("factory shape intact (both boot functions still exported to main.js wiring)", () => {
    expect(src).toMatch(/return \{ migrateAppDataIfNeeded, initWorkspace \};/);
    expect(src).toMatch(/module\.exports = function createBootWorkspace\(ctx\)/);
  });

  test("non-HQ / already-migrated guards unchanged (no migration on every boot)", () => {
    expect(src).toMatch(/if \(ctx\.getHqConfig\(\) \|\| process\.platform !== "win32"\) return;/);
    expect(src).toMatch(/if \(fs\.existsSync\(flagFile\)\) return;/);
  });
});
