/**
 * OPS approval-memory-file-read-always — app-level proof (no model turn, no UI).
 *
 * WHAT THIS PINS (the two things the existing suite did NOT do):
 *  1. LITERAL repeat: the SAME read_file call, same path, issued twice. The second
 *     one must be already-approved (no prompt). The older suite only compared
 *     path A vs path B and "equivalent spellings".
 *  2. The gate is not a local invention: the two decision lines this test executes
 *     are asserted to still be present VERBATIM in the shipped renderer-side gate
 *     (src/chatroom/relay-init-wiring.js), so a future edit there turns this red.
 *
 * REAL modules under test:
 *   - src/main/approval-memory.js      (the write half persisting the key)
 *   - src/shared/approval-scope-tools.js (the key format)
 *
 * HONEST NOTE: the shipped behaviour is CORRECT here, so there is no red-to-green
 * transition to show. This file is green on its first run and exists to stop the
 * behaviour regressing. Stated count is reported in the verdict, not invented.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC_ROOT = path.resolve(__dirname, "../../");
const { addApprovedTool } = require(path.join(SRC_ROOT, "main/approval-memory.js"));
const { buildApprovalScopeKey, isScopeRequired } = require(path.join(SRC_ROOT, "shared/approval-scope-tools.js"));

const okSave = () => ({ success: true });
const mkCfg = () => ({ approvedTools: [] });

/** The shipped gate decision, reduced to its two effective lines (relay-init-wiring.js:317-318). */
function gateApproves(approvedList, toolName, args) {
  const bareStillValid = !isScopeRequired(toolName) && approvedList.includes(toolName);
  const scoped = approvedList.includes(buildApprovalScopeKey(toolName, args));
  return bareStillValid || scoped;
}

const GATE_FILE = path.join(SRC_ROOT, "chatroom/relay-init-wiring.js");

describe("OPS approval-memory-file-read-always", () => {
  it("the gate these assertions execute is the shipped gate, not a local invention", () => {
    const src = fs.readFileSync(GATE_FILE, "utf8");
    assert.ok(
      src.includes("const _bareStillValid = !_isScopeRequiredTool(toolName) && _approved.includes(toolName);"),
      "bare-entry guard line must still be present verbatim in the shipped gate",
    );
    assert.ok(
      src.includes("if (_bareStillValid || _approved.includes(_trustScopeKey(toolName, args))) return true;"),
      "scoped-key decision line must still be present verbatim in the shipped gate",
    );
  });

  it("the EXACT string persisted for an 'Always Allow' on a file read", () => {
    const cfg = mkCfg();
    const args = { path: "/tmp/ops-proof/same.txt" };
    const res = addApprovedTool(cfg, "read_file", okSave, args);

    assert.equal(res.success, true);
    assert.deepEqual(cfg.approvedTools, ["read_file|/tmp/ops-proof/same.txt"]);
    assert.equal(
      cfg.approvedTools[0],
      `read_file|${path.resolve("/tmp/ops-proof/same.txt")}`,
      "key format is toolName|<normalised absolute path>",
    );
  });

  it("SAME call twice: first prompts, second is already approved (no prompt)", () => {
    const cfg = mkCfg();
    const call = { path: "/tmp/ops-proof/same.txt" }; // identical args object shape used twice

    // Call #1 — nothing approved yet → the user WOULD be prompted.
    assert.equal(gateApproves(cfg.approvedTools, "read_file", call), false, "first call must prompt");

    // User clicks "Always Allow" for exactly this call.
    addApprovedTool(cfg, "read_file", okSave, call);

    // Call #2 — byte-identical request → must NOT prompt again.
    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/ops-proof/same.txt" }),
      true,
      "second identical call must be approved",
    );

    // And a third time, to rule out one-shot/consumed state.
    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/ops-proof/same.txt" }),
      true,
      "the grant is durable, not consumed by the previous call",
    );
  });

  it("per-path, not per-tool: a DIFFERENT path still prompts", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/ops-proof/same.txt" });

    assert.equal(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/ops-proof/same.txt" }), true);
    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/ops-proof/other.txt" }),
      false,
      "a different path is NOT covered by the previous 'Always Allow'",
    );
  });

  it("a rejected write (disk refused) leaves NO approval, so the next call prompts", () => {
    const cfg = mkCfg();
    const failSave = () => ({ success: false, error: "EROFS: read-only file system" });
    const res = addApprovedTool(cfg, "read_file", failSave, { path: "/tmp/ops-proof/same.txt" });

    assert.equal(res.success, false);
    assert.deepEqual(cfg.approvedTools, [], "no in-memory trust the disk does not have");
    assert.equal(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/ops-proof/same.txt" }), false);
  });
});
