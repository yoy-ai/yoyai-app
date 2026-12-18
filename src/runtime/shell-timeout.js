/**
 * shell-timeout.js — [P3-17 2026-10-27 fleet audit] the 120s default is right for
 * a probe and wrong for a build.
 *
 * 6h window: 15 of 94 failures were "Command timed out after 120 seconds", and
 * the commands were `npx vitest run`, repo-wide `grep -rn`, a full `find`, and
 * `npm install`. Every one of them is both (a) obviously longer than 120s and
 * (b) harmless to give more time, because the agent asked for it explicitly.
 * So when the caller passes no `timeout`, the shape of the command now picks it.
 *
 * The second half is the opposite mistake: an osascript that HANGS is not slow,
 * it is waiting for a human (permission dialog / modal). Telling the model to
 * "re-call with timeout: 300" would burn five more minutes producing the same
 * hang, so that case gets its own sentence.
 *
 * Rules stay conservative: only unmistakable long-running shapes get promoted,
 * and the promotion never exceeds the 600s clamp enforced by the executor.
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY NOTE (T2-BC wave-7, 2026-11-16) — 3 unsafe-regex reports below.
// Input is a shell command string the model is about to run: reachable, but the
// caller already owns arbitrary code execution, so this is a hang-risk question,
// not an escalation one. Each pattern is a single unanchored .test()/.matchAll()
// over one command string.
// Measured (node, best-of-3, adversarial inputs, 10k→160k chars, doubling):
//   SLOW_300[0] package work   0.01→0.21ms  x1.98 x1.99 x2.00 x2.00
//   SLOW_300[1] vitest         0.01→0.19ms  x1.98 x1.90 x2.00 x2.00
//   sleep-sum  /\bsleep\s+…/   0.01→0.19ms  x1.97 x1.98 x2.00 x2.00
// x~2.0 per doubling = linear, i.e. NO polynomial blow-up, on the worst shapes we
// could build (whitespace floods after a trigger word). Bounding is structural:
// every quantifier in these three is a single-class run with no nested quantifier
// over the same class, and the optional groups start with a literal (run / vitest).
// Rewrites were tried and rejected: moving the optional run before the mandatory
// \s+ (still reported), [ \t]+ narrowing (still reported), and dropping \s+ to a
// single \s would change behaviour on `npm run  test` (double space). Narrowing
// quantifiers does not change the star-height verdict (2026-11-16 00:32 lesson),
// so suppression is scoped to the exact lines. RE-MEASURE before removing.
// ─────────────────────────────────────────────────────────────────────────────
const SLOW_300 = [
  // eslint-disable-next-line security/detect-unsafe-regex -- single-class runs, optional group starts with literal `run` (SECURITY NOTE above)
  /\b(?:npx|npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|tests|ci|install|i|add|build|start)\b/, // package work
  // eslint-disable-next-line security/detect-unsafe-regex -- optional group starts with literal `npx`; no nested same-class quantifier (SECURITY NOTE above)
  /\b(?:npx\s+)?vitest\b/, // full suite (a filtered file arg is still fine at 300)
  /\bjest\b/,
  /\bplaywright\s+test\b/,
  /\bgit\s+(?:clone|fetch\s+--all)\b/,
  /\b(?:brew|pip3?|uv|gem|cargo)\s+(?:install|upgrade|add)\b/,
  /\b(?:curl|wget)\b[^|]*\s-(?:o|O)\b/, // downloads
  /\bffmpeg\b/,
  /\bgrep\s+-[a-zA-Z]*r/, // recursive grep — the 22:27Z record walked the whole repo
  /\b(?:pnpm|npm)\s+run\b/,
  /\bpython3?\b[^|;&]*\S+\.py\b/, // python script run — sleep-gapped verify sweeps/audits blow 120s [patch4 M2 2810]
  /\bpython3?\s+-\s*<</, // python heredoc via stdin — same class [patch4 M2 2810]
];

const SLOW_600 = [
  /(?:^|&&|;)\s*find\s+\/(?!tmp|private\/tmp)/, // whole-filesystem find
  /(?:^|&&|;)\s*(?:du|ls)\s+-[a-zA-Z]*\s*\/(?!tmp)/, // whole-filesystem du/ls
  /\bgit\s+gc\b/,
];

/**
 * @param {string} command the shell command about to run
 * @returns {number|null} suggested seconds, or null to keep the 120s default
 */
function suggestTimeoutSeconds(command) {
  const c = String(command || "");
  if (!c.trim()) return null;
  let s = null;
  for (const re of SLOW_600) {
    if (re.test(c)) {
      s = 600;
      break;
    }
  }
  if (s === null) {
    for (const re of SLOW_300) {
      if (re.test(c)) {
        s = 300;
        break;
      }
    }
  }
  // [P3-104 2026-10-30] A command that literally sleeps N seconds cannot finish
  // inside a 120s window — that is arithmetic, not a slow machine, and no rule
  // above notices it. Fleet: `sleep 240 && tail -6 /tmp/c434-gate.log && …`
  // (EvalInstance 2026-10-29T00:33:15Z and 11:27:43Z) both died at 120s after
  // burning the full window doing exactly what they were told to do.
  // eslint-disable-next-line security/detect-unsafe-regex -- fraction group is dot-anchored, so \d+ runs cannot be split two ways (SECURITY NOTE above)
  const slept = Array.from(c.matchAll(/\bsleep\s+(\d+(?:\.\d+)?)/g)).reduce((a, m) => a + Number(m[1]), 0);
  if (slept >= 90) {
    const need = Math.ceil(slept) + 60; // the sleep plus room for the rest of the line
    if (need > (s === null ? 120 : s)) s = Math.min(600, need);
  }
  return s;
}

/**
 * A timed-out AppleScript is usually not slow — it is blocked on a dialog.
 * @param {string} command
 * @returns {string} "" when the command is not AppleScript
 */
function hangWarning(command) {
  const c = String(command || "");
  if (!/\bosascript\b|\btell\s+application\b|\bSystem Events\b/i.test(c)) return "";
  return (
    "NOTE: this is an AppleScript call, and an AppleScript timeout is normally a " +
    "dialog waiting for a human (Automation/Accessibility permission prompt, or a " +
    "modal sheet in the target app) — NOT a slow script. Raising the timeout will " +
    "hang for just as long. Ask the user to answer the prompt on screen, or switch " +
    "to a non-Apple-Events route (CDP/browser tools, CLI)."
  );
}

// ── [P3-32 2026-10-27 fleet audit] partial output on timeout ─────────────────
// 6h window: 27 of 104 failures were shell_exec timeouts — the single largest
// class, ahead of exit-nonzero (19) and missing-file (15). All 27 resolved with
// ONLY the FIX advice: `exec` passes the bytes it already collected in its
// callback, but the timeout branch resolved `{success:false, error}` and threw
// stdout/stderr away. After a 120s wait the model was blind — it could not tell
// "npm test went red at case 40" from "curl stalled with no bytes at all", so
// it either re-ran the identical command or guessed. This is the same defect
// P1-10 fixed for exit!=0; the timeout path was left behind.
//
// Two shapes matter, and they must say different things:
//   output present  -> show the tail, label it PARTIAL (the run never finished)
//   zero bytes      -> the command HUNG (stdin prompt / dead network / lock);
//                      raising the timeout reproduces it exactly
//
// [P3-129 2026-10-31] …unless the command ENDS IN A PIPE. Then zero bytes is a
// measurement artefact, not a fact about the command. Fleet sample (600 rows,
// 3 agents): 33 `Command timed out after` rows, 19 with zero bytes captured,
// and **15 of those 19** ended in a text filter (`| head -5`, `| tail -5`, …).
// Why: the tool captures stdout through a PIPE, not a TTY, so the filter stage
// runs with block buffering (4 KB) and flushes only when it EXITS — the kill
// arrives first. Producer and filter can both be perfectly healthy and the row
// still says "NO OUTPUT AT ALL". Real rows: Fay 01:31Z `python3 deploy_pages.py
// 2>&1 | tail -5` (300s, zero bytes) and GraceRoy 01:30Z `mdfind … | head -10;
// find … | head -10` (600s, only the `---` echo between stages got through).
// The old text asserted "so it HUNG rather than ran slowly" — a false diagnosis
// for 79% of zero-byte timeouts, and it sends the model to "add --yes / raise
// the timeout" when the fix is "stop filtering the output you need".
//
// [P3-142 2026-10-31] …and there is a third shape, the one the pipe rule cannot
// see: a filter started with NO file operand. `grep -c mojibake` has its pattern
// but no path, so it reads STDIN — and in this tool stdin is a pipe nothing ever
// closes, so the read never returns. Fleet row (HugoDay 2026-10-31T06:09:25Z,
// 120s, zero bytes):
//   echo "file: $(grep -c mojibake $(true); grep -c $'\xc3\xa2' …/f.cjs 2>/dev/null || echo 0)"; head -30 …/f.cjs
// `$(true)` expands to nothing, so grep is left with a pattern and no file; it
// blocks, the enclosing `$( )` never returns, the `echo` never prints, and the
// whole line dies at the kill — after which the generic text blamed "interactive
// input / dead network / held lock" and offered `timeout: 300`, which reproduces
// the 120s wait exactly. The tell is in the command, not in the clock: verified
// against an open stdin pipe (grep sits until killed; the same grep with a path
// returns instantly).
const EVIDENCE_TAIL = 700; // chars per stream — enough for a traceback tail

// Stages that buffer before writing: they must read their input (tail, sort,
// wc) or at least flush at exit (head, grep, sed, awk, cut). Streaming stages
// (cat, tee) are deliberately absent — `| cat` really does pass bytes through.
const _BUFFERING_STAGES = new Set([
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "sort",
  "uniq",
  "wc",
  "awk",
  "sed",
  "cut",
  "tr",
  "jq",
  "column",
  "nl",
  "od",
  "hexdump",
  "xxd",
  "base64",
  "iconv",
  "paste",
  "join",
  "comm",
  "diff",
  "expand",
  "fold",
  "fmt",
  "strings",
  "tac",
  "shuf",
]);

/** Heredoc bodies are DATA — a `|` inside one is not a pipeline. */
function _stripHeredocBodies(command) {
  const out = [];
  let term = null;
  let dash = false;
  for (const line of String(command || "").split("\n")) {
    if (term) {
      const probe = dash ? line.replace(/^\t+/, "") : line;
      if (probe.trim() === term) term = null;
      continue;
    }
    out.push(line);
    const m = line.match(/<<(-?)\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/);
    if (m) {
      dash = m[1] === "-";
      term = m[3];
    }
  }
  return out.join("\n");
}

/** Split on real pipes only; null when quoting cannot be resolved (never guess). */
function _pipeStages(command) {
  const c = _stripHeredocBodies(command);
  const stages = [];
  let cur = "";
  let q = null;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) {
      cur += ch;
      if (ch === "\\" && q === '"') {
        cur += c[i + 1] === undefined ? "" : c[i + 1];
        i++;
      } else if (ch === q) q = null;
      continue;
    }
    if (ch === "\\") {
      cur += ch + (c[i + 1] === undefined ? "" : c[i + 1]);
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      cur += ch;
      continue;
    }
    if (ch === "|") {
      if (c[i + 1] === "|") {
        cur += "||"; // logical OR, not a pipeline
        i++;
        continue;
      }
      stages.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (q) return null; // unterminated quote
  stages.push(cur);
  return stages;
}

/**
 * Name the filter stage that swallowed a timed-out run's output.
 * @param {string} command the command that timed out
 * @returns {{stage: string, text: string}|null} null when output was not piped
 */
function bufferingFinalStage(command) {
  const stages = _pipeStages(command);
  if (!stages || stages.length < 2) return null;
  const last = stages[stages.length - 1];
  if (/\s>\s*\S/.test(last) || /[^>]>>?[^>]/.test(last)) return null; // redirected to a file, not our pipe
  const first = last.split(/&&|\|\||;/)[0].trim();
  const tok = first.split(/\s+/).filter(Boolean);
  while (tok.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok[0])) tok.shift(); // VAR=x cmd
  if (!tok.length) return null;
  const base = tok[0].split("/").pop();
  if (!_BUFFERING_STAGES.has(base)) return null;
  if (tok.includes("-u") || tok.includes("--line-buffered") || /\bstdbuf\b/.test(first)) return null;
  return { stage: base, text: first.slice(0, 60) };
}

// ── [P3-142] filters that read STDIN when they get no file operand ──────────
// Value = how many non-flag operands the tool needs before it stops reading
// stdin (grep/sed/awk/jq take a pattern/script first, then files).
const _STDIN_READERS = new Map([
  ["grep", 1],
  ["egrep", 1],
  ["fgrep", 1],
  ["sed", 1],
  ["awk", 1],
  ["jq", 1],
  ["cut", 0],
  ["sort", 0],
  ["uniq", 0],
  ["wc", 0],
  ["head", 0],
  ["tail", 0],
  ["cat", 0],
  ["tr", 0],
  ["iconv", 0],
  ["base64", 0],
  ["od", 0],
  ["nl", 0],
  ["paste", 0],
  ["tac", 0],
  ["strings", 0],
  ["column", 0],
  ["expand", 0],
  ["fold", 0],
  ["fmt", 0],
  ["shuf", 0],
  ["xxd", 0],
  ["hexdump", 0],
]);

const _CMD_WRAPPERS = new Set(["sudo", "command", "env", "time", "nohup", "exec", "builtin"]);

// Single owner of the character classes that end a segment without a piped stdin.
const _SEGMENT_BREAKS = new Set([";", "\n", "`", "(", ")"]);
const _SUBST_IN_DQ = new Set(["`", "(", ")"]);

/** Single owner of segment emission: push accumulated text, reset state. */
function _flushSegment(s, next) {
  s.out.push({ text: s.cur, piped: s.piped });
  s.cur = "";
  s.piped = next === true;
}

/** One scanner step inside a quote; returns the index the loop resumes from. */
function _quotedStep(c, i, s) {
  const ch = c[i];
  // Inside double quotes `$( … )` still RUNS, so the scanner must descend into
  // it; single-quoted text is literal, so only `"` qualifies.
  if (s.q === '"' && ch === "$" && c[i + 1] === "(") {
    _flushSegment(s, false);
    return i + 1;
  }
  if (s.q === '"' && _SUBST_IN_DQ.has(ch)) {
    _flushSegment(s, false);
    return i;
  }
  s.cur += ch;
  if (ch === "\\" && s.q === '"') {
    s.cur += c[i + 1] === undefined ? "" : c[i + 1];
    return i + 1;
  }
  if (ch === s.q) s.q = null;
  return i;
}

/** One scanner step outside quotes; returns the index the loop resumes from. */
function _unquotedStep(c, i, s) {
  const ch = c[i];
  const nxt = c[i + 1];
  if (ch === "\\") {
    s.cur += ch + (nxt === undefined ? "" : nxt);
    return i + 1;
  }
  if (ch === '"' || ch === "'") {
    s.q = ch;
    s.cur += ch;
    return i;
  }
  // `&&` is logical and `&` is a job separator, but `2>&1` keeps its `&`.
  if (ch === "&" && nxt !== ">") {
    _flushSegment(s, false);
    return nxt === "&" ? i + 1 : i;
  }
  // A bare `|` pipes stdin into the next stage; `||` is logical and breaks that.
  if (ch === "|" && nxt !== "|") {
    _flushSegment(s, true);
    return i;
  }
  if (ch === "|" || _SEGMENT_BREAKS.has(ch) || (ch === "$" && nxt === "(")) {
    _flushSegment(s, false);
    return ch === "|" || ch === "$" ? i + 1 : i;
  }
  s.cur += ch;
  return i;
}

/**
 * Split a command line into its simple commands, quote-aware, descending into
 * `$( … )` and backticks. `piped` marks a segment whose stdin comes from the
 * previous stage of a real pipeline. Returns null when quoting cannot be
 * resolved (never guess).
 */
function _simpleCommands(command) {
  const c = _stripHeredocBodies(command);
  const s = { out: [], cur: "", q: null, piped: false };
  for (let i = 0; i < c.length; i++) {
    i = s.q ? _quotedStep(c, i, s) : _unquotedStep(c, i, s);
  }
  if (s.q) return null;
  _flushSegment(s, false);
  return s.out;
}

/** Quote-aware whitespace tokenizer; keeps flags/quotes, drops empty tokens. */
function _tokens(seg) {
  const toks = [];
  let cur = "";
  let q = null;
  let has = false;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (q) {
      cur += ch;
      if (ch === "\\" && q === '"') {
        cur += seg[i + 1] === undefined ? "" : seg[i + 1];
        i++;
      } else if (ch === q) q = null;
      continue;
    }
    if (ch === "\\") {
      cur += ch + (seg[i + 1] === undefined ? "" : seg[i + 1]);
      has = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      cur += ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has) {
        toks.push(cur);
        cur = "";
        has = false;
      }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (has) toks.push(cur);
  return toks;
}

/**
 * Name a filter in this command that will block on stdin forever because it was
 * given no file operand (and no pipe feeds it). Null when there is none.
 * @param {string} command
 * @returns {{stage: string, text: string}|null}
 */
function stdinStarvedFilter(command) {
  const segs = _simpleCommands(String(command || ""));
  if (!segs) return null;
  for (const seg of segs) {
    if (seg.piped) continue; // a pipeline stage is fed by its producer
    const text = String(seg.text || "").trim();
    if (!text) continue;
    if (text.includes("<")) continue; // </dev/null, << heredoc, <<< herestring: stdin is fed
    const toks = _tokens(text);
    while (toks.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[0]) || _CMD_WRAPPERS.has(toks[0]))) {
      toks.shift();
    }
    if (!toks.length) continue;
    const base = toks[0].split("/").pop();
    if (!_STDIN_READERS.has(base)) continue;
    let operands = 0;
    for (let i = 1; i < toks.length; i++) {
      const t = toks[i];
      if (t === "-") continue; // a bare `-` already means "read stdin" — nothing to fix
      if (t.startsWith("-")) continue;
      operands++;
    }
    if (operands <= _STDIN_READERS.get(base)) return { stage: base, text: text.slice(0, 70) };
  }
  return null;
}

function _tailBlock(text, label) {
  const s = String(text || "");
  if (!s.trim()) return "";
  let t = s;
  if (s.length > EVIDENCE_TAIL) {
    t = s.slice(-EVIDENCE_TAIL);
    const nl = t.indexOf("\n"); // drop the half-line the slice cut
    if (nl >= 0 && nl < t.length - 1) t = t.slice(nl + 1);
    t = "…(truncated)\n" + t;
  }
  return `${label}:\n${t.trimEnd()}`;
}

// stdin is never a TTY here, so a password prompt / [y/n] question reads EOF and
// the child sits until the kill. Cheap fingerprint, only used to add one line.
const _INTERACTIVE_RE = /(password|passphrase|enter .{0,20}:|press any key|\[y\/n\]|\(y\/n\)|continue\?|are you sure)/i;

/**
 * Evidence block appended to a shell_exec timeout error.
 * @param {string} stdout bytes collected before the kill
 * @param {string} stderr bytes collected before the kill
 * @param {string} [command] the command that timed out — enables the pipe-buffering diagnosis
 * @returns {string} "" only if the caller passed no streams at all
 */
function timeoutEvidence(stdout, stderr, command) {
  if (stdout === undefined && stderr === undefined) return "";
  const err = _tailBlock(stderr, "stderr");
  const out = _tailBlock(stdout, "stdout");
  if (!err && !out) {
    // The starved-filter case is checked FIRST because
    // it is the only zero-byte shape this line can name mechanically, and the
    // same command can also end in a filter (HugoDay's row ends in `head -30`).
    const starved = stdinStarvedFilter(command);
    if (starved) {
      return (
        "\n\nNO OUTPUT AT ALL before the kill — and this line contains a command that cannot " +
        `finish: \`${starved.text}\` is a text filter started with NO file operand, so it reads STDIN, ` +
        "and stdin here is a pipe that nothing closes until the parent exits. The read never returns, " +
        "and everything after it waits too — that is why the window produced zero bytes." +
        "\nFix the filter, not the timeout: pass the file explicitly (a path after the " +
        "pattern/script, e.g. `grep -c mojibake /path/to/file`), or close stdin with `</dev/null` " +
        "when no input is expected. A bigger timeout re-runs the same wall."
      );
    }
    const pipe = bufferingFinalStage(command);
    if (pipe) {
      return (
        "\n\nNO OUTPUT AT ALL before the kill — but that is NOT proof it hung. This command ends in " +
        `\`| ${pipe.text}\`, and a filter stage writes into the tool's stdout PIPE (not a TTY), so it ` +
        "keeps its output in a 4 KB block and flushes only when it exits — the kill came first. The " +
        "producer may have been running fine for the whole window.\n" +
        "One probe tells the two apart: re-run the same work WITHOUT the pipe, straight to a file — " +
        "`… > /tmp/run.log 2>&1 &` — then poll `tail -5 /tmp/run.log`. Log grows ⇒ it was progress " +
        "hidden by buffering (leave it backgrounded); log still empty ⇒ it really is stuck (interactive " +
        "prompt / dead network / held lock), and more timeout will not help."
      );
    }
    return (
      "\n\nNO OUTPUT AT ALL before the kill — the command produced zero bytes for the whole window, " +
      "so it HUNG rather than ran slowly. Usual causes: it is waiting on interactive input and stdin " +
      "is not a TTY (add -y/--yes/--no-pager or redirect </dev/null), a network call with no client " +
      "timeout (add curl --max-time), or a lock held by another process. Raising the timeout alone " +
      "reproduces the same hang."
    );
  }
  const joined = [err, out].filter(Boolean).join("\n");
  const _promptHint = _INTERACTIVE_RE.test(joined)
    ? "\nThis looks like an interactive prompt — stdin is not a TTY here, so the child waits forever. " +
      "Re-run it with non-interactive flags or pipe the answer in."
    : "";
  return (
    "\n\nPARTIAL output captured before the kill (the command was still running — this is NOT its final " +
    "result, read it as evidence of how far it got):\n" +
    joined +
    _promptHint +
    "\nDecide the next step from this output instead of re-running the same command blind."
  );
}

module.exports = {
  suggestTimeoutSeconds,
  hangWarning,
  timeoutEvidence,
  bufferingFinalStage,
  stdinStarvedFilter,
  EVIDENCE_TAIL,
};
