// @vitest-environment jsdom
// approval-modal-scoped-copy.test.js — "Always Allow" must not promise more than it keeps.
//
// ROW: OPS/code-review:approval-modal-path-scope (COPY half, Charles-verified @e5be36807)
//
// WHAT WAS WRONG — src/renderer/js/tool-approval-modal.js:222 shipped:
//   "This Session = approved until you restart  ·  Always = never asked again"
//
// For every argument-scoped family BOTH halves are per-argument:
//   Always  -> src/main/approval-memory.js:41 + src/shared/approval-scope-tools.js:150
//              read_file + {path:"/tmp/a.txt"} -> persisted key "read_file|/tmp/a.txt"
//   Session -> src/init-subsystems.js:461
//              ctx.sessionTrustedTools.add(_approvalTrustScopeKey(toolName, args))
//
// So approving path A does NOT stop path B from prompting — the sentence was a
// false promise. The user clicks "Always", is asked again on file #2, and reads
// that as a broken/stuck agent (the exact "wedged on a modal, probe can't see
// it" symptom this row exists for).
//
// WHAT THIS FILE PINS
//   (a) the scoped modal copy no longer says "never asked again" and states the
//       real scope (this exact path / command / URL / arguments)
//   (b) the same argument twice does NOT prompt again   (the grant really applies)
//   (c) a different argument DOES prompt again          (the grant really is scoped)
//   (d) non-scoped tools keep the original sentence     (no over-correction)
//   (e) the renderer's inline scope list cannot drift from the single owner
//       src/shared/approval-scope-tools.js

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const MODAL_PATH = path.join(ROOT, "src/renderer/js/tool-approval-modal.js");
const MODAL_SRC = fs.readFileSync(MODAL_PATH, "utf8");

const { addApprovedTool } = require(path.join(ROOT, "src/main/approval-memory.js"));
const {
  buildApprovalScopeKey,
  isScopeRequired,
  FILE_SCOPED_TOOLS,
  COMMAND_SCOPED_TOOLS,
  BROWSER_SCOPED_TOOLS,
} = require(path.join(ROOT, "src/shared/approval-scope-tools.js"));

// The renderer is a flat classic script (no require, no bundler), so the test
// evaluates the SHIPPED source in a sandbox with the one global it borrows from
// connect-tail.js (_ctEscape). Nothing is re-implemented here.
function loadModalApi() {
  const sandbox = {
    document,
    console,
    _ctEscape: (s) =>
      String(s == null ? "" : s).replace(
        /[&<>"']/g,
        (c) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[c],
      ),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(MODAL_SRC + "\n;globalThis.__api = { buildApprovalModal, _tamScopeKind };", sandbox);
  return sandbox.__api;
}

function copyText(toolName, args) {
  const { buildApprovalModal } = loadModalApi();
  const overlay = buildApprovalModal({ requestId: `req-${toolName}`, toolName, args });
  return overlay.textContent.replace(/\s+/g, " ").trim();
}

// The two-line gate composition from src/chatroom/relay-init-wiring.js:317-318,
// kept honest by src/tests/unit/approval-scope-tools-parity.test.js.
function gateApproves(approvedTools, toolName, args) {
  const bareStillValid = !isScopeRequired(toolName) && approvedTools.includes(toolName);
  return bareStillValid || approvedTools.includes(buildApprovalScopeKey(toolName, args));
}

const okSave = () => ({ success: true });
const mkCfg = () => ({ approvedTools: [] });

describe("(a) scoped modal copy speaks the truth", () => {
  it("read_file: no 'never asked again' promise, and it names the exact path", () => {
    const text = copyText("read_file", { path: "/tmp/a.txt" });
    expect(text.toLowerCase()).not.toContain("never asked again");
    expect(text.toLowerCase()).toContain("this exact");
  });

  it("shell_exec and open_url are honest too (same scoped families)", () => {
    for (const [tool, args] of [
      ["shell_exec", { command: "ls -la" }],
      ["open_url", { url: "https://a.com" }],
    ]) {
      expect(copyText(tool, args).toLowerCase()).not.toContain("never asked again");
    }
  });

  it("mcp_* tools (arbitrary args) are honest too", () => {
    expect(copyText("mcp_notion_get_page", { page_id: "x" }).toLowerCase()).not.toContain("never asked again");
  });
});

describe("(b)+(c) the written value matches what the modal promises", () => {
  it("approving path A persists 'read_file|<abs path>' and does not re-ask for A", () => {
    const cfg = mkCfg();
    const res = addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });

    expect(res.success).toBe(true);
    expect(cfg.approvedTools[0]).toBe("read_file|/tmp/a.txt");
    expect(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/a.txt" })).toBe(true);
  });

  it("...but a different path DOES ask again — so 'never asked again' was false", () => {
    const cfg = mkCfg();
    addApprovedTool(cfg, "read_file", okSave, { path: "/tmp/a.txt" });

    expect(gateApproves(cfg.approvedTools, "read_file", { path: "/tmp/b.txt" })).toBe(false);
  });
});

describe("(d) non-scoped tools keep the original sentence", () => {
  it("send_email still says 'never asked again' because that is literally true", () => {
    const text = copyText("send_email", { to: "a@b.c" });
    expect(text.toLowerCase()).toContain("never asked again");
  });
});

describe("(e) the renderer's inline list cannot drift from the single owner", () => {
  it("every scoped tool from src/shared/approval-scope-tools.js is recognised", () => {
    const { _tamScopeKind } = loadModalApi();
    for (const t of FILE_SCOPED_TOOLS) expect(_tamScopeKind(t), t).toBe("path");
    for (const t of COMMAND_SCOPED_TOOLS) expect(_tamScopeKind(t), t).toBe("command");
    for (const t of BROWSER_SCOPED_TOOLS) expect(_tamScopeKind(t), t).toBe("url");
    expect(_tamScopeKind("mcp_notion_get_page")).toBe("arguments");
  });

  it("non-scoped tools are not misclassified as scoped", () => {
    const { _tamScopeKind } = loadModalApi();
    for (const t of ["send_email", "take_screenshot", "clipboard_read", "desktop_automation"]) {
      expect(_tamScopeKind(t), t).toBeNull();
    }
  });
});
