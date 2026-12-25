/**
 * os-dialog-guard.js — P1 OS file dialog (open/save) handler (U3 φ5)
 * ─────────────────────────────────────────────────────────────────────
 * mac implementation: AppleScript probe for NSOpenPanel/NSSavePanel
 * (a11y subrole/code identifiers), then SAFE DEFAULT = cancel.
 * Rationale (U3 §4): opening/saving files touches the user's filesystem —
 * auto-typing paths is a filesystem write decision; cancel is the only
 * universally safe default.
 *
 * [2026-12-25 GAP-A] FILL added behind explicit action='fill' + explicit path.
 * A site that opens a real NSOpenPanel (non-scriptable upload widget, drag-onto-page,
 * webview picker) could previously only be CANCELLED — nobody ever typed a path into
 * the panel, so uploads through a native panel were impossible end-to-end.
 * fill = ⌘⇧G (Go-to-folder sheet) → ⌘A → path → ⏎ (resolve) → ⏎ (confirm).
 * Why this is still consent-safe: the caller supplies the absolute path explicitly
 * (action='fill', path=…) — that argument IS the decision. Bare probe/cancel keep
 * their never-type-a-path guarantee.
 *
 * Same discipline as mac-modal-guard/win-modal-guard: pure builders/parsers,
 * runner-agnostic DI, never throws. Scripts transferred to osascript as
 * FILES (CJK-safe), never argv.
 */

/** a11y identifiers for file panels (NSOpenPanel/NSSavePanel expose these). */
const PANEL_IDENTIFIERS = ["NSOpenPanel", "NSSavePanel"];

/**
 * Escape a value for safe embedding inside an AppleScript string literal.
 * Control characters are collapsed to spaces so a path can never break the script.
 * @param {string} value
 * @returns {string}
 */
function escapeAppleScriptString(value) {
  return String(value == null ? "" : value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

/**
 * Read-only probe: is the frontmost process showing an OS file dialog?
 * Output protocol: YOY_DIALOG_NONE | YOY_DIALOG_FOUND:<type>:<clean-name>
 * @returns {string} AppleScript source
 */
function buildFileDialogProbeScript() {
  return [
    'tell application "System Events"',
    "  set fps to (first process whose frontmost is true)",
    "  tell fps",
    '    if (count of windows) < 1 then return "YOY_DIALOG_NONE"',
    "    set w to window 1",
    '    set wRole to "AXWindow"',
    "    try",
    '      set wRole to value of attribute "AXRole" of w',
    "    end try",
    '    if wRole is not "AXDialog" and wRole is not "AXSheet" then return "YOY_DIALOG_NONE"',
    '    set wSub to ""',
    "    try",
    '      set wSub to (value of attribute "AXSubrole" of w) as text',
    "    end try",
    '    set wName to ""',
    "    try",
    "      set wName to (name of w) as text",
    "    end try",
    '    set dType to "unknown"',
    '    if wSub contains "NSOpenPanel" or wName contains "Open" then',
    '      set dType to "open"',
    '    else if wSub contains "NSSavePanel" or wName contains "Save" then',
    '      set dType to "save"',
    "    end if",
    '    if dType is "unknown" then return "YOY_DIALOG_NONE"',
    '    set AppleScript\'s text item delimiters to ":"',
    "    set parts to text items of wName",
    '    set AppleScript\'s text item delimiters to " "',
    '    return "YOY_DIALOG_FOUND:" & dType & ":" & (parts as text)',
    "  end tell",
    "end tell",
  ].join("\n");
}

/**
 * Cancel script: presses the Cancel button of a file dialog.
 * Re-verify dialog role first (race guard). Output:
 * YOY_DIALOG_CANCELLED:<type>:<name> | YOY_DIALOG_FAIL:<type>:<name> | YOY_DIALOG_NONE
 * @returns {string} AppleScript source
 */
function buildFileDialogCancelScript() {
  return [
    'tell application "System Events"',
    "  set fps to (first process whose frontmost is true)",
    "  tell fps",
    '    if (count of windows) < 1 then return "YOY_DIALOG_NONE"',
    "    set w to window 1",
    '    set wRole to "AXWindow"',
    "    try",
    '      set wRole to value of attribute "AXRole" of w',
    "    end try",
    '    if wRole is not "AXDialog" and wRole is not "AXSheet" then return "YOY_DIALOG_NONE"',
    '    set wName to ""',
    "    try",
    "      set wName to (name of w) as text",
    "    end try",
    '    set AppleScript\'s text item delimiters to ":"',
    "    set parts to text items of wName",
    '    set AppleScript\'s text item delimiters to " "',
    "    set wName to parts as text",
    '    set dType to "unknown"',
    '    if wName contains "Open" then set dType to "open"',
    '    else if wName contains "Save" then set dType to "save"',
    "    try",
    '      click button "Cancel" of w',
    '      return "YOY_DIALOG_CANCELLED:" & dType & ":" & wName',
    "    end try",
    '    return "YOY_DIALOG_FAIL:" & dType & ":" & wName',
    "  end tell",
    "end tell",
  ].join("\n");
}

/**
 * Fill script: type an absolute path into the open panel and confirm it.
 * ⌘⇧G opens the Go-to-folder sheet, ⌘A clears it, the path is typed, ⏎ resolves
 * it (the file becomes the selection), a second ⏎ accepts the panel.
 * Never runs unless the caller passed an explicit path (action='fill').
 * Output: YOY_DIALOG_FILLED:<type>:<name> | YOY_DIALOG_FAIL:<type>:<name> | YOY_DIALOG_NONE
 * @param {string} filePath absolute path to type into the panel
 * @returns {string} AppleScript source
 */
function buildFileDialogFillScript(filePath) {
  const safe = escapeAppleScriptString(filePath);
  return [
    'tell application "System Events"',
    "  set fps to (first process whose frontmost is true)",
    "  tell fps",
    '    if (count of windows) < 1 then return "YOY_DIALOG_NONE"',
    "    set w to window 1",
    '    set wRole to "AXWindow"',
    "    try",
    '      set wRole to value of attribute "AXRole" of w',
    "    end try",
    '    if wRole is not "AXDialog" and wRole is not "AXSheet" then return "YOY_DIALOG_NONE"',
    '    set wName to ""',
    "    try",
    "      set wName to (name of w) as text",
    "    end try",
    '    set dType to "unknown"',
    '    if wName contains "Save" then',
    '      set dType to "save"',
    '    else if wName contains "Open" then',
    '      set dType to "open"',
    "    end if",
    '    if dType is "unknown" then return "YOY_DIALOG_NONE"',
    '    set AppleScript\'s text item delimiters to ":"',
    "    set parts to text items of wName",
    '    set AppleScript\'s text item delimiters to " "',
    "    set wName to parts as text",
    "    try",
    '      keystroke "g" using {command down, shift down}',
    "      delay 0.45",
    '      keystroke "a" using {command down}',
    "      delay 0.1",
    '      keystroke "' + safe + '"',
    "      delay 0.35",
    "      key code 36",
    "      delay 0.5",
    "      key code 36",
    "      delay 0.35",
    "    on error errMsg number errNum",
    '      return "YOY_DIALOG_FAIL:" & dType & ":" & wName',
    "    end try",
    '    return "YOY_DIALOG_FILLED:" & dType & ":" & wName',
    "  end tell",
    "end tell",
  ].join("\n");
}

/**
 * Parse probe outcome.
 * @returns {{action:'none'|'found'|'unknown', dialogType:'', title:string}}
 */
function parseFileDialogProbe(stdout) {
  const out = String(stdout || "").trim();
  if (out.indexOf("YOY_DIALOG_NONE") === 0) return { action: "none", dialogType: "", title: "" };
  const prefix = "YOY_DIALOG_FOUND:";
  if (out.indexOf(prefix) === 0) {
    const rest = out.slice(prefix.length);
    const sep = rest.indexOf(":");
    return {
      action: "found",
      dialogType: sep >= 0 ? rest.slice(0, sep) : "unknown",
      title: sep >= 0 ? rest.slice(sep + 1) : rest,
    };
  }
  return { action: "unknown", dialogType: "", title: "" };
}

/**
 * Parse cancel outcome.
 * @returns {{action:'none'|'cancelled'|'fail'|'unknown', dialogType:string, title:string}}
 */
function parseFileDialogCancel(stdout) {
  const out = String(stdout || "").trim();
  if (out.indexOf("YOY_DIALOG_NONE") === 0) return { action: "none", dialogType: "", title: "" };
  for (const kind of ["CANCELLED", "FAIL"]) {
    const prefix = "YOY_DIALOG_" + kind + ":";
    if (out.indexOf(prefix) === 0) {
      const rest = out.slice(prefix.length);
      const sep = rest.indexOf(":");
      return {
        action: kind === "CANCELLED" ? "cancelled" : "fail",
        dialogType: sep >= 0 ? rest.slice(0, sep) : "unknown",
        title: sep >= 0 ? rest.slice(sep + 1) : rest,
      };
    }
  }
  return { action: "unknown", dialogType: "", title: "" };
}

/**
 * Parse fill outcome.
 * @returns {{action:'none'|'filled'|'fail'|'unknown', dialogType:string, title:string}}
 */
function parseFileDialogFill(stdout) {
  const out = String(stdout || "").trim();
  if (out.indexOf("YOY_DIALOG_NONE") === 0) return { action: "none", dialogType: "", title: "" };
  for (const kind of ["FILLED", "FAIL"]) {
    const prefix = "YOY_DIALOG_" + kind + ":";
    if (out.indexOf(prefix) === 0) {
      const rest = out.slice(prefix.length);
      const sep = rest.indexOf(":");
      return {
        action: kind === "FILLED" ? "filled" : "fail",
        dialogType: sep >= 0 ? rest.slice(0, sep) : "unknown",
        title: sep >= 0 ? rest.slice(sep + 1) : rest,
      };
    }
  }
  return { action: "unknown", dialogType: "", title: "" };
}

/**
 * Best-effort safe-dismiss (cancel) of an OS file dialog.
 * SAFE DEFAULT = cancel only. Never throws.
 * @param {function(string): Promise<{success:boolean, stdout?:string, message?:string}>} runOsa
 * @returns {Promise<{action:'none'|'cancelled'|'fail'|'unknown', dialogType:string, title:string}>}
 */
async function tryDismissFileDialog(runOsa) {
  try {
    const probe = await runOsa(buildFileDialogProbeScript());
    if (!probe || probe.success === false) return { action: "unknown", dialogType: "", title: "" };
    const p = parseFileDialogProbe(probe.message || probe.stdout || "");
    if (p.action === "none") return { action: "none", dialogType: "", title: "" };
    if (p.action === "unknown") return { action: "unknown", dialogType: "", title: "" };
    const cancel = await runOsa(buildFileDialogCancelScript());
    if (!cancel || cancel.success === false) return { action: "unknown", dialogType: p.dialogType, title: p.title };
    const c = parseFileDialogCancel(cancel.message || cancel.stdout || "");
    return c.action === "unknown" ? { action: "unknown", dialogType: p.dialogType, title: p.title } : c;
  } catch (_) {
    return { action: "unknown", dialogType: "", title: "" };
  }
}

module.exports = {
  PANEL_IDENTIFIERS,
  escapeAppleScriptString,
  buildFileDialogProbeScript,
  buildFileDialogCancelScript,
  buildFileDialogFillScript,
  parseFileDialogProbe,
  parseFileDialogCancel,
  parseFileDialogFill,
  tryDismissFileDialog,
};
