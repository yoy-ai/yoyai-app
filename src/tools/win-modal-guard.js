/**
 * win-modal-guard.js — detect & gracefully close blocking modal dialogs (P0)
 * ─────────────────────────────────────────────────────────────────────────
 * Technique credit: uia-x dismiss_modal_overlay (MIT, Joe Doucette) — when a
 * click "succeeds" but verification sees no change, the usual culprit is a
 * modal dialog (save prompt / error box / print dialog) eating the input.
 * uia-x closes the enabled owned-popup of the target window.
 *
 * This Windows implementation is pure UI Automation (System.Windows.Automation
 * — already the a11y-bridge baseline), no Add-Type C# and single-quotes-only,
 * so it survives both PowerShell channels (_execPS cmdline embed + stdin
 * worker):
 *   1. FocusedElement — while a modal is up, focus IS the modal.
 *   2. IsModalProperty → is it really modal?
 *   3. WindowPattern.Close() — the same graceful path as the user clicking ✕
 *      (apps treat close as Cancel on prompts; no hard kill).
 *
 * SAFETY (non-negotiable): windows whose title matches the credential skip-list
 * are NEVER closed automatically — cancelling a login/credentials/vault dialog
 * behind the user's back is a security decision, not an automation one. Those
 * return YOY_MODAL_SKIP and the caller surfaces them to the user instead.
 *
 * PURE builders/parsers + one runner-agnostic helper. Never throws.
 */

// Titles we must never auto-close. Auto-closing a credentials prompt could
// cancel a user's in-flight login or dismiss a security decision.
// PS-side pattern uses .NET \uXXXX escapes (pure ASCII) so it is immune to
// _execPS command-line code-page mojibake; keep in sync with SKIP_TITLE_RE.
const SKIP_TITLE_RE =
  /credential|password|passwd|vault|登录|登入|密碼|密码|sign[ -]?in|log[ -]?in|windows security|uac/i;
const PS_SKIP_PATTERN =
  "credential|password|passwd|vault|\\u767B\\u5F55|\\u767B\\u5165|\\u5BC6\\u78BC|\\u5BC6\\u7801|sign[ -]?in|log[ -]?in|windows security|uac";

/**
 * Build the modal-dismiss PowerShell script.
 * @returns {string} PowerShell script (single quotes only)
 */
function buildModalDismissScript() {
  return [
    "Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes",
    "$fg = [System.Windows.Automation.AutomationElement]::FocusedElement",
    "if ($null -eq $fg) { Write-Output 'YOY_MODAL_NONE'; exit 0 }",
    "$modal = $false",
    "try { $modal = [bool]$fg.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsModalProperty) } catch { $modal = $false }",
    "if (-not $modal) { Write-Output 'YOY_MODAL_NONE'; exit 0 }",
    "$name = ''",
    "try { $name = [string]$fg.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::NameProperty) } catch { $name = '' }",
    "if ($name -match '" + PS_SKIP_PATTERN + "') { Write-Output ('YOY_MODAL_SKIP:' + $name); exit 0 }",
    "try {",
    "  $wp = $fg.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)",
    "  $wp.Close()",
    "  Start-Sleep -Milliseconds 300",
    "  Write-Output ('YOY_MODAL_CLOSED:' + $name)",
    "} catch { Write-Output ('YOY_MODAL_FAIL:' + $name) }",
  ].join("\n");
}

/**
 * Parse the script outcome.
 * @returns {{action: 'none'|'closed'|'skip'|'fail'|'unknown', title: string}}
 */
function parseModalOutcome(stdout) {
  const out = String(stdout || "").trim();
  if (out.indexOf("YOY_MODAL_NONE") === 0) return { action: "none", title: "" };
  for (const kind of ["CLOSED", "SKIP", "FAIL"]) {
    const prefix = "YOY_MODAL_" + kind + ":";
    if (out.indexOf(prefix) === 0) {
      return { action: kind.toLowerCase(), title: out.slice(prefix.length).trim() };
    }
  }
  return { action: "unknown", title: "" };
}

/**
 * Best-effort dismiss through the caller's PowerShell runner.
 * NEVER throws; on any error returns {action:'unknown'}.
 * @param {function(string): Promise<{success:boolean, message?:string, stdout?:string, error?:string}>} runPs
 */
async function tryDismissModal(runPs) {
  try {
    const res = await runPs(buildModalDismissScript());
    if (!res || res.success === false) return { action: "unknown", title: "" };
    return parseModalOutcome(res.message || res.stdout || "");
  } catch (_) {
    return { action: "unknown", title: "" };
  }
}

module.exports = { buildModalDismissScript, parseModalOutcome, tryDismissModal, SKIP_TITLE_RE };
