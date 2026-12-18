/**
 * approval-persisted-scope.test.js — "Always Allow" must store a SCOPED key
 *
 * THE DEFECT (last leg of security:approval-trust-scope-must-include-argument):
 * the session half was scoped (#4551/#4553/#4555/#4558) and the relay gate checked
 * a scoped key — but the DISK WRITE still stored the bare tool name:
 *   renderer: window.YOY.saveApprovedTool(toolName)      ← no args
 *   preload:  invoke("save-approved-tool", toolName)      ← no args
 *   main:     addApprovedTool(cfg, toolName, save)        ← list.push(toolName)
 * so one click on "Always Allow" for `ls -la` persisted `shell_exec`, and the gate's
 * bare-name branch then honoured every later shell command forever, across restarts.
 *
 * Failing-first contract:
 *   1. shell/file/browser/mcp approvals persist a key that carries the argument.
 *   2. the same call twice does not duplicate; a different command is a different key.
 *   3. a tool with no argument scope still persists its bare name (no regression).
 *   4. a scope-required tool with a missing argument persists a key that cannot
 *      match any real call (so it never silently blanket-trusts).
 *   5. the shipped write path is wired: preload forwards args, the renderer sends
 *      the args it rendered, and the relay gate ignores bare entries for
 *      argument-scoped tools.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC_ROOT = path.resolve(__dirname, "../..");
const { addApprovedTool } = require(path.join(SRC_ROOT, "main/approval-memory.js"));
const { buildApprovalScopeKey } = require(path.join(SRC_ROOT, "shared/approval-scope-tools.js"));

const src = (rel) => fs.readFileSync(path.join(SRC_ROOT, rel), "utf8");

function mkCfg(approvedTools = []) {
  return { approvedTools: approvedTools.slice() };
}
const okSave = () => ({ success: true });

describe("permanent approval is persisted with its argument scope", () => {
  it("shell: persists a command-scoped key, not the bare tool name", () => {
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "shell_exec", okSave, { command: "ls -la" });
    assert.equal(res.success, true);
    assert.equal(cfg.approvedTools.length, 1);
    assert.notEqual(cfg.approvedTools[0], "shell_exec", "bare name is the over-grant");
    assert.ok(cfg.approvedTools[0].startsWith("shell_exec|"), "key must be scoped");
  });

  it("same command twice is one entry; a different command is a different entry", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "shell_exec", okSave, { command: "ls -la" });
    addApprovedTool(cfg, "shell_exec", okSave, { command: "ls   -la" }); // whitespace-equivalent
    assert.equal(cfg.approvedTools.length, 1, "equivalent command must not duplicate");
    addApprovedTool(cfg, "shell_exec", okSave, { command: "rm -rf ~/x" });
    assert.equal(cfg.approvedTools.length, 2, "a different command is its own grant");
  });

  it("file / browser / mcp each carry their own argument", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });
    addApprovedTool(cfg, "open_url", okSave, { url: "https://example.com" });
    addApprovedTool(cfg, "mcp_notion_get_page", okSave, { pageId: "abc" });
    assert.equal(cfg.approvedTools.length, 3);
    assert.ok(
      cfg.approvedTools.every((k) => k.includes("|")),
      "all three must be scoped",
    );
    assert.ok(cfg.approvedTools[1].startsWith("open_url|https://example.com"));
  });

  it("a tool without argument scope still persists its bare name (no regression)", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "send_email", okSave);
    assert.deepEqual(cfg.approvedTools, ["send_email"]);
  });

  it("scope-required tool with no argument never degrades to the bare name", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "shell_exec", okSave, {});
    assert.equal(cfg.approvedTools.length, 1);
    assert.notEqual(cfg.approvedTools[0], "shell_exec");
    const key = cfg.approvedTools[0];
    // cannot collide with a real command key
    assert.notEqual(key, buildApprovalScopeKey("shell_exec", { command: "ls" }));
  });

  it("devMode ranged read: read_file_chunk is scoped by path like read_file", () => {
    // Found 2026-11-24 by Charles (10-min fleet check). read_file_chunk is declared
    // "read-only ranged read (same safety class as read_file)" in src/tools/block-run.js
    // and goes through the same approval dialog, but it was MISSING from
    // FILE_SCOPED_TOOLS — so one "Always Allow" on a chunked read granted every path
    // forever to a devMode agent. Bare name must never be the stored key.
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "read_file_chunk", okSave, { filePath: "/etc/passwd", startLine: 1 });
    assert.equal(res.success, true);
    assert.notEqual(cfg.approvedTools[0], "read_file_chunk", "bare name is the over-grant");
    assert.match(cfg.approvedTools[0], /^read_file_chunk\|/);
    assert.notEqual(
      addApprovedTool(mkCfg(), "read_file_chunk", okSave, { filePath: "/a" }).approvedTools[0],
      addApprovedTool(mkCfg(), "read_file_chunk", okSave, { filePath: "/b" }).approvedTools[0],
      "two different paths must not share a grant",
    );
  });

  it("a failed write still reports failure and leaves config untouched", () => {
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "shell_exec", () => ({ success: false, error: "read-only" }), {
      command: "ls",
    });
    assert.equal(res.success, false);
    assert.deepEqual(cfg.approvedTools, []);
  });
});

describe("the shipped write path actually forwards the arguments", () => {
  it("preload forwards args to the IPC handler", () => {
    assert.match(
      src("preload.js"),
      /saveApprovedTool:\s*\(toolName,\s*toolArgs\)\s*=>\s*ipcRenderer\.invoke\("save-approved-tool",\s*toolName,\s*toolArgs\)/,
    );
  });

  it("the IPC handler passes them into addApprovedTool", () => {
    assert.match(src("ipc/email-handlers.js"), /addApprovedTool\(cfg,\s*toolName,\s*[^,]+,\s*toolArgs\)/);
  });

  it("the renderer sends the args it rendered in the modal", () => {
    assert.match(src("renderer/js/connect-tail.js"), /saveApprovedTool\(toolName,\s*args\)/);
  });

  it("the relay gate ignores bare entries for argument-scoped tools", () => {
    const relay = src("chatroom/relay-init-wiring.js");
    assert.match(relay, /_bareStillValid\s*=\s*!_isScopeRequiredTool\(toolName\)/);
    assert.match(relay, /if \(_bareStillValid \|\| _approved\.includes\(_trustScopeKey\(toolName, args\)\)\)/);
  });
});
