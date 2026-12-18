/**
 * shell-preflight/heredoc-hints.js — heredoc verdict family.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
/**
 * [P3-40] Did the heredoc survive the trip? Reads the FAILURE text, not the
 * command: `broke` = the shell itself reported a heredoc terminator problem,
 * `ran` = the body demonstrably reached the interpreter (`File "<stdin>"`),
 * `null` = no evidence either way (never invent a cause).
 * @param {string} out failure text
 * @returns {{state: "broke"|"ran"|null, line: number|null}}
 */
function _heredocVerdict(out, cmd) {
  if (typeof out !== "string" || out.length === 0) return { state: null, line: null, target: null };
  if (
    /here-document at line \d+ delimited by end-of-file|warning: here-document|here-document delimited by end-of-file/i.test(
      out,
    )
  ) {
    return { state: "broke", line: null, target: null };
  }
  const stdinLine = /File "<stdin>", line (\d+)/.exec(out);
  if (stdinLine) return { state: "ran", line: Number(stdinLine[1]), target: "<stdin>" };

  // [P3-105 2026-10-30] A heredoc that WRITES A FILE (`cat > /tmp/x.py <<'EOF'`)
  // is proven to have worked the moment the failure text names that file: the
  // interpreter opened it, so every byte of the body arrived. Measured on the
  // fleet logs (1200 rows): the "most brittle shape" fallback fired on 27 rows,
  // and 11 of those carried this proof — 9× `File "<path>", line N` python
  // tracebacks from the file the heredoc had just written, 2× `
  // `<path>: execution error: … (-1700)` from osascript. Both got told to
  // `save_file` and re-send a body that had already run; GraceRoy repeated the
  // -1700 shape 11 minutes later with a different script.
  // [P3-105] The other half of the same false claim: a heredoc PIPED INTO the
  // interpreter (`python3 - <<'EOF'`) makes the body the program itself, so a
  // traceback proves the interpreter parsed and ran it — even when the frame it
  // names is a file the body itself opened (HugoDay 2026-10-28T22:23:44Z: the
  // body ran a knife script and died on `File "c431-knife.py", line 109`).
  if (_heredocFeedsInterpreter(cmd) && /Traceback \(most recent call last\)|^\s*File "[^"]+", line \d+/m.test(out)) {
    return { state: "ran", line: null, target: "<stdin>" };
  }

  const targets = _heredocTargets(cmd);
  if (targets.length) {
    const pyFile = /File "([^"]+)", line (\d+)/.exec(out);
    if (pyFile && targets.some((t) => _sameScriptPath(pyFile[1], t))) {
      return { state: "ran", line: Number(pyFile[2]), target: pyFile[1] };
    }
    for (const t of targets) {
      const named = new RegExp(`(?:${_escapeRe(t)}|${_escapeRe(t.split("/").pop())}): execution error:`).exec(out);
      if (named) return { state: "ran", line: null, target: t };
    }
  }
  return { state: null, line: null, target: null };
}

/** Redirect targets of every line that opens a heredoc (`cat > /tmp/a.py <<'EOF'`). */
function _heredocTargets(cmd) {
  if (typeof cmd !== "string" || cmd.length === 0) return [];
  const found = [];
  for (const line of cmd.split("\n")) {
    const at = line.indexOf("<<");
    if (at === -1) continue;
    const head = line.slice(0, at);
    const m = />{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))/.exec(head);
    const target = m && (m[1] || m[2] || m[3]);
    if (target && !target.startsWith("&") && target !== "/dev/null") found.push(target);
  }
  return found;
}

/** `python3 - <<'EOF'` / `node - <<EOF` / `bash -s <<EOF`: the body IS the program. */
function _heredocFeedsInterpreter(cmd) {
  if (typeof cmd !== "string" || cmd.length === 0) return false;
  return /\b(?:python[0-9.]*|node|bash|sh|zsh)\s+-?\s*<<\s*-?\s*['"]?[A-Za-z_]/.test(cmd);
}

function _escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `/private/tmp/deep_check.py` vs the `deep_check.py` the heredoc wrote. */
function _sameScriptPath(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  if (a === b || a.endsWith("/" + b) || b.endsWith("/" + a)) return true;
  return a.split("/").pop() === b.split("/").pop();
}

module.exports = {
  _heredocVerdict,
  _heredocTargets,
  _heredocFeedsInterpreter,
  _escapeRe,
  _sameScriptPath,
};
