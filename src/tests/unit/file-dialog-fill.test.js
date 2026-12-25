"use strict";
/**
 * file-dialog-fill.test.js — GAP-A: file_dialog action='fill'
 * A site that opens a REAL native panel (NSOpenPanel) can now be completed:
 * ⌘⇧G → ⌘A → absolute path → ⏎ (resolve) → ⏎ (accept).
 * Consent model: the caller must pass the path explicitly; probe/cancel still never type.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const guard = require(path.join(ROOT, "src/tools/os-dialog-guard.js"));
const mod = require(path.join(ROOT, "src/tools/desktop-file-dialog.js"));

describe("file_dialog fill — builder + parser (os-dialog-guard)", () => {
  it("exposes the fill builder and parser", () => {
    expect(typeof guard.buildFileDialogFillScript).toBe("function");
    expect(typeof guard.parseFileDialogFill).toBe("function");
    expect(typeof guard.escapeAppleScriptString).toBe("function");
  });

  it("builds a Go-to-folder script (⌘⇧G → ⌘A → path → ⏎ → ⏎)", () => {
    const s = guard.buildFileDialogFillScript("/Users/x/Desktop/permit.pdf");
    expect(s).toMatch(/keystroke "g" using \{command down, shift down\}/);
    expect(s).toMatch(/keystroke "a" using \{command down\}/);
    expect(s).toMatch(/keystroke "\/Users\/x\/Desktop\/permit\.pdf"/);
    expect(s.split("key code 36").length - 1).toBe(2);
    expect(s).toMatch(/YOY_DIALOG_FILLED:/);
  });

  it("escapes quotes and backslashes so a path cannot break the script", () => {
    const s = guard.buildFileDialogFillScript('/tmp/a"b\\c.pdf');
    expect(s).toMatch(/\/tmp\/a\\"b\\\\c\.pdf/);
  });

  it("collapses newlines in a path (cannot inject script lines)", () => {
    const out = guard.escapeAppleScriptString('/tmp/a\nreturn "YOY_DIALOG_FILLED:x:y"');
    expect(out).not.toMatch(/\n/);
    expect(out).toMatch(/\/tmp\/a return/);
  });

  it("parses FILLED / FAIL / NONE protocols", () => {
    expect(guard.parseFileDialogFill("YOY_DIALOG_FILLED:open:Open").action).toBe("filled");
    expect(guard.parseFileDialogFill("YOY_DIALOG_FAIL:save:Save").action).toBe("fail");
    expect(guard.parseFileDialogFill("YOY_DIALOG_NONE").action).toBe("none");
    expect(guard.parseFileDialogFill("garbage").action).toBe("unknown");
  });
});

describe("fillNativeFileDialog — behaviour", () => {
  it("is exported and validates the path argument", async () => {
    expect(typeof mod.fillNativeFileDialog).toBe("function");
    const res = await mod.fillNativeFileDialog("", {
      runOsa: async () => ({ success: true, stdout: "YOY_DIALOG_NONE" }),
    });
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/path is required/i);
  });

  it("rejects a relative path", async () => {
    const res = await mod.fillNativeFileDialog("permit.pdf", {
      runOsa: async () => ({ success: true, stdout: "YOY_DIALOG_NONE" }),
    });
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/absolute/i);
  });

  it("fills + confirms: probe(found) → fill(filled) → probe(none)", async () => {
    const seen = [];
    let n = 0;
    const res = await mod.fillNativeFileDialog("/tmp/permit.pdf", {
      runOsa: async (script) => {
        seen.push(script);
        n += 1;
        if (n === 1) return { success: true, stdout: "YOY_DIALOG_FOUND:open:Open" };
        if (n === 2) return { success: true, stdout: "YOY_DIALOG_FILLED:open:Open" };
        return { success: true, stdout: "YOY_DIALOG_NONE" };
      },
    });
    expect(res.success).toBe(true);
    expect(res.action).toBe("filled");
    expect(res.dialogClosed).toBe(true);
    expect(res.path).toBe("/tmp/permit.pdf");
    expect(seen.length).toBe(3);
    expect(seen[1]).toMatch(/keystroke "\/tmp\/permit\.pdf"/);
  });

  it("reports no-dialog with a web_upload hint instead of failing silently", async () => {
    const res = await mod.fillNativeFileDialog("/tmp/permit.pdf", {
      runOsa: async () => ({ success: true, stdout: "YOY_DIALOG_NONE" }),
    });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no native file dialog is open/i);
    expect(String(res.note)).toMatch(/web_upload/);
  });

  it("fails when the panel is still open after typing (dialog not accepted)", async () => {
    let n = 0;
    const res = await mod.fillNativeFileDialog("/tmp/permit.pdf", {
      runOsa: async () => {
        n += 1;
        if (n === 1) return { success: true, stdout: "YOY_DIALOG_FOUND:open:Open" };
        if (n === 2) return { success: true, stdout: "YOY_DIALOG_FILLED:open:Open" };
        return { success: true, stdout: "YOY_DIALOG_FOUND:open:Open" };
      },
    });
    expect(res.success).toBe(false);
    expect(res.dialogClosed).toBe(false);
    expect(String(res.error)).toMatch(/still open/i);
  });

  it("never throws when the runner fails", async () => {
    const res = await mod.fillNativeFileDialog("/tmp/permit.pdf", {
      runOsa: async () => ({ success: false, message: "boom" }),
    });
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/osascript|boom/i);
  });
});

describe("file_dialog fill — production wiring", () => {
  it("dispatches action='fill' through the single-owner handler", () => {
    const src = read("src/tool-handlers/executor-desktop-core-family.js");
    expect(src).toMatch(/action === "fill"/);
    expect(src).toMatch(/fillNativeFileDialog/);
    expect(src).toMatch(/use 'probe', 'cancel' or 'fill'/);
  });

  it("documents action='fill' and the path param in the tool definition", () => {
    const src = read("src/runtime/sdk/tool-defs-desktop.js");
    expect(src).toMatch(/action='fill' TYPES your absolute path/);
    expect(src).toMatch(/Absolute path of the file to attach — required when action='fill'/);
    expect(src).not.toMatch(/cancel only — it never types a path into the panel/);
  });

  it("keeps probe/cancel path-free (fill is opt-in only)", () => {
    const src = read("src/tools/desktop-file-dialog.js");
    const cancel = src.slice(
      src.indexOf("async function dismissNativeFileDialog"),
      src.indexOf("async function fillNativeFileDialog"),
    );
    expect(cancel).not.toMatch(/buildFileDialogFillScript/);
  });
});
