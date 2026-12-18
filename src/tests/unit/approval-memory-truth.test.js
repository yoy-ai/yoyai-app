// approval-memory-truth.test.js — "Always allow" must not lie when the write fails.
//
// WHY (code review, 2026-11-23 10:35). The save-approved-tool handler pushed the tool, called saveConfig, discarded the
// result and returned {success:true}. saveConfig reports {success:false} on a read-only data dir / locked keyring / full
// disk, so the user was told the tool was trusted while nothing reached the disk — and the next turn asked again. This is
// the same silent-failure family as the read-only data dir (#4435): the app keeps working, the user's choice does not.
//
// RED on parent: src/main/approval-memory.js does not exist there, so the module cannot load (0 tests run).

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { addApprovedTool, removeApprovedTool } = require("../../main/approval-memory.js");

describe("approval memory — the answer must match the disk", () => {
  it("reports success and persists when the write lands", () => {
    const cfg = { approvedTools: [] };
    let written = null;
    const res = addApprovedTool(cfg, "email_send", (next) => {
      written = next;
      return { success: true };
    });
    expect(res.success).toBe(true);
    expect(res.approvedTools).toEqual(["email_send"]);
    expect(written.approvedTools).toEqual(["email_send"]);
  });

  it("reports FAILURE and does not claim the trust when the write fails", () => {
    const cfg = { approvedTools: ["existing"] };
    const res = addApprovedTool(cfg, "email_send", () => ({ success: false, error: "EACCES: read-only" }));
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/read-only/);
    // the in-memory state must not pretend the tool is trusted
    expect(cfg.approvedTools).toEqual(["existing"]);
  });

  it("treats a missing save function as failure, never as success", () => {
    const cfg = { approvedTools: [] };
    const res = addApprovedTool(cfg, "email_send", undefined);
    expect(res.success).toBe(false);
    expect(cfg.approvedTools).toEqual([]);
  });

  it("rejects a non-string / empty tool name instead of storing junk", () => {
    const cfg = { approvedTools: [] };
    for (const bad of [null, undefined, "", "   ", 42, "x".repeat(200)]) {
      expect(addApprovedTool(cfg, bad, () => ({ success: true })).success).toBe(false);
    }
    expect(cfg.approvedTools).toEqual([]);
  });

  it("revoking has the same honesty: a failed write is not a revoke", () => {
    const cfg = { approvedTools: ["email_send", "browser_nav"] };
    const res = removeApprovedTool(cfg, "email_send", () => ({ success: false, error: "disk full" }));
    expect(res.success).toBe(false);
    expect(cfg.approvedTools).toEqual(["email_send", "browser_nav"]);
  });

  it("revoking succeeds when the write lands", () => {
    const cfg = { approvedTools: ["email_send", "browser_nav"] };
    const res = removeApprovedTool(cfg, "email_send", () => ({ success: true }));
    expect(res.success).toBe(true);
    expect(cfg.approvedTools).toEqual(["browser_nav"]);
  });
});
