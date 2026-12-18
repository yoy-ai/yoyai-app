/**
 * shell-preflight/segments.js — top-level segment splitting + bash syntax tokens.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
/** Split a shell line into top-level segments; offsets point into `cmd`. */
function _topLevelSegments(cmd) {
  const s = String(cmd || "");
  const segs = [];
  let start = 0;
  let q = null;
  let i = 0;
  const push = (end) => {
    const raw = s.slice(start, end);
    const text = raw.trim();
    if (text) segs.push({ text, start: start + (raw.length - raw.trimStart().length) });
  };
  while (i < s.length) {
    const ch = s[i];
    if (q) {
      if (ch === "\\" && q === '"') {
        i += 2;
        continue;
      }
      if (ch === q) q = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      push(i);
      start = i + 1;
      i += 1;
      continue;
    }
    if ((ch === "&" && s[i + 1] === "&") || (ch === "|" && s[i + 1] === "|")) {
      push(i);
      start = i + 2;
      i += 2;
      continue;
    }
    if (ch === "|") {
      push(i);
      start = i + 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  push(s.length);
  return segs;
}

/**
 * True when a top-level segment is Python source rather than a shell command.
 * Deliberately narrow: only shapes no POSIX shell accepts, so `[ -f x ]`,
 * `[ "$a" = "$b" ]`, `for x in a b; do` and `FOO=bar cmd` stay shell.
 */
function _isPythonStatement(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  // `[ -f x ]` / `[ "$a" = "$b" ]` — a shell test, unless a call paren is present.
  if (/^\[.*\]\s*$/.test(t) && !t.includes("(")) return false;
  if (/^\[\s*[A-Za-z_][^()]*\(/.test(t)) return true; // `[print('---') ]`
  if (/^(?:print|len|str|int|float|bool|list|dict|set|tuple|sorted|enumerate|range|open|isinstance)\s*\(/.test(t))
    return true;
  if (/^(?:json|re|os|sys|time|subprocess|pathlib|datetime)\.\w+\s*\(/.test(t)) return true;
  if (/^(?:import|from)\s+[A-Za-z_][\w.]*/.test(t)) return true;
  if (/^(?:def|class)\s+[A-Za-z_]\w*/.test(t)) return true;
  if (/^for\s+[A-Za-z_][\w,\s]*\s+in\s+[^;]*:\s*$/.test(t)) return true;
  if (/^if\s+[^;]*:\s*$/.test(t)) return true;
  if (/^(?:elif|except|finally|with)\b[^;]*:/.test(t)) return true;
  // Assignment: Python needs whitespace somewhere around `=`, a shell var does not.
  if (/^[A-Za-z_]\w*\s+=\s*\S/.test(t) || /^[A-Za-z_]\w*\s*=\s+\S/.test(t)) return true;
  return false;
}

/** Index of `needle` in `s` at an unquoted position, or -1. */
function _firstUnquotedIndex(s, needle) {
  const str = String(s || "");
  if (!needle) return -1;
  let q = null;
  for (let i = 0; i <= str.length - needle.length; i++) {
    const ch = str[i];
    if (q) {
      if (ch === "\\" && q === '"') {
        i += 1;
        continue;
      }
      if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      continue;
    }
    if (str.startsWith(needle, i)) return i;
  }
  return -1;
}

/** Net paren balance outside quotes (`)` minus `(`, inverted for readability). */
function _unquotedParenBalance(s) {
  const str = String(s || "");
  let q = null;
  let open = 0;
  let close = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (q) {
      if (ch === "\\" && q === '"') i += 1;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"') q = ch;
    else if (ch === "(") open += 1;
    else if (ch === ")") close += 1;
  }
  return open - close;
}

function _bashSyntaxTokenHint(cmd, out) {
  const hay = String(out || "");
  const hit = hay.match(/syntax error near unexpected token `([^\n]*)'/);
  if (!hit) return null;
  // bash prints the offending token between a backtick and a quote; greedy match
  // keeps a quoted literal intact (`syntax error near unexpected token `'---''`).
  const token = hit[1];
  if (!token) return null;
  const echo = (hay.match(/line \d+: `([^\n]*)'\s*$/m) || [])[1] || "";
  const body = String(cmd || echo || "");
  const brief = (t) =>
    String(t || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90);

  const segs = _topLevelSegments(body);
  const pySeg = segs.find((seg) => _isPythonStatement(seg.text));

  // (1) Python source left at shell level — the 03:29:21Z row.
  if (pySeg) {
    const callish = _firstUnquotedIndex(pySeg.text, "(") >= 0;
    return (
      "the command never RAN — bash rejects the whole line at parse time (exit 2), so not one step on it executed. " +
      `It choked on \`${token}\` inside the segment \`${brief(pySeg.text)}\` (offset ${pySeg.start}), and that segment is PYTHON, not shell: ` +
      (callish
        ? "`name(…)` is a function call and an unquoted `(` is not a shell token. "
        : "a statement keyword, `=`, or a bare paren is not a shell command here. ") +
      "Repair THAT segment, not the quoting: " +
      "a separator is `echo '---'`; a Python statement belongs inside the payload (`python3 -c \"…\"`), and because " +
      "nesting quotes inline re-parses badly, put the script in a file with save_file and run `python3 /tmp/step.py`. " +
      "Re-sending the same line cannot work — the parser refuses it before anything starts."
    );
  }

  // P3-36 owns the other direction — Python handed TO a shell interpreter
  // (`printf … | bash -s`, `bash -s < file.py`). There the repair is the
  // transport (`python3 - < file`), not a token edit, so this rule stands down.
  if (
    // SECURITY NOTE (debt beat): wave-23 called `(?:\S+\s+)*` "provably BOUNDED" because \S and \s are disjoint —
    // true only for RE-splitting the same text; one \S+ run still SPANS `|`, so `'|bas'.repeat(n)` was O(n^2):
    // 31.8/129.6/561.4/2097.7ms @16/32/64/128KB. `[^\s|]+` forbids cross-pipe tokens: 0.10-0.73ms, linear, 11/11 parity.
    // eslint-disable-next-line security/detect-unsafe-regex -- measured linear after the `[^\s|]+` fix; see note above.
    /\|\s*(?:[^\s|]+\s+)*(?:bash|sh|zsh|wsl)\b|\bbash\s+-s\b/.test(body) ||
    /line \d+: (?:import|def|class|from)\b[^\n]*command not found/.test(hay)
  ) {
    return null;
  }

  // (2) A redirect inside a `for … in` word list: `for d in a b 2>/dev/null; do`.
  const forList = body.match(/\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*)/);
  if (forList && /(?:^|\s)\d?>/.test(forList[2])) {
    return (
      "the command never RAN — bash could not parse it, so nothing executed. " +
      `The token \`${token}\` comes from a redirect inside the WORD LIST of \`for ${forList[1]} in …\`: ` +
      "bash reads words up to `;`/`do`, and `2>/dev/null` is not a word there. " +
      `Move the redirect onto the command INSIDE the body (\`for …; do … 2>/dev/null; done\`) or drop it: ${brief(forList[2])}`
    );
  }

  // (3) `{ … }` group with no `;`/newline before it: `cmd > out { echo RC=$? ; }`.
  if (/^[{}]$/.test(token) && /\{[^}]*\}/.test(body)) {
    return (
      "the command never RAN — bash could not parse it. " +
      `The token \`${token}\` is a brace GROUP, and \`{ … }\` must be its own command: it needs \`;\` (or a newline) BEFORE the \`{\` ` +
      "and a `;` before the `}`. In a shape like `cmd > out { echo RC=$? ; }` bash read `{` as another argument to `cmd`. " +
      "Write it `cmd > out; { echo RC=$?; }` — or just capture `$?` right after the command."
    );
  }

  // (4) Unbalanced parens outside quotes — a leftover `)` from a copy-paste.
  const bal = _unquotedParenBalance(body);
  if (token === ")" && bal < 0) {
    return (
      "the command never RAN — bash could not parse it, so nothing executed. " +
      "There is one `)` too many outside quotes (closing parens exceed opening ones), and that stray `)` is the token named above — " +
      'usually a leftover from a previous shape. Delete it and re-send; if the parens came from a nested `python3 -c "…"`, ' +
      "move the script to a file with save_file and run `python3 /tmp/step.py` instead of nesting quotes."
    );
  }
  if (token === "(" && bal > 0) {
    return (
      "the command never RAN — bash could not parse it. The `(` named above has no matching `)` outside quotes: " +
      "an unquoted `(` at command level is not valid shell, so this is either a Python/JS call expression or a half-deleted substitution. " +
      "If it is a call (`print(…)`, `f(…)`), that line is Python — write it to a file with save_file and run `python3 /tmp/step.py`."
    );
  }

  // (5) Anything else: name what bash actually said, and kill the two myths
  // ("it ran part-way", "the `;`/`&&` transport is unreliable").
  const at = _firstUnquotedIndex(body, token);
  const excerpt =
    at >= 0
      ? ` The text right before it is \`${brief(body.slice(Math.max(0, at - 40), at))}\`.`.replace(/\s+`$/, "`.")
      : "";
  return (
    "the command never RAN — bash rejects the whole line at parse time (exit 2) and executes none of its steps, " +
    `so nothing above is a partial result and no step needs re-running. It stopped at the token \`${token}\`.${excerpt} ` +
    "A `syntax error near unexpected token` names the first place the parser could not continue: fix the text AT that " +
    "offset (a quote, paren, redirect or operator in the wrong position) and re-send once. Splitting the call into " +
    "several does not help — the syntax has to be valid first."
  );
}

module.exports = {
  _topLevelSegments,
  _isPythonStatement,
  _firstUnquotedIndex,
  _unquotedParenBalance,
  _bashSyntaxTokenHint,
};
