/**
 * shell-preflight/pipes.js — pipe-swallow hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _curlSilenceToken } = require("./stderr-silence");
const { _LOOPBACK_HOST } = require("./ssh");

/**
 * Indexes of `|` that are REAL pipe operators (not inside quotes, not `||`).
 * @param {string} cmd raw command
 * @returns {number[]}
 */
function _topLevelPipes(cmd) {
  const s = String(cmd || "");
  const out = [];
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quote !== "'") {
      i++; // escaped char: never a delimiter
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "|") {
      if (s[i + 1] === "|") {
        i++; // `||` is a boolean operator, not a pipe
        continue;
      }
      out.push(i);
      if (s[i + 1] === "&") i++; // `|&` — still a pipe
    }
  }
  return out;
}

/**
 * The last stage must be a data interpreter, else we cannot say which step died.
 *
 * SECURITY NOTE (T2-BC, security/detect-unsafe-regex): star height is 2 (outer
 * assignment loop over an inner `\S*\s+`), so the rule fires, but it is
 * measurably LINEAR. Probed at 8kB/16kB/32kB with the shapes that would expose a
 * real blowup — `a=`*n+"!", `a=b `*n+"!", "a"*n+"=", `a=`*n+"a=b",
 * single `VAR=` + long word run: growth x1.95–x2.28 every time (32kB ≈
 * 0.07–0.19ms). `\w*` cannot cross the literal `=` that follows it, and
 * `\S*`/`\s+` are disjoint, so each repetition has exactly one viable split.
 * Re-measure if the shape changes.
 */
// eslint-disable-next-line security/detect-unsafe-regex
const _PIPE_RIGHT_INTERP = /^(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*\/)?(python3?|node|nodejs|jq|perl|ruby)\b/;

/** Zero bytes arrived on stdin — the only proof this diagnosis is allowed to use. */
const _EMPTY_STDIN_PROOF =
  /Expecting value: line 1 column 1 \(char 0\)|Unexpected end of JSON input|premature end of input/i;

/**
 * Diagnose "the pipeline's last stage got empty stdin because the step before
 * the pipe failed, and bash only reported the last stage's status".
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {string|null}
 */
function _pipeSwallowedUpstream(cmd, out) {
  const s = String(out || "");
  const src = String(cmd || "");
  if (!s || !src) return null;
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(s)) return null; // not a producer failure
  if (!_EMPTY_STDIN_PROOF.test(s)) return null; // no measurement → no claim
  const pipes = _topLevelPipes(src);
  if (pipes.length === 0) return null;
  const at = pipes[pipes.length - 1];
  const right = src.slice(at + 1).trim();
  const m = _PIPE_RIGHT_INTERP.exec(right);
  if (!m) return null; // last stage is grep/head/tee/… — the parse error is not a parse stage
  const interp = m[1];
  const left = src.slice(0, at).trim();
  if (!left) return null;
  const shown = left.length > 220 ? left.slice(0, 220) + "…" : left;
  // Two different proofs of the same fact: python measures it as `char 0`, node/jq
  // as `Unexpected end of JSON input`. Never quote a signature that is not there.
  const proof = /\(char 0\)/.test(s)
    ? `Zero bytes on stdin (\`char 0\`) proves \`${interp}\` received NOTHING: there was no payload to mis-parse.`
    : `\`Unexpected end of JSON input\` means the stream ended before any JSON arrived — the step feeding \`${interp}\` wrote nothing.`;
  const parts = [
    `bash reports only the LAST stage's exit status for a pipeline, so this traceback belongs to \`${interp}\` while the step left of the \`|\` — \`${shown}\` — is what actually failed. ` +
      proof,
    `Run that left step ALONE with its own status (\`${shown}; echo EXIT=$?\`) and read that stderr, then re-add the \`|\` only once it prints data.`,
  ];
  const silenced = _curlSilenceToken(left);
  const devnull = /(?:2|&)>\s*\/dev\/null/.test(left);
  if (silenced || devnull) {
    parts.push(
      `That step also threw its own diagnostic away (${[silenced ? `\`${silenced}\`` : null, devnull ? "`2>/dev/null`" : null].filter(Boolean).join(" + ")}), so only empty stdin survived — drop that token and keep everything else the same` +
        (silenced ? " (`-s` → `-sS` prints the error line and changes no exit code)." : "."),
    );
  }
  // SECURITY NOTE (T2-BC, security/detect-unsafe-regex): measured LINEAR —
  // 8kB→32kB growth x1.88 (plain host run) and x1.95 (`https://` + `[` + run),
  // 32kB ≈ 0.015–0.043ms. Both host branches are single `+` classes and the
  // host class excludes `:`, so the optional `:port` cannot be split two ways.
  // eslint-disable-next-line security/detect-unsafe-regex
  const url = /https?:\/\/(\[[^\]]+\]|[^\s/:'"<>]+)(?::(\d+))?/i.exec(left);
  if (url && _LOOPBACK_HOST.test(url[1])) {
    const port = url[2] || (/^https:/i.test(url[0]) ? "443" : "80");
    parts.push(
      `If that step is a loopback request (${url[1]}:${port}), a refused connect means nothing is listening on that port RIGHT NOW — re-running this same pipeline cannot change that answer.` +
        (port === "9222"
          ? " Port 9222 is Chrome's DevTools port: YOY's own `web_*` tools call `ensureChromeWithDebug()` and LAUNCH Chrome, a hand-rolled curl never does."
          : ""),
    );
  }
  return parts.join(" ");
}

module.exports = {
  _topLevelPipes,
  _PIPE_RIGHT_INTERP,
  _EMPTY_STDIN_PROOF,
  _pipeSwallowedUpstream,
};
