/**
 * heredoc-scope — a Python heredoc cannot see a shell variable.
 *
 * Measured (fleet 2026-11-02/03, Brian + HugoDay):
 *
 *     root='/Users/.../deploy-main'; python3 - <<'PY'
 *     import pathlib
 *     p = pathlib.Path(root)/'resources/yoy-dna/lessons'
 *     PY
 *     → NameError: name 'root' is not defined
 *
 * Two separate facts collide here and the model only knows one of them:
 *  1. `<<'PY'` (quoted delimiter) passes the body VERBATIM — bash performs no
 *     `$` expansion at all, so nothing shell-side reaches the script;
 *  2. even with an unquoted `<<PY`, `root` is a PYTHON name — a shell variable
 *     named `root` is not a Python variable unless the body writes `$root`
 *     into an assignment or reads it from the environment.
 *
 * The retry path is therefore never "fix the quoting": it is "define it inside
 * the script" or "pass it through the environment".
 */

const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;
const NAME_ERROR = /NameError: name '([A-Za-z_][A-Za-z0-9_]*)' is not defined/;

/** Shell assignments that appear BEFORE the heredoc opener. */
function shellVarsBefore(cmd, index) {
  const head = cmd.slice(0, index);
  const out = new Set();
  const re = /(?:^|[;\n&|]\s*)([A-Za-z_][A-Za-z0-9_]*)=/g;
  let m;
  while ((m = re.exec(head)) !== null) out.add(m[1]);
  return out;
}

/**
 * @param {string} cmd
 * @param {string} out failure text
 * @returns {string|null}
 */
function classifyHeredocScope(cmd, out) {
  const c = String(cmd || "");
  const text = String(out || "");
  const nameMatch = text.match(NAME_ERROR);
  if (!nameMatch) return null;
  const opener = c.match(HEREDOC);
  if (!opener) return null;
  const name = nameMatch[1];
  const declared = shellVarsBefore(c, opener.index);
  if (!declared.has(name)) return null;
  const quoted = opener[1] !== "";
  return (
    `\`${name}\` is a SHELL variable — a Python heredoc never sees it. ` +
    (quoted
      ? `Your delimiter is quoted (\`<<'${opener[2]}'\`), so bash passes the body verbatim: no expansion happens at all. `
      : `Even unquoted, a bare \`${name}\` stays a shell name; Python only sees what you write into it. `) +
    `Fix one of three ways: (1) define it inside the script — \`${name} = "/the/path"\`; ` +
    `(2) pass it through the environment — \`${name.toUpperCase()}=/the/path python3 - <<'PY'\` then \`import os; ${name} = os.environ["${name.toUpperCase()}"]\`; ` +
    `(3) save the script with save_file and pass the value as \`sys.argv[1]\`. ` +
    `Do not just re-quote the heredoc — the variable was never in scope.`
  );
}

module.exports = { classifyHeredocScope };
