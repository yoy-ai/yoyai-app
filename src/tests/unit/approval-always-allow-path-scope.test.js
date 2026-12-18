"use strict";
/**
 * approval-always-allow-path-scope.test.js
 *
 * ROW: OPS/code-review:approval-modal-path-scope
 *
 * THE OPEN QUESTION (user consequence: an agent silently wedges on the approval
 * modal and the fleet health probe cannot see it):
 *   What does "Always Allow" / "This Session" actually persist for a file read?
 *   If only the tool NAME is stored, then approving path A leaves path B
 *   prompting forever -> "Always" is a lie and reading 20 files costs 20 clicks.
 *
 * ANSWER — MEASURED OUT OF THE SHIPPED CODE, THEN PINNED HERE:
 *
 *   WRITE HALF   src/main/approval-memory.js:41
 *     const key = isScopeRequired(toolName) ? buildApprovalScopeKey(toolName, args) : toolName;
 *
 *   KEY BUILDER  src/shared/approval-scope-tools.js:150 (file family branch 134-150)
 *     read_file + { path: "/tmp/a.txt" }  ->  "read_file|/tmp/a.txt"   (resolved absolute)
 *     read_file + { path: "/tmp/b.txt" }  ->  "read_file|/tmp/b.txt"   (different key)
 *     shell_exec + { command: "ls -la" }  ->  "shell_exec|cmd:3bug72-6"
 *     open_url  + { url: "https://a.com" } -> "open_url|https://a.com"
 *     send_email (no argument scope)      ->  "send_email"            (unchanged)
 *
 *   READ HALF    src/chatroom/relay-init-wiring.js:317-318
 *     const _bareStillValid = !_isScopeRequiredTool(toolName) && _approved.includes(toolName);
 *     if (_bareStillValid || _approved.includes(_trustScopeKey(toolName, args))) return true;
 *
 * SO: approve(path A) -> path B STILL PROMPTS. "Always" is per path for every
 * argument-scoped family (file / shell / browser / mcp_*).
 *
 * VERDICT: the BEHAVIOUR IS CORRECT, NOT A DEFECT. A blanket file grant is
 * exactly the over-grant that #4560 / #4562 / #4565 removed this same day;
 * "fixing" one click to cover every path would re-open that hole. This file is
 * therefore a permanent REGRESSION GUARD, not a bug fix, and no product code is
 * touched by this commit.
 *
 * The defect this row does expose is COPY, and it is pinned (not fixed) at the
 * bottom of this file so the next reader sees it:
 *   src/renderer/js/tool-approval-modal.js:222
 *     "This Session = approved until you restart · Always = never asked again"
 * "never asked again" is FALSE for every argument-scoped tool. That sentence is
 * what makes the user feel cheated and what makes an agent look "stuck" when it
 * re-prompts on file #2.
 *
 * HARNESS NOTE: both modules under test are the SHIPPED ones (approval-memory.js
 * and approval-scope-tools.js are required directly — not re-implemented). The
 * only local code is the two-line gate composition from relay-init-wiring.js:317-318,
 * and that composition is already kept honest by
 * src/tests/unit/approval-scope-tools-parity.test.js.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const SRC_ROOT = path.resolve(__dirname, "../..");
const { addApprovedTool } = require(path.join(SRC_ROOT, "main/approval-memory.js"));
const { buildApprovalScopeKey, isScopeRequired } = require(path.join(SRC_ROOT, "shared/approval-scope-tools.js"));

const okSave = () => ({ success: true });
const mkCfg = () => ({ approvedTools: [] });

/** The shipped gate decision reduced to its two effective lines (relay-init-wiring.js:317-318). */
function gateApproves(approvedList, toolName, args) {
  const bareStillValid = !isScopeRequired(toolName) && approvedList.includes(toolName);
  const scoped = approvedList.includes(buildApprovalScopeKey(toolName, args));
  return bareStillValid || scoped;
}

describe("'Always Allow' on a file read persists a PER-PATH key", () => {
  it("persists 'read_file|<absolute path>', never the bare tool name", () => {
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });

    assert.equal(res.success, true);
    assert.equal(cfg.approvedTools.length, 1);

    const persisted = cfg.approvedTools[0];
    assert.equal(persisted, "read_file|/tmp/a.txt", "exact persisted string");
    assert.notEqual(persisted, "read_file", "the bare name is the over-grant #4563 removed");
  });

  it("approving path A does NOT approve path B (this is the row's answer: false)", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });

    assert.equal(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/a.txt" }), true, "A stays approved");
    assert.equal(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/b.txt" }), false, "B must still prompt");
    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: "/etc/passwd" }),
      false,
      "outside-path must still prompt",
    );
  });

  it("a legacy bare 'read_file' entry grants NOTHING (back-compat is ignored for file tools)", () => {
    const legacy = ["read_file"]; // what an older build persisted

    assert.equal(gateApproves(legacy, "read_file", { path: "/tmp/a.txt" }), false);
    assert.equal(gateApproves(legacy, "read_file", { path: "/etc/passwd" }), false);
  });

  it("equivalent spellings of the same path share one key (no double prompting)", () => {
    const cfg = mkCfg();
    const rel = "sub/a.txt";
    const abs = path.resolve(rel);
    addApprovedTool(cfg, "read_file", okSave, { path: rel });

    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: abs }),
      true,
      "relative and absolute are one key",
    );
    assert.equal(gateApproves(cfg.approvedTools, "read_file", { path: path.join(os.tmpdir(), "other.txt") }), false);
  });

  it("read_file_chunk is scoped the same way (it was the file tool missing from the family)", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file_chunk", okSave, { path: "/tmp/a.txt" });

    assert.equal(gateApproves(cfg.approvedTools, "read_file_chunk", { path: "/tmp/a.txt" }), true);
    assert.equal(gateApproves(cfg.approvedTools, "read_file_chunk", { path: "/tmp/b.txt" }), false);
  });
});

describe("the same per-argument rule holds for the other scoped families", () => {
  it("shell: approving one command does not approve another", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "shell_exec", okSave, { command: "ls -la" });

    assert.equal(cfg.approvedTools[0], "shell_exec|cmd:3bug72-6", "command hash, not the text");
    assert.equal(gateApproves(cfg.approvedTools, "shell_exec", { command: "ls -la" }), true);
    assert.equal(gateApproves(cfg.approvedTools, "shell_exec", { command: "rm -rf ~/x" }), false);
  });

  it("browser: approving one URL does not approve another host", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "open_url", okSave, { url: "https://a.com" });

    assert.equal(cfg.approvedTools[0], "open_url|https://a.com");
    assert.equal(gateApproves(cfg.approvedTools, "open_url", { url: "https://a.com" }), true);
    assert.equal(gateApproves(cfg.approvedTools, "open_url", { url: "https://evil.example" }), false);
  });

  it("a tool with NO argument scope still persists the bare name (no regression)", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "send_email", okSave, {});

    assert.equal(cfg.approvedTools[0], "send_email", "unchanged behaviour for non-scoped tools");
    assert.equal(gateApproves(cfg.approvedTools, "send_email", {}), true);
  });
});

describe("a rejected write never claims a trust the disk does not have", () => {
  it("returns success:false and leaves approvedTools untouched", () => {
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "read_file", () => ({ success: false, error: "EROFS" }), { path: "/tmp/a.txt" });

    assert.equal(res.success, false);
    assert.equal(res.error, "EROFS");
    assert.deepEqual(cfg.approvedTools, [], "in-memory state must not claim the grant");
  });
});

describe("KNOWN DEFECT — the modal copy over-promises (pinned, not fixed here)", () => {
  it("tool-approval-modal.js says 'Always = never asked again', which is false for scoped tools", () => {
    const modalSrc = fs.readFileSync(path.join(SRC_ROOT, "renderer/js/tool-approval-modal.js"), "utf8");

    // 1. the misleading sentence really is shipped (so this is not a straw man)
    assert.match(modalSrc, /Always = never asked again/, "copy at tool-approval-modal.js:222");

    // 2. and the sentence is FALSE: after'Always' on path A, path B is asked again
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });
    assert.equal(
      gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/b.txt" }),
      false,
      "copy contradicts behaviour",
    );
  });
});
