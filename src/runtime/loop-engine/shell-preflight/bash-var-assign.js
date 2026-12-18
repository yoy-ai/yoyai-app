/**
 * bash-var-assign — `$repo=/path` is not an assignment, it is a command.
 *
 * Measured (fleet audit 2026-11-03, 14h window): 14 syntax + 8 missing-binary
 * failures (22 total, 4 agents) all came from the same shape:
 *
 *     $repo="/Users/.../deploy-main"; cd $repo; git status
 *     → /bin/bash: =/Users/.../deploy-main: No such file or directory
 *
 * In bash the LEFT side of an assignment has no `$` and no spaces around `=`.
 * `$repo=/path` expands `$repo` (empty) and then tries to execute a program
 * literally named `=/path` — which is exactly what the error says, and exactly
 * what the model misreads as "this path does not exist".
 *
 * Existing hints made it worse: the `;` "multi-statement lines are unreliable"
 * line told the model to split the line, and "path does not exist" told it to
 * verify a directory that was never wrong. Both were appended to this failure
 * class, so the retry kept the same broken assignment in a new shape.
 *
 * This module owns that failure: when it matches, the caller returns ONLY this
 * explanation.
 */

const ASSIGN_BAD = /^[ \t]*\$[A-Za-z_][A-Za-z0-9_]*[ \t]*=/;
const ASSIGN_SPACED = /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]+=[ \t]*/;

/** Split a command line into top-level `;` / `&&` / `||` statements (quote-aware
 * enough for the shapes that actually reach the shell). */
function statements(cmd) {
  const out = [];
  let buf = "";
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q) {
      buf += ch;
      if (ch === q && cmd[i - 1] !== "\\") q = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      buf += ch;
      continue;
    }
    if (ch === ";") {
      out.push(buf);
      buf = "";
      continue;
    }
    if ((ch === "&" || ch === "|") && cmd[i + 1] === ch) {
      out.push(buf);
      buf = "";
      i++;
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out;
}

/**
 * @param {string} cmd
 * @returns {string|null} hint text, or null when this is not that failure
 */
function classifyBashVarAssign(cmd) {
  const text = String(cmd || "");
  if (!text) return null;
  for (const stmt of statements(text)) {
    const bad = stmt.match(ASSIGN_BAD);
    if (bad) {
      const name = bad[0].replace(/[^A-Za-z0-9_]/g, "");
      return (
        `bash assignment has NO \`$\` on the left and NO spaces around \`=\`: write \`${name}=/path\` (not \`$${name}=/path\`). ` +
        `What you sent makes bash expand \`$${name}\` (empty) and then try to RUN a program named \`=/path\` — that is the "No such file" line, the path itself is fine. ` +
        `Correct shape: \`${name}="/path"; cd "$${name}"; git status\` — or skip the variable and pass the absolute path to each command.`
      );
    }
    const spaced = stmt.match(ASSIGN_SPACED);
    if (spaced) {
      return (
        `bash does not allow spaces around \`=\` in an assignment: \`${spaced[1]}=/path\`, not \`${spaced[1]} = /path\` ` +
        `(with spaces bash treats \`${spaced[1]}\` as a command name and \`=\` as its argument).`
      );
    }
  }
  return null;
}

module.exports = { classifyBashVarAssign, statements };
