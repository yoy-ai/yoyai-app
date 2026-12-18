/**
 * approval-scope-notice-disclosure.test.js
 *
 * WHY: the boot migration (#4560/#4562/#4622) drops bare "Always Allow" grants for
 * argument-scoped tools and stores how many it dropped in `approvalScopeNotice`.
 * Nothing ever displayed that number — grep found the field in exactly two files:
 * the writer and its own test. So the user silently lost permanent grants, which is
 * a lie of omission inside a security dialog.
 *
 * CONTRACT (source-level, because the wiring IS the fix — a handler nobody calls is
 * the same defect as a field nobody reads):
 *   1. main: an `approval-scope-notice:take` handler exists, clears the field, and
 *      reports honestly when the write failed (no "cleared" claim on failure).
 *   2. preload exposes it.
 *   3. renderer calls it after DOM ready and shows the count.
 *   4. the renderer must not invent the number (no hardcoded text without `n`).
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("the approval-scope drop is disclosed to the user, once", () => {
  it("main exposes a take-once handler that clears the field", () => {
    const qa = read("ipc/qa-handlers.js");
    assert.match(qa, /ipcMain\.handle\("approval-scope-notice:take"/, "handler missing");
    assert.match(qa, /approvalScopeNotice = 0/, "handler must clear the field");
    // honesty: a failed write must not be reported as cleared
    assert.match(qa, /cleared: false/, "a failed clear must be reported truthfully");
  });

  it("preload forwards it to the renderer", () => {
    assert.match(
      read("preload.js"),
      /takeApprovalScopeNotice:\s*\(\)\s*=>\s*ipcRenderer\.invoke\("approval-scope-notice:take"\)/,
    );
  });

  it("renderer announces the real count after DOM ready", () => {
    const boot = read("renderer/js/boot-selfcheck.js");
    assert.match(boot, /announceApprovalScope/, "no announce function");
    assert.match(boot, /takeApprovalScopeNotice\(\)/, "renderer never calls the handler");
    assert.match(boot, /var n = res && res\.count/, "the number must come from the response");
    assert.match(boot, /n \+/, "the message must include the count, not a fixed sentence");
  });

  it("the notice is once-only: cleared on the main side, not re-shown by the renderer", () => {
    const boot = read("renderer/js/boot-selfcheck.js");
    assert.doesNotMatch(
      boot,
      /window\.showToast\([^)]*approvalScopeNotice/,
      "renderer must not read the raw config field (that would repeat every boot)",
    );
  });
});
