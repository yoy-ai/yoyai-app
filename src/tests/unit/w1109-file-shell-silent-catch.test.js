/**
 * W1109 pin test — file-shell-handlers silent-catch sweep (10 sites -> 0 unacknowledged)
 *
 * The AST census is NOT re-implemented here. Single owner is
 * tests/unit/helpers/silent-catch-ast.js, which derives its vocabulary from
 * scripts/audit-silent-catch.cjs. This file previously hand-copied
 * HANDLER_MEMBERS/HANDLER_CALLEES/SENTINEL/COUNTER_NAME_RE plus
 * isHandlerCall / isCounterCapture / hasHandler / findCatches — a 60-line fork
 * of the audit that owned nothing, so a vocabulary change only reached the
 * copies someone remembered to edit.
 *
 * What stays here is the CONTRACT for this module: census must be 0 (was 10
 * EMPTY — 9 removeHandler re-register guards + 1 fullTrustShell audit-log
 * probe), and both acknowledgement shapes must still be present, so an edit
 * that drops a sentinel re-reds this pin instead of shrinking the census.
 */
const path = require("path");
const { unhandledCatches } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");
const { src, unhandled } = unhandledCatches(FILE);

test("file-shell-handlers.js: zero unacknowledged catch sites (census pin, mirrors audit logic)", () => {
  if (unhandled.length) {
    console.error("flagged lines:", unhandled.map((c) => c.loc.start.line).join(","));
  }
  expect(unhandled.length).toBe(0);
});

test("re-register guard: ONE owner, 10 channels registered through it", () => {
  expect((src.match(/ipcMain\.removeHandler\(channel\)/g) || []).length).toBe(1);
  // 10 = original 9 + read-file-b64 (binary-safe read for 3D/STL/GLB rich-card preview)
  expect((src.match(/_handle\("/g) || []).length).toBe(10);
});

test("audit-log probe: fullTrustShell trail acknowledged as best-effort", () => {
  expect(src).toContain("/* best-effort: audit trail must never break shell exec */");
});
