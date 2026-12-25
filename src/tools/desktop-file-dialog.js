"use strict";
/**
 * desktop-file-dialog.js — OS file dialog (NSOpenPanel / NSSavePanel) probe + SAFE cancel + FILL
 * ─────────────────────────────────────────────────────────────────────────────────────
 * Closes the cross-lane gap: the browser lane (CDP) CANNOT touch a native OS dialog.
 * When a site opens a real NSOpenPanel (a non-scriptable upload widget, drag-onto-page,
 * webview picker), the browser automation stalls: CDP commands stop advancing and the
 * dialog sits frontmost blocking every later click.
 *
 * The engine already existed — src/tools/os-dialog-guard.js — with zero production
 * callers (only its own unit test). This module is the production wiring: it supplies
 * the CJK-safe osascript runner (script goes to a temp FILE, never argv) and exposes
 * three never-throw entry points.
 *
 * SAFE DEFAULT = cancel only. What the agent may always do is:
 *   1. probe   → is a native file dialog blocking the screen right now?
 *   2. cancel  → dismiss it safely, then re-plan (e.g. call web_upload which uses
 *                DOM.setFileInputFiles and never needs the OS dialog at all).
 *
 * [2026-12-25 GAP-A] 3. fill → type an EXPLICIT absolute path into the panel and accept it
 * (⌘⇧G → ⌘A → path → ⏎ → ⏎). Before this, uploads through a real native panel were
 * impossible end-to-end: the only available action was cancel. Fill is consent-safe because
 * the caller must pass the absolute path explicitly (action='fill', path=…) — that argument
 * IS the decision; probe/cancel still never type anything.
 *
 * L1 never throws · L2 macOS-gated (DI runOsa overrides for tests) · L3 structured result
 * L4 no shell interpolation — execFile + temp file · L5 DI (runOsa injectable)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const guard = require("./os-dialog-guard");

const OSA_TIMEOUT_MS = 6000;

/**
 * Run an AppleScript through osascript as a FILE (CJK-safe — never argv).
 * @param {string} source AppleScript source
 * @returns {Promise<{success:boolean, stdout?:string, message?:string}>}
 */
function runOsaScriptFile(source) {
  return new Promise((resolve) => {
    let tmp = null;
    try {
      tmp = path.join(os.tmpdir(), `yoy-filedlg-${process.pid}-${Date.now()}.applescript`);
      fs.writeFileSync(tmp, String(source || ""), "utf8");
    } catch (e) {
      return resolve({ success: false, message: String((e && e.message) || e) });
    }
    execFile("osascript", [tmp], { timeout: OSA_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      try {
        fs.unlinkSync(tmp);
      } catch (_) {
        // temp cleanup is best-effort — never fail the call over it
        tmp = null;
      }
      if (err) {
        return resolve({
          success: false,
          message: String(stderr || err.message || "osascript failed"),
        });
      }
      resolve({ success: true, stdout: String(stdout || "") });
    });
  });
}

function _resolveRunner(opts) {
  const options = opts || {};
  if (typeof options.runOsa === "function") return { runOsa: options.runOsa, injected: true };
  if (process.platform !== "darwin") {
    return {
      error: "native file dialog guard is macOS-only — this host is " + process.platform,
    };
  }
  return { runOsa: runOsaScriptFile, injected: false };
}

/**
 * Is a native OS file dialog frontmost right now? Read-only.
 * @param {{runOsa?:function(string):Promise<{success:boolean,stdout?:string,message?:string}>}} [opts]
 * @returns {Promise<{success:boolean, dialogOpen?:boolean, action?:string, dialogType?:string, title?:string, error?:string}>}
 */
async function probeNativeFileDialog(opts) {
  const r = _resolveRunner(opts);
  if (r.error) return { success: false, error: r.error };
  try {
    const probe = await r.runOsa(guard.buildFileDialogProbeScript());
    if (!probe || probe.success === false) {
      return {
        success: false,
        error: "osascript probe failed: " + String((probe && probe.message) || "unknown"),
      };
    }
    const p = guard.parseFileDialogProbe(probe.message || probe.stdout || "");
    return {
      success: true,
      dialogOpen: p.action === "found",
      action: p.action,
      dialogType: p.dialogType,
      title: p.title,
    };
  } catch (e) {
    return { success: false, error: String((e && e.message) || e) };
  }
}

/**
 * Safely dismiss (CANCEL only) a native OS file dialog. Never throws.
 * @param {{runOsa?:function(string):Promise<{success:boolean,stdout?:string,message?:string}>}} [opts]
 * @returns {Promise<{success:boolean, action?:string, dialogType?:string, title?:string, error?:string}>}
 */
async function dismissNativeFileDialog(opts) {
  const r = _resolveRunner(opts);
  if (r.error) return { success: false, error: r.error };
  try {
    const out = await guard.tryDismissFileDialog(r.runOsa);
    const ok = out.action === "cancelled" || out.action === "none";
    return {
      success: ok,
      error: ok ? undefined : "could not confirm the dialog state — osascript probe/cancel failed",
      action: out.action,
      dialogType: out.dialogType,
      title: out.title,
      note:
        out.action === "none"
          ? "no native file dialog was open — nothing to dismiss"
          : out.action === "cancelled"
            ? "dialog cancelled — the page is usable again; use web_upload to attach files without the OS dialog"
            : undefined,
    };
  } catch (e) {
    return { success: false, error: String((e && e.message) || e) };
  }
}

/**
 * Type an EXPLICIT absolute path into the open native file dialog and accept it.
 * Sequence: ⌘⇧G (Go-to-folder) → ⌘A → path → ⏎ (resolves the path) → ⏎ (accepts the panel).
 * Verified by re-probing afterwards: the panel must be gone.
 * Never throws.
 * @param {string} filePath absolute path the caller decided to attach
 * @param {{runOsa?:function(string):Promise<{success:boolean,stdout?:string,message?:string}>}} [opts]
 * @returns {Promise<{success:boolean, action?:string, dialogType?:string, title?:string, path?:string, dialogClosed?:boolean, error?:string, note?:string}>}
 */
async function fillNativeFileDialog(filePath, opts) {
  const r = _resolveRunner(opts);
  if (r.error) return { success: false, error: r.error };
  const target = String(filePath || "").trim();
  if (!target) {
    return {
      success: false,
      error: "path is required — pass the absolute path of the file to attach (action='fill', path='/abs/file.pdf')",
    };
  }
  if (!path.isAbsolute(target)) {
    return { success: false, error: "path must be absolute: " + target };
  }
  if (!r.injected) {
    // Real run: never type a path that is not on disk — a typo would silently fail the upload.
    let exists = false;
    try {
      exists = fs.existsSync(target);
    } catch (existErr) {
      return {
        success: false,
        error: "could not check the path: " + String((existErr && existErr.message) || existErr),
      };
    }
    if (!exists) return { success: false, error: "file not found: " + target };
  }
  try {
    const probe = await r.runOsa(guard.buildFileDialogProbeScript());
    if (!probe || probe.success === false) {
      return {
        success: false,
        error: "osascript probe failed: " + String((probe && probe.message) || "unknown"),
      };
    }
    const p = guard.parseFileDialogProbe(probe.message || probe.stdout || "");
    if (p.action === "none") {
      return {
        success: false,
        error: "no native file dialog is open — nothing to fill",
        note: "if the page has a hidden <input type=file>, use web_upload instead — it never needs the OS dialog",
      };
    }
    if (p.action !== "found") {
      return { success: false, error: "could not confirm the dialog state — osascript probe returned unknown" };
    }
    const fill = await r.runOsa(guard.buildFileDialogFillScript(target));
    if (!fill || fill.success === false) {
      return {
        success: false,
        error: "osascript fill failed: " + String((fill && fill.message) || "unknown"),
        dialogType: p.dialogType,
      };
    }
    const f = guard.parseFileDialogFill(fill.message || fill.stdout || "");
    let closed = false;
    const after = await r.runOsa(guard.buildFileDialogProbeScript());
    if (after && after.success !== false) {
      const ap = guard.parseFileDialogProbe(after.message || after.stdout || "");
      closed = ap.action === "none";
    }
    const ok = f.action === "filled" && closed;
    return {
      success: ok,
      action: f.action,
      dialogType: f.dialogType || p.dialogType,
      title: f.title || p.title,
      path: target,
      dialogClosed: closed,
      error: ok
        ? undefined
        : f.action !== "filled"
          ? "the path was not accepted by the dialog"
          : "the dialog is still open after typing the path — a save panel may still be waiting for a filename",
      note: ok ? "path accepted — the native file panel closed; the page can continue" : undefined,
    };
  } catch (e) {
    return { success: false, error: String((e && e.message) || e) };
  }
}

module.exports = {
  OSA_TIMEOUT_MS,
  runOsaScriptFile,
  probeNativeFileDialog,
  dismissNativeFileDialog,
  fillNativeFileDialog,
};
