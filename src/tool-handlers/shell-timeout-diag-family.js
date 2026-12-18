/* Extracted from shell-run-command.js — AME C591 monster-file campaign (2026-11-03).
 * Contents: shell timeout/diag helper family (band L15-328 @ 2258be8e5, byte-verbatim):
 * _timedOutCommands Map + _normalizeTimedCmd / _noteShellTimeout / _buildShellTimeoutMessage /
 * _spillDiag / _clampDiag / _cmdSignature / _cmdShape / _scanShellLine.
 * Geometry: flat CJS band cut (C583-C590 pattern); caller: shell-run-command.js
 * applyShellRunMixin destructure — mixin body references stay verbatim. */
const boundary = require("../runtime/util/boundary-fs");
const path = require("path");
const os = require("os");
const _getPath = require("../runtime/paths").getPath; // family-local (host scope not visible)

const _timedOutCommands = new Map(); // normalized cmd -> count (per agent process)

function _normalizeTimedCmd(cmd) {
  return String(cmd || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 300);
}
function _noteShellTimeout(cmd) {
  const k = _normalizeTimedCmd(cmd);
  const n = (_timedOutCommands.get(k) || 0) + 1;
  _timedOutCommands.set(k, n);
  if (_timedOutCommands.size > 300) _timedOutCommands.delete(_timedOutCommands.keys().next().value);
  return n;
}
// [debt CC33 2026-11-19, same-PR r140 re-pin] The two single owners below were
// relocated VERBATIM out of _buildShellTimeoutMessage (lineage anchor 2258be8e5
// unchanged; sha256 re-pinned same-PR, r204 pattern): every const expression,
// branch order and message text is byte-identical — only the address changed.
function _classifyTimeoutShape(cmd, partial, seconds, evidence, scan) {
  const { bufferingFinalStage, stdinStarvedFilter, suggestTimeoutSeconds } = require("../runtime/shell-timeout");
  // [P3-129] A zero-byte timeout whose command ends in a filter stage is a
  // buffering artefact, so clause (a) — "re-call with timeout: 300" — is exactly
  // the wrong move: it repeats the pipe that hid the output. Replace it only in
  // that shape; the scan note keeps precedence because it is measured.
  const noOut = !String(partial?.stdout ?? "").trim() && !String(partial?.stderr ?? "").trim();
  // [P3-142 2026-10-31] A filter with no file operand blocks on stdin forever,
  // so clause (a) must not offer a bigger timeout either — it would sit in the
  // same read for 300s. Named before the pipe rule: same line can be both.
  const starved = noOut ? stdinStarvedFilter(cmd) : null;
  const pipe = noOut && !starved ? bufferingFinalStage(cmd) : null;
  // [P3-178 2026-11-02] A shape that is MEANT to be slow (npm install, a build, an
  // explicit `sleep`) is the one case where more time is still a real answer, so
  // it keeps clause (a) — but only until the window is already long (below).
  const slowShape = !!suggestTimeoutSeconds(cmd);
  const zeroUndiagnosed = /NO OUTPUT AT ALL/.test(evidence) && !scan && !starved && !pipe && !slowShape;
  const windowSpent = seconds >= 300;
  return { scan, noOut, starved, pipe, slowShape, zeroUndiagnosed, windowSpent };
}

// [P3-178 2026-11-02] Clause (a) is advice, and an advice that the message two
// sentences above has just ruled out is worse than no advice: the model follows
// the lettered item and re-runs the same wait.
//  • ZERO BYTES (and not a scan/starved/pipe shape, which have their own
//    replacement already): the paragraph states "Raising the timeout alone
//    reproduces the same hang", then (a) offered exactly that.
//  • A WINDOW THE CALL ALREADY USED: (a) said "re-call with timeout: 300" to a
//    call that had already run 300/320/560/600s — at the ceiling it is a
//    downgrade, above 300 it is the same wait again.
// Fleet replay, 6 agents × 200 rows (2026-10-27..2026-11-01), 73 timeout rows,
// CURRENT code: 18 still carry that (a) — 13 zero-byte (Brian/David/Eric/Fay/
// GraceRoy, e.g. David's `node … --self-test --wait=25` and Chrome
// `--headless … --virtual-time-budget=8000`, both silently waiting on something
// that is not the clock) and 5 partial (David 600s, GraceRoy 600s/560s, Fay
// 300s ×2 — Fay's own output read `RESULT PASS` before the kill).
// [debt CC33 2026-11-19] Was a 7-branch nested ternary (21 cognitive points);
// now a flat first-match if-chain — branch ORDER and TEXTS byte-verbatim.
function _timeoutClauseA(shape, seconds) {
  if (shape.scan)
    return "(a) do NOT re-call this with a bigger timeout — see the measured note below, it says why more time cannot help; ";
  if (shape.starved)
    return `(a) \`${shape.starved.text}\` is a filter with no file operand — it blocks on stdin forever, so give it the path (or \`</dev/null\`); a bigger timeout just waits again; `;
  if (shape.pipe)
    return `(a) the trailing \`| ${shape.pipe.text}\` is what swallowed the output — re-run the same work writing straight to a log file instead of through the filter; `;
  if (shape.zeroUndiagnosed)
    return `(a) the CLOCK is not what failed here — this call produced zero bytes for the whole ${seconds}s, so re-calling it with more time waits on the very same thing; name the wait instead (stdin is not a TTY → add -y/--yes/--no-pager or \`</dev/null\`; a network call → \`curl --max-time\`; a held lock → whoever holds it); `;
  if (seconds >= 600)
    return "(a) this call already had the tool's 600s maximum window and still did not finish, so a bigger window does not exist — do not re-ask for time; ";
  if (shape.windowSpent)
    return `(a) this call already ran ${seconds}s — raising it (max 600) only helps if the partial output above shows it was still making progress; if that output was already the answer, use it and move on; `;
  return "(a) for long ops (npm install/test, builds, downloads) re-call with timeout: 300 (max 600); ";
}

function _buildShellTimeoutMessage(cmd, nth, seconds, partial) {
  // [P3-17] an AppleScript that hits the timeout is waiting on a human, not
  // running slow — "use timeout: 300" is actively wrong advice there.
  const { hangWarning, timeoutEvidence } = require("../runtime/shell-timeout");
  const { scanTimeoutAdvice } = require("../runtime/shell-scan-probe");
  const _hang = hangWarning(cmd);
  // [P3-104 2026-10-30] …and a broad filesystem scan that timed out is not a
  // long op either: 15 of the 40 fleet scan-timeouts had ALREADY been given the
  // 600s maximum. Clause (a) — "re-call with timeout: 300 (max 600)" — is the
  // one instruction those rows had already followed, so when the command is a
  // scan, (a) is replaced by the measured note instead of added to it.
  const _scan = scanTimeoutAdvice(cmd, { seconds });
  // [P3-32 2026-10-27] evidence before advice: the bytes exec already collected
  // used to be dropped here, so a timed-out run came back with instructions and
  // no facts (27/104 fleet failures / 6h). `partial` stays optional so the
  // message shape is unchanged for callers that have no streams.
  const _evidence = timeoutEvidence(partial && partial.stdout, partial && partial.stderr, cmd);
  const _shape = _classifyTimeoutShape(cmd, partial, seconds, _evidence, _scan);
  let base =
    `Command timed out after ${seconds} seconds.` +
    _evidence +
    " FIX: " +
    _timeoutClauseA(_shape, seconds) +
    "(b) or background it: nohup <cmd> > /tmp/task.log 2>&1 & then poll with tail -5 /tmp/task.log; " +
    "(c) split into smaller steps; " +
    "(d) full-disk find/grep is slow on macOS — use `mdfind -name <name>` (Spotlight, instant) " +
    "or scope the search to one project dir; if the target file/folder simply does not exist, " +
    "NOT-FOUND is the answer — stop searching.";
  if (_scan) base += " " + _scan;
  if (nth <= 1) return _hang ? base + " " + _hang : base;
  return (
    `⚠️ This EXACT command has now timed out ${nth} times — it will NOT succeed as written. ` +
    "DO NOT retry it unchanged. " +
    base +
    (_hang ? " " + _hang : "")
  );
}
// ───────────────────────────────────────────────────────────────────────────
// [P3-58 2026-10-29] A traceback's diagnosis is on its LAST line — and the
// head-only 500-char clamp threw it away.
// Fleet evidence (14h audit 2026-10-29 08:00, 1000 failure rows): 41 of the 182
// Python-traceback failures arrived with NO exception line at all — only
// `File "<string>", line 3` plus frames inside json/__init__.py or
// urllib/request.py. The agent cannot read `JSONDecodeError`, `KeyError`,
// `HTTPError 401`, so its only remaining move is another guess — which is the
// script-error class (45 rows, the biggest bucket in the fleet).
// Cause: `_realErr.substring(0, 500)`. Python prints the exception at the END,
// so a HEAD cut deletes exactly the part that names the failure. P1-10 already
// picked the TAIL for the empty-stderr path (`_outData.slice(-500)`); this is
// the same rule for the non-empty path. Head and tail are both kept, the middle
// (stdlib plumbing) is elided, and long text is spilled so nothing is lost.
const _DIAG_HEAD = 280;
const _DIAG_TAIL = 180;
const _DIAG_BUDGET = _DIAG_HEAD + _DIAG_TAIL + 40;
const _DIAG_SPILL_OVER = 2000; // below this the elided middle is only plumbing

/** Full diagnostics on disk when the text is long; "" when not worth a file. */
function _spillDiag(text) {
  if (text.length <= _DIAG_SPILL_OVER) return "";
  try {
    const _base = (_getPath && _getPath("workspace")) || os.homedir() + "/YOY/workspace";
    const _dir = path.join(_base, "output", new Date().toISOString().slice(0, 7), "shell-spill");
    boundary.mkdirp(_dir);
    const _file = path.join(
      _dir,
      "stderr-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".txt",
    );
    boundary.write(_file, text, "utf8");
    return _file;
  } catch {
    return ""; // spill must never break the result
  }
}

/**
 * Clamp diagnostics to the tool budget WITHOUT dropping the error line.
 * Inputs shorter than the budget are returned byte-identical (so every existing
 * short-stderr behaviour, and every hint that keys on it, is unchanged).
 * @param {string} text stderr / diagnostic text
 * @returns {string}
 */
function _clampDiag(text) {
  const s = String(text || "");
  if (s.length <= _DIAG_BUDGET) return s;
  let head = s.slice(0, _DIAG_HEAD);
  const nl = head.lastIndexOf("\n");
  if (nl > 120) head = head.slice(0, nl);
  let tail = s.slice(-_DIAG_TAIL);
  const nl2 = tail.indexOf("\n");
  if (nl2 >= 0 && nl2 < tail.length - 60) tail = tail.slice(nl2 + 1);
  const spilled = _spillDiag(s);
  const elided = s.length - head.length - tail.length;
  return (
    head +
    `\n[…] ${elided} chars elided (kept the END — that is where the error line is)` +
    (spilled ? ` full text: \`${spilled}\`` : "") +
    " […]\n" +
    tail
  );
}

/**
 * [P3-162 2026-11-01] Which step did the signature name?
 *
 * The signature used to be `error.message.split("\n")[0]` — line 1 of the
 * command, and nothing else. For a multi-line command line 1 is usually the
 * SETUP step (`cat > /tmp/x.js <<'EOF'`), while the step that actually failed
 * is the LAST one (`node /tmp/x.js`). Measured on the 1200-row fleet sample:
 * 214 failure rows came from multi-line commands and 205 of them carried a
 * signature naming only line 1 — so the model was pointed at a heredoc that
 * had already written its file, and (because the hint layer then reads that
 * same signature) was told to abandon a transport that worked. david
 * 2026-11-01T00:59:05Z is the exact shape: signature `cat > /tmp/x.js <<'EOF'`,
 * stderr the script's own `ABORT banner:` — i.e. the payload ran.
 * Single-line commands stay byte-identical (every hint and test keys on them).
 * @param {string} command the command as the model sent it
 * @param {string} message the exec() error.message
 * @returns {string} one-line signature: never more lines than before
 */
function _cmdSignature(command, message) {
  const msgFirst = String(message || "").split("\n")[0].substring(0, 120);
  const src = typeof command === "string" ? command : "";
  if (!src || src.indexOf("\n") === -1) return msgFirst;
  const lines = src.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length < 2) return msgFirst;
  const SIDE = 48;
  const head = lines[0].slice(0, SIDE);
  const shape = _cmdShape(lines);
  const steps = shape.steps;
  const between = steps.length - 2;
  // Keep the `Command failed: ` prefix node puts in front of the command.
  const prefix = msgFirst.startsWith("Command failed: ") ? "Command failed: " : "";
  const tailLine = steps.length > 1 ? steps[steps.length - 1].slice(0, SIDE) : "";
  // [P3-166] One step + a quoted body: `LAST STEP: "` would name the closing
  // quote on its own line, which is not a command. The body is not data that
  // got lost, it is the program — so say that instead of "it ends with its
  // heredoc body" (which is only true when the body really is a heredoc).
  const tail =
    tailLine && tailLine !== head
      ? `LAST STEP: ${tailLine} \u2014 a ${lines.length}-line command: the earlier lines usually succeed (they write the file), the LAST one is what ran and failed`
      : shape.payload
        ? `it ends with a quoted multi-line payload \u2014 bash ran that payload as ONE command (a string literal, newlines included), so the payload IS the failure: re-saving or re-splitting the same body reproduces it exactly`
        : `it ends with its heredoc body, so that body IS the failure \u2014 the heredoc did deliver it`;
  return `${prefix}${head} \u2026 ${between > 0 ? `(+${between} lines) ` : ""}${tail}`;
}

/**
 * The lines that bash actually EXECUTES. Two kinds of command text are DATA,
 * not steps: a heredoc body (terminator and everything between it and its
 * opener), and a quoted body that spans lines. A signature that named
 * `LAST STEP: EOF` — or `LAST STEP: "`, the closing quote of a `-c` payload on
 * its own line — would be its own false lead.
 *
 * [P3-166 2026-11-01] The heredoc half was P3-162; the quoted half was still
 * open, and it is the same bug one transport over. Measured on the fleet logs:
 *
 *     cd <dir> && python3 -c "
 *     import json
 *     m = json.load(open('data/calc-model-v3.json'))
 *     print('type:', type(m['conditions'][0]).__name__)
 *     "
 *
 * is ONE bash statement — inside "…" a newline is a literal character. Counted
 * line-by-line, the closing `"` became the last step, so fay
 * 2026-11-01T08:06:43Z and 08:36:37Z were both handed a signature reading
 * literally `LAST STEP: "` (a command that does not exist), with the line count
 * inflated by the payload and "the earlier lines usually succeed (they write
 * the file)" — which is false for a payload: nothing wrote a file, and no line
 * inside the string ran on its own. Two turns were spent re-sending the body.
 *
 * Bash's own rules decide what counts: inside '…' every byte is literal; inside
 * "…" only \\, \", \$, \` and newline are escaped; outside quotes \\ escapes
 * the next byte. A line is a step only where it carries text OUTSIDE a quote,
 * and its display form ends at the quote it opened — so the step is named
 * `python3 -c`, never `python3 -c "` and never a line of the payload.
 * @param {string[]} lines trimmed, non-blank command lines
 * @returns {{steps: string[], heredoc: boolean, payload: boolean}}
 */
/** The heredoc opener: `<<EOF`, `<<'EOF'`, `<<"EOF"`, and the tab-stripping `<<-`. */
const _HEREDOC_OPEN = /<<-?\s*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))/;

function _cmdShape(lines) {
  const steps = [];
  let skipUntil = null; // heredoc terminator still to come
  let quote = null; // an open quoted region ("…" or '…') spanning lines
  let heredoc = false;
  let payload = false;
  for (const line of lines) {
    if (skipUntil !== null) {
      if (line === skipUntil) skipUntil = null; // terminator — also not a step
      continue;
    }
    const inPayload = quote !== null;
    const scan = _scanShellLine(line, quote);
    quote = scan.quote;
    if (inPayload) {
      // The line began INSIDE the string literal. Whatever follows the closing
      // quote is the tail of the same statement, not a new step.
      payload = true;
      continue;
    }
    if (!scan.shell.trim()) {
      // The whole line is quoted text (first line of a payload is handled above).
      payload = true;
      continue;
    }
    const openedHere = scan.quote !== null && scan.quoteStart >= 0;
    steps.push((openedHere ? line.slice(0, scan.quoteStart) : line).trim());
    if (scan.quote !== null) payload = true; // quote opened and not closed here
    const open = _HEREDOC_OPEN.exec(line);
    if (open) {
      skipUntil = open[1] || open[2] || open[3];
      heredoc = true;
      quote = null; // the heredoc body is data, not a quoted region
    }
  }
  return { steps: steps.length ? steps : lines, heredoc, payload };
}

/**
 * Bash-faithful quote scan of ONE line, carrying an open quote across lines.
 * @param {string} line raw command line
 * @param {"\""|"'"|null} openQuote quote state inherited from the previous line
 * @returns {{shell: string, quote: "\""|"'"|null, quoteStart: number}} text that
 *   is outside quotes, the quote state at end of line, and the column where
 *   this line opened the still-open quote (-1 when it did not)
 */
function _scanShellLine(line, openQuote) {
  let quote = openQuote;
  let quoteStart = -1;
  let shell = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") i++; // \" \\ \$ \` — and a trailing \ eats the newline
      else if (ch === '"') quote = null;
      continue;
    }
    if (ch === "\\") {
      shell += ch;
      if (i + 1 < line.length) shell += line[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quoteStart = i;
      quote = ch;
      continue;
    }
    shell += ch;
  }
  return { shell, quote, quoteStart };
}

module.exports = { _normalizeTimedCmd, _noteShellTimeout, _buildShellTimeoutMessage, _clampDiag, _cmdSignature };
