/**
 * shell-args.js — [P3-16 2026-10-27 fleet audit] the shell command landed in the
 * wrong parameter.
 *
 * 14h audit, DavidParker 15:02Z, actual args:
 *   shell_exec { path: "find /Users/…/source -name \"file-ops-tools.js\" -not -path …" }
 * The intent is unambiguous — run that command — but `command` was missing, so
 * the executor answered "command field is empty" and the model burned a turn
 * re-deriving the call. Same family as the "agent stuffed a shell command into
 * path/dirPath" class already logged in the backlog.
 *
 * This module answers one question: is some OTHER string argument obviously a
 * shell command? It never mutates, never guesses a path, and refuses anything
 * ambiguous:
 *   - must contain whitespace (a bare token is a path or a filename)
 *   - must contain a shell metacharacter, OR start with a known command word
 * Keeping it strict matters: a false positive would run a PATH as a command.
 */

// First words that are unambiguously "this is a command", not a file path.
const CMD_HEADS = new Set([
  "find", "grep", "rg", "ls", "cat", "head", "tail", "sed", "awk", "sort", "uniq", "wc",
  "git", "npm", "npx", "node", "python", "python3", "pip", "pip3", "uv", "deno", "bun",
  "curl", "wget", "jq", "tar", "zip", "unzip", "cp", "mv", "rm", "mkdir", "rmdir", "touch",
  "chmod", "chown", "ln", "du", "df", "ps", "kill", "pkill", "pgrep", "lsof", "netstat",
  "open", "osascript", "defaults", "launchctl", "brew", "ssh", "scp", "rsync", "caffeinate",
  "echo", "printf", "export", "source", "cd", "mkdir", "which", "env", "xargs", "tee",
  "sqlite3", "docker", "kubectl", "ffmpeg", "screencapture", "pbcopy", "pbpaste",
]);

// Param names a model reaches for when it means "the command".
const LIKELY_KEYS = ["cmd", "commandLine", "command_line", "shell", "script", "bash", "run", "exec", "path", "dirPath", "cwd"];

function _looksLikeCommand(value) {
  const s = String(value || "").trim();
  if (!s) return false;
  if (!/\s/.test(s)) return false; // a bare token is a path, not a command
  if (/[\n;|]|\$\(|&&|\|\||>|<|`/.test(s)) return true; // metacharacters are decisive
  const head = s.split(/\s+/)[0].replace(/^["']|["']$/g, "");
  return CMD_HEADS.has(head) || CMD_HEADS.has(head.split("/").pop());
}

/**
 * @param {object} args raw tool args
 * @returns {{command:string, fromKey:string}|null} null when nothing is obviously a command
 */
function recoverCommand(args) {
  if (!args || typeof args !== "object") return null;
  if (typeof args.command === "string" && args.command.trim()) return null;
  if (typeof args.cmd === "string" && args.cmd.trim()) return null;
  for (const key of LIKELY_KEYS) {
    const v = args[key];
    if (typeof v === "string" && _looksLikeCommand(v)) {
      return { command: v.trim(), fromKey: key };
    }
  }
  // Last resort: whatever OTHER string arg is unambiguous, but only if exactly
  // one qualifies — two candidates means we cannot know the intent.
  const others = Object.keys(args).filter((k) => LIKELY_KEYS.indexOf(k) === -1);
  const hits = others.filter((k) => typeof args[k] === "string" && _looksLikeCommand(args[k]));
  if (hits.length === 1) return { command: String(args[hits[0]]).trim(), fromKey: hits[0] };
  return null;
}

module.exports = { recoverCommand, _looksLikeCommand, CMD_HEADS };
