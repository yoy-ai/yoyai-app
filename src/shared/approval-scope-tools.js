/**
 * approval-scope-tools.js — single owner for "which tool needs an argument scope".
 *
 * WHY THIS EXISTS (2026-11-24, Boss-approved migration):
 * Session trust was fixed to be scoped (PR #4551 file paths, #4553 shell
 * commands, #4555 browser URLs + mcp_* args). But `approvedTools` written by
 * older builds contains BARE tool names. The gate still honours a bare entry
 * config-wide, so an existing user who clicked "Always Allow" once on `ls -la`
 * keeps a permanent, every-command shell grant — the hole survives the fix for
 * exactly the people who already triggered it.
 *
 * This module names the tool families that can only ever be trusted per-argument
 * so the boot migration can drop their bare entries once (and the UI can ask
 * again, honestly, instead of silently keeping a blanket grant).
 *
 * NOTE: relay-init-wiring.js keeps its own inline sets because two shipped test
 * harnesses extract that source text and run it in a sandbox. The parity test
 * (approval-scope-tools-parity.test.js) fails if the two lists drift apart, so
 * the duplication cannot rot silently.
 */

const FILE_SCOPED_TOOLS = new Set([
  "read_file",
  // read_file_chunk is declared "same safety class as read_file" in src/tools/block-run.js
  // and is gated by the same dialog, but it was missing here — so "Always Allow" wrote the
  // BARE name and granted every path forever (devMode agents read outside the workspace).
  "read_file_chunk",
  "write_file",
  "save_file",
  "append_file",
  "append",
  "edit",
  "edit_file",
  "write_source_file",
  "patch_source_file",
]);

const COMMAND_SCOPED_TOOLS = new Set(["shell_exec", "run_command", "run_shell", "powershell", "exec_command"]);

const BROWSER_SCOPED_TOOLS = new Set([
  "open_url",
  "web_navigate",
  "web_click",
  "web_type",
  "web_get_text",
  "web_screenshot",
  "web_get_html",
  "web_extract_links",
  "web_wait_for",
  "web_search_google",
]);

/** mcp_* tools carry their target in arbitrary args — always scope-required. */
const MCP_PREFIX = "mcp_";

/**
 * Build the persisted trust key for a tool call.
 *
 * "Always Allow" used to store the BARE tool name, so one click permanently
 * trusted every argument of that tool — every shell command, every file path,
 * every URL — across restarts. The relay gate learned to check a scoped key
 * first, but the write path kept producing bare ones, so the hole came back on
 * the next click. This is the single owner both sides must use:
 *
 *   shell_exec + {command:"ls -la"}  → "shell_exec|cmd:k3f9-6"
 *   read_file  + {path:"~/a.txt"}    → "read_file|/Users/me/a.txt"
 *   open_url   + {url:"https://x"}   → "open_url|https://x"
 *   mcp_x      + {any args}          → "mcp_x|{"a":1}" (canonical, key-sorted)
 *   send_email (no argument scope)   → "send_email" (unchanged)
 *
 * Anything without a usable argument falls back to a key no real call can
 * produce, so the grant simply does not apply and the user is asked again —
 * never a silent blanket trust.
 */
/**
 * ONE rule for the argument scope, shared by both builders.
 *
 * If the family's scope field is present and non-blank, scope by that field.
 * Otherwise scope by the canonical (recursively key-sorted) serialization of the
 * WHOLE args object: "Always Allow" then means "this exact call", never a blanket
 * grant. When there is no meaningful payload at all, fall back to a key no real
 * call can produce, so the stored grant simply does not apply and the user is
 * asked again instead of being silently trusted for everything.
 */
function buildApprovalScopeKey(toolName, args) {
  if (!isScopeRequired(toolName)) return toolName;

  const canonicalArgsKey = () => {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return toolName + "|\u0000no-argument";
    }
    const canon = (v) => {
      if (v === null || typeof v !== "object") return v;
      if (Array.isArray(v)) return v.map(canon);
      const o = {};
      Object.keys(v)
        .sort()
        .forEach((k) => {
          o[k] = canon(v[k]);
        });
      return o;
    };
    let ser;
    try {
      ser = JSON.stringify(canon(args));
    } catch (e) {
      // Not a swallow: the failure is carried into the key, so the grant can never
      // match a real call and the caller can see WHY it was refused.
      return toolName + "|\\u0000unserialisable:" + ((e && e.name) || "Error");
    }
    if (!ser || ser === "{}") return toolName + "|\u0000no-argument";
    return toolName + "|" + ser;
  };

  if (COMMAND_SCOPED_TOOLS.has(toolName)) {
    const cmd = args && (args.command || args.cmd || args.script);
    if (!cmd || !String(cmd).trim()) return canonicalArgsKey();
    const normalised = String(cmd).replace(/\s+/g, " ").trim();
    let h = 5381;
    for (let i = 0; i < normalised.length; i++) h = ((h << 5) + h + normalised.charCodeAt(i)) | 0;
    return toolName + "|cmd:" + (h >>> 0).toString(36) + "-" + normalised.length;
  }

  if (BROWSER_SCOPED_TOOLS.has(toolName)) {
    const url = args && (args.url || args.href);
    if (!url || !String(url).trim()) return canonicalArgsKey();
    return toolName + "|" + String(url).trim();
  }

  if (typeof toolName === "string" && toolName.startsWith(MCP_PREFIX)) {
    return canonicalArgsKey();
  }

  // File family: normalise to an absolute path so equivalent spellings match.
  const raw = (args && (args.path || args.filePath || args.file_path)) || "";
  if (!raw || !String(raw).trim()) return canonicalArgsKey();
  let p = String(raw).trim();
  try {
    const os = require("os");
    const pathMod = require("path");
    if (p === "~") p = os.homedir();
    else if (p.startsWith("~/") || p.startsWith("~\\")) p = pathMod.join(os.homedir(), p.slice(2));
    p = pathMod.normalize(pathMod.resolve(p));
    if (process.platform === "win32") p = p.toLowerCase();
  } catch (e) {
    // Not a swallow: the un-normalised string is kept (narrowed still beats bare)
    // and the reason is appended so two different failures cannot share a key.
    return toolName + "|" + p + "\\u0000unnormalised:" + ((e && e.name) || "Error");
  }
  return toolName + "|" + p;
}

function isScopeRequired(toolName) {
  if (typeof toolName !== "string" || !toolName) return false;
  if (FILE_SCOPED_TOOLS.has(toolName)) return true;
  if (COMMAND_SCOPED_TOOLS.has(toolName)) return true;
  if (BROWSER_SCOPED_TOOLS.has(toolName)) return true;
  if (toolName.startsWith(MCP_PREFIX)) return true;
  return false;
}

module.exports = {
  FILE_SCOPED_TOOLS,
  COMMAND_SCOPED_TOOLS,
  BROWSER_SCOPED_TOOLS,
  MCP_PREFIX,
  isScopeRequired,
  buildApprovalScopeKey,
};
