// approval-memory.js — the write half of "Always allow", with an honest answer.
//
// WHY (found by code review 2026-11-23 10:30, Boss: "搵到啲真正嘅問題… instead of 畀啲 user 感受到"):
// The IPC handlers in email-handlers.js did this:
//     cfg.approvedTools.push(toolName);
//     saveConfig(cfg);
//     return { success: true, approvedTools: cfg.approvedTools };
// saveConfig returns { success:false, error } when the write fails (read-only dir, locked keyring, full disk) — and the
// return value was thrown away. So on a machine that cannot write its config the user clicks "Always allow", the dialog
// says it worked, and the very next turn asks again (or the trust is gone after restart). That is the same silent-failure
// family as the read-only data dir, and the user cannot tell it apart from "the app forgot my choice".
//
// This module owns the decision so it can be unit-tested with a save() that fails, and so the answer to the user is the
// truth: success means it is on disk.
"use strict";

function _validName(toolName) {
  return typeof toolName === "string" && toolName.trim().length > 0 && toolName.length <= 120;
}

/**
 * Add a permanent approval.
 * @returns {{success:boolean, approvedTools?:string[], error?:string}}
 */
const { isScopeRequired, buildApprovalScopeKey } = require("../shared/approval-scope-tools");

/**
 * Add a permanent approval.
 *
 * @param args the tool-call arguments the user was actually shown. For an
 *   argument-scoped tool (shell/file/browser/mcp) the persisted entry is the
 *   SCOPED key, not the bare name — "Always Allow" on `ls -la` must not
 *   authorise `rm -rf ~/x` forever (#4563). Callers that predate this argument
 *   keep the old bare-name behaviour for tools that have no argument scope.
 * @returns {{success:boolean, approvedTools?:string[], error?:string}}
 */
function addApprovedTool(cfg, toolName, save, args) {
  if (!_validName(toolName)) {
    return { success: false, error: "invalid tool name" };
  }
  const key = isScopeRequired(toolName) ? buildApprovalScopeKey(toolName, args) : toolName;
  const before = Array.isArray(cfg.approvedTools) ? cfg.approvedTools.slice() : [];
  const list = before.slice();
  if (!list.includes(key)) list.push(key);
  const next = Object.assign({}, cfg, { approvedTools: list });

  const res = typeof save === "function" ? save(next) : { success: false, error: "no save function" };
  if (!res || res.success !== true) {
    // Deliberately do NOT mutate the caller's cfg: a rejected write must not leave the in-memory state claiming a trust
    // that the disk does not have.
    return { success: false, error: (res && res.error) || "config write failed", approvedTools: before };
  }
  cfg.approvedTools = list;
  return { success: true, approvedTools: list };
}

/** Remove a permanent approval, same honesty. */
function removeApprovedTool(cfg, toolName, save) {
  if (!_validName(toolName)) return { success: false, error: "invalid tool name" };
  const before = Array.isArray(cfg.approvedTools) ? cfg.approvedTools.slice() : [];
  const list = before.filter((t) => t !== toolName);
  const next = Object.assign({}, cfg, { approvedTools: list });

  const res = typeof save === "function" ? save(next) : { success: false, error: "no save function" };
  if (!res || res.success !== true) {
    return { success: false, error: (res && res.error) || "config write failed", approvedTools: before };
  }
  cfg.approvedTools = list;
  return { success: true, approvedTools: list };
}

module.exports = { addApprovedTool, removeApprovedTool, _validName };
