/**
 * mac-modal-guard.js — macOS modal dialog detect & graceful close (U3 φ4, φ7 judge-before-act)
 * ─────────────────────────────────────────────────────────────────────────
 * Mirror of win-modal-guard.js (UIA WindowPattern.Close on Windows) for macOS:
 * same YOY_MODAL_NONE/CLOSED/SKIP/FAIL protocol, same SKIP skip-list
 * invariant, same never-throw + runner-agnostic DI contract.
 *
 * Technique (pure AppleScript via System Events — no CJK-on-argv risk: the
 * close script embeds CJK skip keywords and is transferred as a FILE to
 * osascript, mirroring the PS stdin-worker lesson):
 *   1. PROBE (read-only): frontmost process, window 1, AXRole must be
 *      AXDialog/AXSheet (a real modal), else NONE. Title sanitized (':' → ' ').
 *   2. JS skip-checks (φ7 order — judge BEFORE act):
 *      a. credential skip-list (SKIP_TITLE_RE)  → skip, reason:"credential"
 *      b. functional whitelist (FUNCTIONAL_TITLE_RE) → skip, reason:"functional"
 *         (snippet/code editors etc. are the user's live work — auto-closing
 *          them caused the Boss-observed 15:15 open/close loop; NEVER close)
 *   3. CLOSE: re-verify AXRole still dialog/sheet, re-run skip keywords
 *      inside AppleScript (belt & braces against the probe→close race),
 *      then: AXCloseButtonSubrole press → fallback Cancel button click.
 *
 * SAFETY (non-negotiable, mirrors win-modal-guard): titles matching the
 * credential skip-list are NEVER auto-closed. Those return YOY_MODAL_SKIP.
 * φ7: functional dialogs are ALSO never closed — JS pre-check + in-script
 * keywords both enforce it.
 *
 * PURE builders/parsers + one runner-agnostic helper. Never throws.
 */

const { FUNCTIONAL_TITLE_RE } = require("./functional-titles.js");

const SKIP_TITLE_RE =
  /credential|password|passwd|vault|登录|登入|密碼|密码|sign[ -]?in|log[ -]?in|windows security|uac/i;

/** CJK + ASCII keywords re-checked inside the close AppleScript (case-insensitive by AppleScript default comparison). */
const OSA_SKIP_KEYWORDS = [
  "credential", "password", "passwd", "vault", "登录", "登入", "密碼", "密码",
  "sign in", "log in", "windows security", "uac",
  // φ7 functional whitelist keywords (same list as FUNCTIONAL_TITLE_RE)
  "snippet", "code type", "code editor", "block editor", "gutenberg", "wpcode",
  "elementor", "visual builder", "page builder", "inspector", "devtools",
];

function osaSkipArrayLiteral() {
  return "{" + OSA_SKIP_KEYWORDS.map((k) => JSON.stringify(k).replace(/^"|"$/g, '"')).join(", ") + "}";
}

/**
 * Shared AppleScript prologue — SINGLE OWNER for the 18-line preamble both
 * scripts must emit byte-identically (frontmost process → window 1 → AXRole
 * gate → sanitised title). Probe and close previously re-typed it, so any
 * protocol change had to be made twice and could silently drift between the
 * read-only probe and the acting close path.
 */
const OSA_MODAL_PROLOGUE = Object.freeze([
    "tell application \"System Events\"",
    "  set fps to (first process whose frontmost is true)",
    "  tell fps",
    "    if (count of windows) < 1 then return \"YOY_MODAL_NONE\"",
    "    set w to window 1",
    "    set wRole to \"AXWindow\"",
    "    try",
    "      set wRole to value of attribute \"AXRole\" of w",
    "    end try",
    "    if wRole is not \"AXDialog\" and wRole is not \"AXSheet\" then return \"YOY_MODAL_NONE\"",
    "    set wName to \"\"",
    "    try",
    "      set wName to (name of w) as text",
    "    end try",
    "    set AppleScript's text item delimiters to \":\"",
    "    set parts to text items of wName",
    "    set AppleScript's text item delimiters to \" \"",
    "    set wName to parts as text",
]);

/**
 * Read-only probe: is frontmost window 1 a real modal (AXDialog/AXSheet)?
 * @returns {string} AppleScript source. Output protocol: YOY_MODAL_NONE | YOY_MODAL_FOUND:<clean-name>
 */
function buildModalProbeScript() {
  return [
    ...OSA_MODAL_PROLOGUE,
    "    return \"YOY_MODAL_FOUND:\" & wName",
    "  end tell",
    "end tell",
  ].join("\n");
}

/**
 * Close script: re-verifies modal role + skip keywords, then closes gracefully
 * (AXCloseButtonSubrole press → Cancel click). Transfer to osascript AS A
 * FILE (CJK literals safe); never via argv.
 * @returns {string} AppleScript source. Output: YOY_MODAL_NONE | SKIP:<name> | CLOSED:<name> | FAIL:<name>
 */
function buildModalCloseScript() {
  return [
    ...OSA_MODAL_PROLOGUE,
    "    repeat with kw in " + osaSkipArrayLiteral(),
    "      if wName contains kw then return \"YOY_MODAL_SKIP:\" & wName",
    "    end repeat",
    "    set closedBtn to false",
    "    repeat with b in buttons of w",
    "      try",
    "        if (value of attribute \"AXSubrole\" of b) is \"AXCloseButtonSubrole\" then",
    "          perform action \"AXPress\" of b",
    "          set closedBtn to true",
    "          exit repeat",
    "        end if",
    "      end try",
    "    end repeat",
    "    if closedBtn then return \"YOY_MODAL_CLOSED:\" & wName",
    "    try",
    "      click button \"Cancel\" of w",
    "      return \"YOY_MODAL_CLOSED:\" & wName",
    "    end try",
    "    return \"YOY_MODAL_FAIL:\" & wName",
    "  end tell",
    "end tell",
  ].join("\n");
}

/**
 * Parse probe outcome.
 * @returns {{action: 'none'|'found'|'unknown', title: string}}
 */
function parseProbeOutcome(stdout) {
  const out = String(stdout || "").trim();
  if (out.indexOf("YOY_MODAL_NONE") === 0) return { action: "none", title: "" };
  const prefix = "YOY_MODAL_FOUND:";
  if (out.indexOf(prefix) === 0) return { action: "found", title: out.slice(prefix.length).trim() };
  return { action: "unknown", title: "" };
}

/**
 * Parse close outcome — identical contract to win parseModalOutcome.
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
 * Best-effort dismiss through the caller's osascript runner.
 * Runner contract: runOsa(scriptSource) → Promise<{success:boolean, stdout?:string, message?:string}>
 * The runner MUST transfer scripts by file or stdin (never argv) so CJK skip
 * keywords survive. NEVER throws; on any error returns {action:'unknown'}.
 * @param {function(string): Promise<{success:boolean, stdout?:string, message?:string}>} runOsa
 */
async function tryDismissModal(runOsa) {
  try {
    const probe = await runOsa(buildModalProbeScript());
    if (!probe || probe.success === false) return { action: "unknown", title: "" };
    const p = parseProbeOutcome(probe.message || probe.stdout || "");
    if (p.action === "none") return { action: "none", title: "" };
    if (p.action === "unknown") return { action: "unknown", title: "" };
    // JS-side full skip-list (incl. CJK) — the security invariant gate.
    // φ7 order: judge BEFORE act.
    if (SKIP_TITLE_RE.test(p.title)) return { action: "skip", title: p.title, reason: "credential" };
    if (FUNCTIONAL_TITLE_RE.test(p.title)) return { action: "skip", title: p.title, reason: "functional" };
    const close = await runOsa(buildModalCloseScript());
    if (!close || close.success === false) return { action: "unknown", title: p.title };
    return parseModalOutcome(close.message || close.stdout || "");
  } catch (_) {
    return { action: "unknown", title: "" };
  }
}

module.exports = {
  FUNCTIONAL_TITLE_RE,
  buildModalProbeScript,
  buildModalCloseScript,
  parseProbeOutcome,
  parseModalOutcome,
  tryDismissModal,
  SKIP_TITLE_RE,
  OSA_SKIP_KEYWORDS,
};
