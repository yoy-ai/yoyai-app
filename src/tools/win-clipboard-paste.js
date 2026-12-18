/**
 * win-clipboard-paste.js — CJK-safe, instant text input on Windows (P0)
 * ─────────────────────────────────────────────────────────────────────────
 * Technique credit: UI-TARS-desktop NutJSOperator (Apache-2.0, ByteDance) —
 * on win32, "typing" is done by setting the clipboard and sending Ctrl+V,
 * then restoring the original clipboard. SendKeys / nut.js keyboard.type
 * synthesize per-key events, which CANNOT represent non-ASCII (Chinese
 * characters are dropped or mangled) and are slow for long strings.
 *
 * PURE module: builds PowerShell scripts + parses outcomes. The caller runs
 * the script through its own PowerShell channel. Scripts use SINGLE QUOTES
 * ONLY so they survive BOTH channels:
 *   • tool-executor._execPS embeds the script inside double quotes on the
 *     powershell.exe command line (an embedded " would break out);
 *   • a11y-bridge-windows._runPowerShell feeds the worker via stdin (any
 *     quoting works, single quotes are still fine).
 *
 * Injection safety: the text payload travels as base64 — nothing the user
 * typed can break out of the PS string literal (DEEP-245 lineage).
 *
 * Trade-off (same as UI-TARS): restore only covers TEXT clipboard content;
 * if the user had an image/JSON blob copied, it is lost. Restoring an empty
 * original is skipped (clearing would be worse than leaving the pasted text).
 */

// _execPS embeds the script in a command line — Windows caps that near 32K
// chars. Stay well under; past the limit the caller falls back to key typing.
const MAX_B64_LENGTH = 24000;

/**
 * Build the clipboard-paste script for `text`.
 * @param {string} text — the text to "type" (paste) into the focused field.
 * @returns {string|null} PowerShell script, or null when the base64 payload
 *   is too large for the _execPS command-line channel (caller should fall
 *   back to key-based typing / chunking).
 */
function buildPasteScript(text) {
  const str = String(text == null ? "" : text);
  if (!str) return null;

  // Trailing-newline semantics (UI-TARS convention): paste everything except
  // ONE trailing \n, then press Enter separately — "type + submit" stays one
  // call while multi-line bodies paste intact.
  let body = str;
  let hadTrailingNewline = false;
  if (body.endsWith("\n")) {
    body = body.slice(0, -1);
    hadTrailingNewline = true;
  }
  if (!body && !hadTrailingNewline) return null;

  const b64 = Buffer.from(body, "utf8").toString("base64");
  if (b64.length > MAX_B64_LENGTH) return null;

  const enterLine = hadTrailingNewline ? "\n[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')" : "";

  // Single quotes ONLY (see header). Variable names avoid $args/$input etc.
  return (
    "Add-Type -AssemblyName System.Windows.Forms\n" +
    "$__yoyText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('" +
    b64 +
    "'))\n" +
    "$__yoyOrig = Get-Clipboard -Raw\n" +
    "Set-Clipboard -Value $__yoyText\n" +
    "Start-Sleep -Milliseconds 80\n" +
    "[System.Windows.Forms.SendKeys]::SendWait('^v')\n" +
    "Start-Sleep -Milliseconds 120" +
    enterLine +
    "\n" +
    "if ($null -ne $__yoyOrig -and $__yoyOrig -ne '') { Set-Clipboard -Value $__yoyOrig }\n" +
    "Write-Output 'YOY_PASTED'"
  );
}

/** True when the PowerShell run reports a completed paste. */
function parsePasteOutcome(stdout) {
  return String(stdout || "").indexOf("YOY_PASTED") !== -1;
}

module.exports = { buildPasteScript, parsePasteOutcome, MAX_B64_LENGTH };
