"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("file_dialog wiring (native OS file dialog probe + safe cancel)", () => {
  it("defines the tool in tool-defs-desktop.js and exports it", () => {
    const src = read("src/runtime/sdk/tool-defs-desktop.js");
    expect(src).toMatch(/const fileDialog = \{/);
    expect(src).toMatch(/execTool\("file_dialog"/);
    expect(src).toMatch(/\n  fileDialog,\n/);
  });

  it("registers the tool in tool-groups.js", () => {
    const src = read("src/runtime/sdk/tools/tool-groups.js");
    expect(src).toMatch(/\n  fileDialog,\n/);
    expect(src).toMatch(/file_dialog: fileDialog,/);
  });

  it("registers the tool in BOTH tool-tables-tier.js tables", () => {
    const src = read("src/runtime/sdk/tools/tool-tables-tier.js");
    expect(src).toMatch(/\n  fileDialog,\n/);
    const hits = src.split("file_dialog: fileDialog,").length - 1;
    expect(hits).toBeGreaterThanOrEqual(2);
  });

  it("allow-lists and dispatches the tool in tool-executor.js", () => {
    const src = read("src/tool-executor.js");
    const hits = src.split('"file_dialog",').length - 1;
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/case "file_dialog":/);
  });

  it("has a handler case and a single owner method", () => {
    const src = read("src/tool-handlers/executor-desktop-core-family.js");
    expect(src).toMatch(/case "file_dialog":/);
    expect(src).toMatch(/prototype\._fileDialog = async function/);
  });

  it("classifies the tool as desktopAutomation in the prelude permission map", () => {
    const src = read("src/tool-handlers/executor-prelude-family.js");
    expect(src).toMatch(/file_dialog: "desktopAutomation",/);
  });

  it("exposes the handler module with a verifiable contract", () => {
    const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));
    expect(typeof mod.probeNativeFileDialog).toBe("function");
    expect(typeof mod.dismissNativeFileDialog).toBe("function");
    expect(typeof mod.runOsaScriptFile).toBe("function");
    expect(mod.OSA_TIMEOUT_MS).toBe(6000);
  });

  it("maps a found probe to dialogOpen:true (no osascript needed — runner injected)", async () => {
    const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));
    const res = await mod.probeNativeFileDialog({
      runOsa: async () => ({ success: true, stdout: "YOY_DIALOG_FOUND:open:Open" }),
    });
    expect(res.success).toBe(true);
    expect(res.dialogOpen).toBe(true);
    expect(res.dialogType).toBe("open");
  });

  it("reports dialogOpen:false when no dialog is open", async () => {
    const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));
    const res = await mod.probeNativeFileDialog({
      runOsa: async () => ({ success: true, stdout: "YOY_DIALOG_NONE" }),
    });
    expect(res.success).toBe(true);
    expect(res.dialogOpen).toBe(false);
  });

  it("never throws when the runner fails", async () => {
    const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));
    const res = await mod.dismissNativeFileDialog({
      runOsa: async () => ({ success: false, message: "boom" }),
    });
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/osascript|boom/i);
  });

  it("dismisses with cancel only — never types a path into the panel", async () => {
    const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));
    const seen = [];
    const res = await mod.dismissNativeFileDialog({
      runOsa: async (script) => {
        seen.push(script);
        return script.indexOf("click button") >= 0
          ? { success: true, stdout: "YOY_DIALOG_CANCELLED:open:Open" }
          : { success: true, stdout: "YOY_DIALOG_FOUND:open:Open" };
      },
    });
    expect(res.success).toBe(true);
    expect(res.action).toBe("cancelled");
    expect(seen.length).toBe(2);
    expect(seen[1]).toMatch(/click button "Cancel"/);
  });
});
