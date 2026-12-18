// Failing-first pin for row security:always-allow-persist-scope-mismatch (2026-11-25).
//
// The write half (main/approval-memory.addApprovedTool) persists the SCOPED key from
// shared/approval-scope-tools for every argument-scoped family (file path, shell command,
// browser URL, mcp_*), and boot-migrations drops bare entries for those families. The main
// gate's permanent-trust check compared against the BARE tool name, so a saved "Always
// Allow" could never match: the user was re-prompted on every call (the silent stall class
// reported 2026-11-23 13:57 — one modal per file read).
//
// This pin has two halves:
//   1. behaviour: what the write produces is only matched by a scoped read;
//   2. wiring: the main-path check actually uses the shared owner (bare compare = bug).
const fs = require("fs");
const path = require("path");
const { isScopeRequired, buildApprovalScopeKey } = require("../../shared/approval-scope-tools");
const { addApprovedTool } = require("../../main/approval-memory");

describe("Always Allow: persisted scope is matched by the permanent-trust check", () => {
  test("scoped save + scoped read round-trips; a different argument stays untrusted", () => {
    const cfg = { approvedTools: [] };
    let persisted = null;
    const save = (next) => {
      persisted = JSON.parse(JSON.stringify(next));
      return { success: true };
    };

    const cases = [
      ["read_file", { path: "~/Documents/a.txt" }, { path: "~/.ssh/id_rsa" }],
      ["shell_exec", { command: "ls -la" }, { command: "rm -rf ~/x" }],
      ["open_url", { url: "https://example.com" }, { url: "https://evil.test" }],
      ["mcp_demo", { a: 1 }, { a: 2 }],
    ];

    for (const [tool, args, otherArgs] of cases) {
      const before = persisted ? persisted.approvedTools.slice() : [];
      cfg.approvedTools = before;
      const res = addApprovedTool(cfg, tool, save, args);
      expect(res.success).toBe(true);
      expect(isScopeRequired(tool)).toBe(true);

      // 1. the stored entry is the scoped key, never the bare name
      expect(persisted.approvedTools).toContain(buildApprovalScopeKey(tool, args));
      expect(persisted.approvedTools).not.toContain(tool);

      // 2. the fixed check rule matches it …
      expect(persisted.approvedTools).toContain(buildApprovalScopeKey(tool, args));
      // … while the old bare compare could not (this is the defect)
      expect(persisted.approvedTools.includes(tool)).toBe(false);
      // 3. a different argument is still refused — #4551/#4553/#4555 stay closed
      expect(persisted.approvedTools).not.toContain(buildApprovalScopeKey(tool, otherArgs));
    }
  });

  test("main-path permanent check builds the scope key with the shared owner", () => {
    // [re-pin 2026-12-18, port of window #1109] init-subsystems.js touched: only the lessons-index prewarm was
    // added (_armLessonsIndexPrewarm, in the memory-init block). _approvalMemoryCheck .. _securityAutoApprove is
    // not in that hunk - the scoped-key wiring below is unchanged (deliberate re-anchor, guard-drift).
    const src = fs.readFileSync(path.join(__dirname, "../../init-subsystems.js"), "utf8");
    const start = src.indexOf("async function _approvalMemoryCheck");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf("function _securityAutoApprove", start));
    expect(body).toMatch(/isScopeRequired\(toolName\)\s*\?\s*buildApprovalScopeKey\(toolName,\s*args\)/);
    expect(body).toMatch(/approved\.includes\(trustKey\)/);
    // the bare-name compare must not survive as the permanent-trust decision
    expect(body).not.toMatch(/approved\.includes\(toolName\)/);
  });
});
