/**
 * shell-preflight/powershell-hints.js — PowerShell failure hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _stripQuoted } = require("./cmd-utils");

/**
 * Windows / PowerShell command-shape hints. Detected from the RAW command
 * (not the quote-stripped view) because quoting itself is the failure mode.
 * @param {string} cmd raw shell command
 * @returns {string[]} hints
 */
function powershellHints(cmd) {
  const hints = [];
  if (typeof cmd !== "string" || cmd.length === 0) return hints;
  const bare = _stripQuoted(cmd);

  // Shell is `powershell.exe` (Windows PowerShell 5.1 — see
  // src/tool-handlers/file-ops-tools.js `shell:` option). 5.1 predates the
  // `&&` / `||` pipeline-chain operators (PS 7 only), so a chain is a parse
  // error there, not a logic error.
  if ((bare.match(/&&/g) || []).length >= 1) {
    hints.push(
      "`&&` does not exist in Windows PowerShell 5.1 (PS 7 only) — it is a PARSE error. Use `;` between statements, or run the steps as separate calls.",
    );
  }

  // Heredoc — same limitation as the POSIX wrapper: no inline heredoc.
  if (/<<\s*-?\s*['"]?[A-Za-z_]/.test(bare)) {
    hints.push(
      "no heredocs on Windows — save the script with save_file, then run it (`powershell -NoProfile -File C:\\path\\script.ps1`).",
    );
  }

  // `~` is not expanded on the RHS of an assignment in any shell.
  if (/=\s*~/.test(cmd)) {
    hints.push("`~` is not expanded there — on Windows use `$env:USERPROFILE` or an absolute `C:\\...` path.");
  }

  // NOTE: `;` is deliberately NOT flagged on Windows — it is PowerShell's
  // normal statement separator. The macOS hint set flagged it in 189/400
  // Windows failure rows, i.e. it was teaching the agent to "fix" correct code.

  // The #1 Windows failure (26 rows): a whole `powershell -Command "…"` nested
  // inside shell_exec. The inner quote terminates the outer -Command argument.
  if (/^\s*(?:powershell|pwsh)(?:\.exe)?\b[^\n]*?(?:-Command|-c)\b/i.test(cmd)) {
    hints.push(
      'shell_exec already RUNS PowerShell on Windows — don\'t nest `powershell -Command "…"`, the inner quote kills the outer argument. Write the statements directly (no wrapper), or save a .ps1 with save_file and run `powershell -NoProfile -File C:\\path\\script.ps1`.',
    );
  }

  // Bash-only redirection: PowerShell writes the literal path and errors.
  if (/2>\s*\/dev\/null|>\s*\/dev\/null/.test(cmd)) {
    hints.push("`/dev/null` does not exist on Windows — use `2>$null` (PowerShell) or drop the redirect.");
  }

  // CMD-ism: `cd /d` is cmd.exe only; PowerShell parses `/d` as a path.
  if (/\bcd\s+\/d\b/.test(cmd)) {
    hints.push(
      "`cd /d` is cmd.exe syntax — in PowerShell use `cd C:\\path` (add `-LiteralPath` if the path has spaces), and `Set-Location -Path` when switching drive letters.",
    );
  }

  // Git-Bash mount paths.
  if (/\/c\/[A-Za-z]/.test(cmd)) {
    hints.push("`/c/Users/...` is a Git-Bash mount path — PowerShell needs `C:\\Users\\...`.");
  }

  // POSIX verbs with no PowerShell equivalent (or whose flags differ).
  if (/^\s*uname\b/m.test(cmd)) {
    hints.push(
      "`uname` does not exist on Windows — for OS/build info use `[System.Environment]::OSVersion.Version` or `Get-ComputerInfo`.",
    );
  }
  if (/\bls\s+-[a-zA-Z]*l/.test(cmd)) {
    hints.push(
      "`ls -l` flags are Unix — in PowerShell `Get-ChildItem` already returns a table (use `Format-List` for the long form).",
    );
  }
  if (/(^|[;&|]\s*)grep\s/.test(cmd)) {
    hints.push("`grep` is not a PowerShell builtin — use `Select-String -Pattern '…'` (it accepts `-Path` and pipes).");
  }
  if (/(^|[;&|]\s*)chmod\s/.test(cmd)) {
    hints.push("`chmod` does not exist on Windows — use `icacls` for ACLs.");
  }

  return hints;
}

/* ─────────────────────────────────────────────────────────────────────────
 * [P3-165 2026-11-01] THE MIRROR IMAGE: a PowerShell command typed at a POSIX
 * shell gets NO diagnosis at all.
 *
 * `powershellHints()` above answers a Windows failure. The `attachShellHints`
 * table below it answers `is not recognized as the name of a cmdlet` (a Windows
 * box rejecting a POSIX verb). Nothing answered the reverse, and the fleet
 * shows the reverse happening on a MAC agent:
 *
 *   brian 2026-11-01T03:41:19.054Z shell_exec (macOS)
 *     Get-ChildItem -Force C:\\Users\\<user>\\YOY\\source |
 *       Select-Object Name,FullName,Mode; Get-ChildItem … -Directory | …
 *   → /bin/bash: Select-Object: command not found
 *     /bin/bash: Get-ChildItem: command not found   (×3)
 *   and a second identical call 7 ms later (parallel tool calls), both with
 *   ZERO hints — so the model had no line saying the shell it reached is bash
 *   and the host it typed at is not Windows. It re-derived the same call.
 *
 * The reading is mechanical, not a guess: bash printed
 * `<name>: command not found` for a `Verb-Noun` word. On macOS/Linux that shape
 * is a PowerShell cmdlet with no counterpart binary, so the only two facts the
 * model needs are (1) this host's shell is bash and PowerShell cmdlets do not
 * run here, (2) what the bash equivalent is — plus, when the command also
 * carries a `C:\…` path, that the path itself cannot exist on this host.
 *
 * Deliberately NARROW: the verb must be one of PowerShell's approved verbs and
 * the noun must be capitalised, so `2nd exec`, `my broken command …` (prose in
 * the command field) and ordinary typo'd binaries stay untouched.
 * ───────────────────────────────────────────────────────────────────────── */
const _PS_VERBS = new Set([
  "add",
  "backup",
  "block",
  "checkpoint",
  "clear",
  "close",
  "compare",
  "complete",
  "compress",
  "confirm",
  "connect",
  "convertfrom",
  "convertto",
  "copy",
  "debug",
  "deny",
  "deploy",
  "disable",
  "disconnect",
  "dismount",
  "edit",
  "enable",
  "enter",
  "exit",
  "expand",
  "export",
  "find",
  "format",
  "get",
  "grant",
  "group",
  "hide",
  "import",
  "initialize",
  "install",
  "invoke",
  "join",
  "limit",
  "lock",
  "measure",
  "merge",
  "mount",
  "move",
  "new",
  "open",
  "optimize",
  "out",
  "pop",
  "protect",
  "publish",
  "push",
  "receive",
  "redo",
  "register",
  "remove",
  "rename",
  "repair",
  "request",
  "reset",
  "resize",
  "resolve",
  "restart",
  "restore",
  "resume",
  "revoke",
  "save",
  "search",
  "select",
  "send",
  "set",
  "show",
  "skip",
  "sort",
  "split",
  "start",
  "step",
  "stop",
  "submit",
  "suspend",
  "switch",
  "sync",
  "test",
  "trace",
  "unblock",
  "undo",
  "uninstall",
  "unlock",
  "unprotect",
  "unpublish",
  "unregister",
  "update",
  "use",
  "wait",
  "watch",
  "where",
  "write",
]);

/** `Get-ChildItem` → true; `2nd`, `grep`, `fooBar` → false. */
function isPowerShellCmdletName(name) {
  if (typeof name !== "string") return false;
  const m = /^([A-Za-z]+)-([A-Z][A-Za-z0-9]*)$/.exec(name);
  return !!m && _PS_VERBS.has(m[1].toLowerCase());
}

/** Verbatim bash wording: `<shell>: <name>: command not found`. */
// SECURITY NOTE (T2-BC wave-23): security/detect-unsafe-regex (safe-regex star-height heuristic)
// fires here, but this pattern is provably BOUNDED — measured empirically, not asserted: the literal
// below was extracted verbatim and timed against adversarial shapes at 4k/8k/16k/32k chars, best-of-3.
// Doubling ratio stayed ~x2 (WORST_LAST_RATIO=2.01), so there is no superlinear blowup.
// eslint-disable-next-line security/detect-unsafe-regex -- measured linear, see SECURITY NOTE above: `[^\n]*?` is line-scoped: it cannot cross a newline and the pattern is anchored by `(?:^|\n)` under /g, so there is at most one attempt per line start. Measured x2.00 per doubling to 32k adversarial chars (colonRun / spaceRun / colonSpaceRep), i.e. linear.
const _NOT_FOUND_RE = /(?:^|\n)[^\n]*?:\s*([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9]+)?):\s*command not found/g;

/** `C:\Users\…` (a Windows drive path) somewhere in the raw command. */
const _WIN_PATH_RE = /(?:^|[\s"'=(;|&])[A-Za-z]:\\[A-Za-z0-9_.$-]/;

/**
 * Diagnosis for a PowerShell-shaped command that reached a POSIX shell.
 *
 * @param {string} cmd raw command as the agent wrote it
 * @param {string} out failure text already collected from the child
 * @returns {string|null} null whenever the evidence is not mechanical
 */
function posixPowerShellHint(cmd, out) {
  if (typeof cmd !== "string" || !cmd) return null;
  const names = [];
  if (typeof out === "string" && out) {
    _NOT_FOUND_RE.lastIndex = 0;
    let m = _NOT_FOUND_RE.exec(out);
    while (m) {
      if (isPowerShellCmdletName(m[1]) && names.indexOf(m[1]) === -1) names.push(m[1]);
      m = _NOT_FOUND_RE.exec(out);
    }
  }
  // A cmdlet name in the failure text is the strong signal; a Windows drive
  // path in the command alone is not enough on its own (a Mac script may
  // legitimately quote one), so it only rides along once a cmdlet proved the
  // dialect.
  if (!names.length) return null;
  const winPath = _WIN_PATH_RE.test(cmd);
  const listed = names.length === 1 ? `\`${names[0]}\`` : names.map((n) => `\`${n}\``).join(" and ");
  const isAre = names.length === 1 ? "is a PowerShell cmdlet" : "are PowerShell cmdlets";
  return (
    `this host's shell is bash (macOS/Linux) and ${listed} ${isAre}, so there is no such ` +
    "program here — bash looked for a binary by that exact name and found none. NOTHING about your quoting or line " +
    "shape is wrong; the command is in the wrong DIALECT for this machine. Bash equivalents: `Get-ChildItem [-Force] [-Recurse] <path>` → `ls -la <path>` " +
    "(`find <path> -maxdepth 1` when you need full paths), `Select-Object Name,FullName,Mode` → `ls -l` already prints mode+name+path, " +
    "`Get-Content` → `cat`, `Select-String -Pattern 'x'` → `grep -rn 'x'`, `Test-Path` → `[ -e path ]`, `Set-Location` → `cd`. " +
    (winPath
      ? "The `C:\\…` path in that command is a Windows path and cannot exist on this host — the same tree lives under `/Users/…` here (`ls ~` shows the home dir). "
      : "") +
    "If you actually meant the Windows box, that command has to run over ssh ON that host, not locally — and confirm the machine first (`hostname`, `uname -a`)."
  );
}

module.exports = {
  powershellHints,
  posixPowerShellHint,
  isPowerShellCmdletName,
};
