/**
 * shell-preflight/foreign-shell.js — foreign-shell (PowerShell) detection.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
/**
 * [P3-37 2026-10-28] WHICH SHELL WROTE THIS ERROR?
 *
 * A Mac agent drives Windows over `ssh`, so the failure text it receives is
 * often produced by cmd.exe / PowerShell on the OTHER end. The shape hints
 * above are chosen from `process.platform`, i.e. the machine the agent is
 * sitting on — so a cmd.exe parse error got a macOS `` `;` `` hint. Fleet
 * evidence (Eric, 39 records with platform=darwin carrying cmd.exe text):
 * `) was unexpected at this time.` for a `cat > /tmp/x.sh <<'WEOF'` script was
 * answered with "`;` multi-statement lines are unreliable in this shell
 * wrapper — split into ONE command per call" — advice about a shell that never
 * parsed the command. The model changed line structure and failed identically.
 *
 * Only signatures that are IMPOSSIBLE to produce by the local platform are
 * treated as foreign; anything ambiguous returns null so behaviour is exactly
 * as before.
 * @returns {'cmd.exe'|'powershell'|'bash'|null}
 */
function foreignShellText(hay) {
  const s = String(hay || "");
  if (!s) return null;
  // cmd.exe-only wording (cannot be emitted by bash/zsh/PowerShell).
  if (
    /is not recognized as an internal or external command/i.test(s) ||
    /operable program or batch file/i.test(s) ||
    /\bwas unexpected at this time\b/i.test(s) ||
    /The syntax of the command is incorrect/i.test(s) ||
    /The system cannot find the path specified/i.test(s)
  ) {
    return "cmd.exe";
  }
  // Windows PowerShell-only wording.
  if (
    /At line:\d+ char:\d+/i.test(s) ||
    /CategoryInfo\s*:/i.test(s) ||
    /\bParserError\b/i.test(s) ||
    /not recognized as the name of a cmdlet/i.test(s) ||
    /The string is missing the terminator/i.test(s)
  ) {
    return "powershell";
  }
  // POSIX shell-only wording.
  if (
    /syntax error near unexpected token/i.test(s) ||
    /unexpected EOF while looking for matching/i.test(s) ||
    /^\s*(?:\/bin\/)?(?:bash|zsh|sh): .*(?:command not found|syntax error)/im.test(s)
  ) {
    return "bash";
  }
  return null;
}

/**
 * True when `shell` cannot be the shell of `platform` — i.e. the failure text
 * came across a transport (ssh/WSL) and the LOCAL command shape is not the
 * problem. Deliberately conservative: cmd.exe on win32 stays domestic (a
 * PowerShell session legitimately surfaces cmd lines for `cmd /c ...`).
 * @param {string|null} shell
 * @param {string} platform
 */
function isForeignShell(shell, platform) {
  if (!shell) return false;
  if (platform === "win32") return shell === "bash";
  return shell === "cmd.exe" || shell === "powershell";
}

/**
 * One actionable line for a cross-platform failure. The point is that the
 * LOCAL quoting is not the bug, so re-escaping is provably wasted effort.
 * @param {string} shell
 */
function foreignShellHint(shell) {
  if (shell === "cmd.exe") {
    return (
      "That wording is cmd.exe's parser, so it came from a Windows box and not from this machine — the " +
      "command text here was fine, and re-quoting it locally cannot change the answer. cmd.exe has no " +
      "heredoc, treats `(` and `)` as block delimiters, and does not honour single quotes, so " +
      "`cat > /tmp/x.sh <<'EOF'`, `if (…)`, or any `)` in a remote body aborts the whole line with " +
      "`) was unexpected at this time` / `The syntax of the command is incorrect`. Fix the TRANSPORT: write " +
      "the script here (save_file /tmp/step.sh) and feed it over stdin — `ssh <host> wsl -d <distro> -- " +
      "bash -s < /tmp/step.sh` (Python: `python3 - < /tmp/step.py`), one remote command per call."
    );
  }
  if (shell === "powershell") {
    return (
      "That wording is Windows PowerShell's parser (it names a line/char), i.e. this is a PARSING error, not a runtime error, " +
      "so retrying the same text fails identically — and it came from a Windows box, not from this machine's shell, " +
      "whose own parsing succeeded. Windows PowerShell 5.1 has no `&&`/`||`, and `$var` interpolates at PARSE time, so " +
      'nested `powershell -Command "…"` and undefined variables abort the whole line. Send the script instead of ' +
      "quoting it: save it as a .ps1 on the Windows side and run " +
      "`powershell -NoProfile -File C:\\path\\script.ps1`, or write it here and pipe it in."
    );
  }
  return (
    "That wording is a POSIX shell's parser (bash/sh), so it came from a Linux/macOS side reached over " +
    "ssh or WSL — not from PowerShell on this machine, whose own parsing succeeded. cd/quoting fixes " +
    "applied on the Windows side change nothing; write the script on the machine that will run it and " +
    "invoke it by path (`bash /tmp/step.sh`), or send it over stdin (`bash -s < /tmp/step.sh`)."
  );
}

module.exports = {
  foreignShellText,
  isForeignShell,
  foreignShellHint,
};
