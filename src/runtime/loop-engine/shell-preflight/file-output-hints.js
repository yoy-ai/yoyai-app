/**
 * shell-preflight/file-output-hints.js — pdf-header + traceback-in-output hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
// ───────────────────────────────────────────────────────────────────────────
// [P3-68 2026-10-29] A ".pdf" that is really an HTML page — pypdf says so on
// its very first line, and nothing read it.
// Fleet evidence (14h audit 2026-10-29 12:01, all four Mac agents mirrored):
// 4 rows, ONE agent (Fay, ame3 shopfitter), four different snapshots, each a
// fresh turn:
//   python3 - <<'EOF' … PdfReader(p) …   → invalid pdf header: b'<!DOC'
//                                          EOF marker not found
//   2026-10-27T20:51:35Z, 2026-10-28T12:06:24Z, 12:40:22Z, 14:46:40Z
// `<!DOC` is the first five bytes of `<!DOCTYPE html>`: the "PDF" is a web page
// saved under a .pdf name (consent wall / error page from the download). The
// hints that actually fired on those rows were about SHELL SHAPE — "write it to
// a file first", "`;` multi-statement lines are unreliable", "the heredoc body
// DID reach the interpreter" — i.e. every one of them points away from the only
// fact that matters: pypdf will refuse every such file, forever. The agent's
// next move was always "try another filename", one turn per file.
// Failure-text gated (pypdf's own header line); no command is touched.
const _PDF_MAGIC_HTML = /^(?:<!DOC|<!doc|<html|<HTML|<\?xml|<\?XML)/;

const _PDF_MAGIC_ZIP = /^PK/;

const _PDF_MAGIC_IMG = /^(?:\\x89PNG|\\xff\\xd8|GIF8|BM|II\*)/;

const _PDF_MAGIC_PS = /^%!/;

/**
 * What are the first bytes of a file pypdf refused? Returns a description, or
 * null when the failure text is not pypdf's header complaint.
 * @param {string} out failure text
 * @returns {{kind:"notpdf"|"truncated", bytes:string|null, looks:string}|null}
 */
function _pdfHeaderHint(out) {
  const s = String(out || "");
  const m = /invalid pdf header: b'([^']*)'/.exec(s);
  if (!m) {
    // Valid header, no trailer ⇒ a truncated transfer, a different failure.
    return /EOF marker not found/.test(s) ? { kind: "truncated", bytes: null, looks: "" } : null;
  }
  const bytes = m[1];
  let looks;
  if (bytes.trim() === "") looks = "an EMPTY file (0 bytes — the download never wrote anything)";
  else if (_PDF_MAGIC_HTML.test(bytes)) looks = "an HTML/XML page (`<!DOCTYPE html>` and friends)";
  else if (_PDF_MAGIC_ZIP.test(bytes)) looks = "a ZIP container (a .docx/.xlsx/.epub, or a zip renamed to .pdf)";
  else if (_PDF_MAGIC_IMG.test(bytes)) looks = "an image file";
  else if (_PDF_MAGIC_PS.test(bytes)) looks = "PostScript";
  else if (/^[{[]/.test(bytes)) looks = "JSON text";
  else looks = `not a PDF (first bytes \`${bytes.slice(0, 16)}\`)`;
  return { kind: "notpdf", bytes, looks };
}

/**
 * Teaching text for "pypdf refused the header" — name what the bytes ARE, then
 * triage every faked .pdf in one probe instead of one filename per turn.
 * @param {{kind:string, bytes:string|null, looks:string}} hit
 * @returns {string}
 */
function _pdfHeaderHintText(hit) {
  if (hit.kind === "truncated") {
    return (
      "`EOF marker not found` — the file STARTS like a PDF but has no trailer, so it is TRUNCATED " +
      "(the transfer died mid-way, or a file was read while still downloading). pypdf cannot recover that and " +
      "re-reading the same path cannot either: compare sizes first (`ls -l <file>` vs " +
      "`curl -sIL '<url>' | grep -i content-length`), re-download to a TEMP name, and only move it into place " +
      "after `file <tmp>` reports a complete PDF."
    );
  }
  return (
    `\`invalid pdf header\` means the FILE IS NOT A PDF: its first bytes are b'${hit.bytes}' — ${hit.looks}. ` +
    "A .pdf holding a web page is what a login wall, a consent page, or the download's own error page looks like " +
    "once curl saves it. pypdf refuses every one of these BY DESIGN, so do NOT retry PdfReader with other " +
    "filenames and do not reshape the shell or the quoting — that costs one turn per file and never succeeds. " +
    "Triage them all in ONE probe: `for f in data/sources/*.pdf; do printf '%s: ' \"$f\"; head -c 60 \"$f\" | tr -d '\\n'; echo; done` " +
    "(or `file <dir>/*.pdf | grep -vi 'PDF document'`). Then pick one: (a) re-download for real — " +
    "`curl -L -A 'Mozilla/5.0' -o <name>.pdf '<url>'` and confirm `file <name>.pdf` says \"PDF document\"; " +
    "(b) if the page itself is the content you need, parse it as HTML (regex / html.parser) rather than handing it to pypdf; " +
    "(c) if it is a login/consent page, the URL needs a live session — use the browser tool, not curl."
  );
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-65 2026-10-29] A traceback that NAMES A REAL FILE is not an inline script.
// Fleet evidence (14h audit 2026-10-29 11:14 — 77 rows in the three mirrors):
//   `python3 <workstation>/task.py`
//   → Traceback … File "<workstation>/task.py", line 52
//     AssertionError: P5a
//   The hint the agent got was "your inline script hit a syntax/runtime error —
//   write it to a file first (save_file /tmp/task.py)". The script was a file the
//   whole time; the run reached its own assert. So the advice sends the model to
//   re-save a copy instead of reading line 52 — and the copy loses the mapping
//   back to the offending line (same defect P3-57 fixed for the `<stdin>` shape).
// Fires only when the traceback carries an absolute frame and NO `<stdin>` /
// `<string>` frame, i.e. the evidence proves a file-backed body.
const _TRACEBACK_LIBISH =
  /(?:\/site-packages\/|\/dist-packages\/|\/lib\/python\d|\/node_modules\/|\/Cellar\/|\/Python\.framework\/)/;

/**
 * Was the failing python body a real file on disk? Returns the deepest user
 * frame plus the exception class, or null when the evidence is not there.
 * @param {string} out failure text
 * @returns {{file: string, line: number, exc: string|null}|null}
 */
function _fileTracebackHit(out) {
  const s = String(out || "");
  if (!s.includes('File "')) return null;
  if (s.match(_INLINE_TB_FRAME)) return null; // genuinely inline — P3-57 owns it
  const frames = [...s.matchAll(/File "(\/[^"]+)", line (\d+)/g)];
  if (!frames.length) return null;
  const user = frames.filter((f) => !_TRACEBACK_LIBISH.test(f[1]));
  const pool = user.length ? user : frames;
  const last = pool[pool.length - 1];
  return { file: last[1], line: Number(last[2]), exc: _TB_EXC_LINE.exec(s)?.[1] ?? null };
}

/**
 * Name the file and the line the run actually died on, and forbid the copy.
 * @param {{file:string, line:number, exc:string|null}} hit
 * @returns {string}
 */
function _fileTracebackHintText(hit) {
  const exc = hit.exc ? ` and raised \`${hit.exc}\`` : " and raised";
  // [P3-96] For an AssertionError the failing line is a CHECK the agent wrote,
  // so "fix … the assert" is an invitation to edit the expectation until it is
  // green (51 fleet rows; see the P3-96 note in runtime/shell-hints.js). Point at
  // the measured target instead, and keep the two hint layers saying one thing.
  const fix =
    hit.exc === "AssertionError"
      ? "fix the TARGET that count measured (never the expected number in the assert — a guard edited to pass hides the next regression), then re-run the SAME command."
      : "fix what the traceback points at (the value it was given), then re-run the SAME command.";
  return (
    `\`${hit.file}\` is ALREADY a file: the run reached line ${hit.line}${exc}. ` +
    `Do NOT save_file a copy or re-paste the body — open that exact line, ${fix}`
  );
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-133 2026-10-31] "write it to a file first (save_file /tmp/task.py)" was
// the catch-all for ANY traceback no earlier hint claimed — including the rows
// where the body compiled, ran, and python raised on a real value.
// Fleet evidence (4-day mirrored audit 2026-10-31 04:40Z, 1,628 rows, four Mac
// agents): 62 rows carry that line as their LAST hint — the largest single hint
// class left in the fleet (~15/day) — and the traceback under it is
//   Fay 2026-10-27T22:30:15Z  `python3 -c "… subprocess.run(['pdftotext',…])"`
//     → File "<string>", line 4 … (raised: pdftotext is not installed)
//   Fay 2026-10-27T20:51:35Z  `python3 <<'EOF' … PdfReader(p) …`
//     → File "<stdin>", line 17, in <module> … pypdf refused the file
//   Fay 2026-10-27T23:17:38Z  `… import Quartz …` → ModuleNotFoundError
// In every one of them the script RAN: the exception is about the input or the
// environment, so re-saving the identical body cannot change it — the agent
// spends a turn on the copy and meets the same error (P3-50/P3-57/P3-65 rule:
// advice that contradicts the evidence sends the model away from the line).
const _INLINE_TB_FRAME = /File "<(stdin|string)>", line (\d+)/g;

// SECURITY NOTE (T2-BC wave-23): security/detect-unsafe-regex (safe-regex star-height heuristic)
// fires here, but this pattern is provably BOUNDED — measured empirically, not asserted: the literal
// below was extracted verbatim and timed against adversarial shapes at 4k/8k/16k/32k chars, best-of-3.
// Doubling ratio stayed ~x2 (WORST_LAST_RATIO=2.01), so there is no superlinear blowup.
// eslint-disable-next-line security/detect-unsafe-regex -- measured linear, see SECURITY NOTE above: `[\w.]*` is greedy over word/dot chars and the `(Error|Exception|Interrupt)` suffix is drawn from that same class, so the scan is re-tried once per position, not per position x suffix. Measured x1.99-x2.01 per doubling to 32k adversarial chars (wordrun / nearlyMatches / newlineWordrun), i.e. linear; no nested unbounded quantifier pair.
const _TB_EXC_LINE = /(?:^|\n)([A-Za-z_][\w.]*(?:Error|Exception|Interrupt))\b(?::[ \t]*([^\n]{0,160}))?/;

/**
 * Did an INLINE (heredoc / `-c`) python body compile, run, and raise? Returns
 * the failing inline line and the exception class, or null when the evidence is
 * not there (no traceback, a real syntax error, or a file-backed body).
 * @param {string} out failure text
 * @returns {{kind:"stdin"|"string", line:number, exc:string|null, msg:string}|null}
 */
function _inlineTracebackHit(out) {
  const s = String(out || "");
  const at = s.indexOf("Traceback (most recent call last)");
  if (at === -1) return null;
  const tb = s.slice(at);
  const frames = [...tb.matchAll(_INLINE_TB_FRAME)];
  if (!frames.length) return null; // file-backed (P3-65) or no inline body
  // A parse failure of the body itself: the file advice is correct there.
  if (/(?:SyntaxError|IndentationError|TabError)\b/.test(tb)) return null;
  const last = frames[frames.length - 1];
  const exc = _TB_EXC_LINE.exec(tb);
  return {
    kind: last[1] === "string" ? "string" : "stdin",
    line: Number(last[2]),
    exc: exc ? exc[1] : null,
    msg: exc?.[2] ? exc[2].trim() : "",
  };
}

/**
 * Say what the traceback actually proves: the body ran, this line broke, and a
 * copy of the body will fail identically.
 * @param {{kind:"stdin"|"string", line:number, exc:string|null, msg:string}} hit
 * @returns {string}
 */
function _inlineTracebackHintText(hit) {
  const where =
    hit.kind === "string"
      ? `\`File "<string>", line ${hit.line}\` is line ${hit.line} of the \`-c\` payload (the first character after the opening quote is line 1)`
      : `\`File "<stdin>", line ${hit.line}\` is line ${hit.line} of the body you piped in (count from the line after the heredoc marker — an offset like 17 means line 17 of what you sent)`;
  if (hit.exc) {
    const what = hit.msg ? `\`${hit.exc}: ${hit.msg}\`` : `\`${hit.exc}\``;
    return (
      `the body COMPILED and RAN and raised ${what} — ${where}. ` +
      "That is the diagnosis, and it is about the value/environment that line read, not about how the body was sent: " +
      "re-saving the same body to a file (save_file /tmp/task.py) and re-running it reproduces this error EXACTLY, so a copy buys nothing until that line is fixed. " +
      "Fix what the message names on that line (the path/module/key/value it took), then re-run the SAME command — " +
      "line numbers map 1:1 if you do move it into a file afterwards."
    );
  }
  return (
    `the body COMPILED and RAN — ${where}, so the traceback above is inside your own code. ` +
    "Nothing about the transport is wrong here: re-saving the same body to a file cannot change the outcome. " +
    "Read the exception line at the END of the traceback (the last line names the cause) and fix that line or the input it reads."
  );
}

module.exports = {
  _PDF_MAGIC_HTML,
  _PDF_MAGIC_ZIP,
  _PDF_MAGIC_IMG,
  _PDF_MAGIC_PS,
  _pdfHeaderHint,
  _pdfHeaderHintText,
  _fileTracebackHit,
  _fileTracebackHintText,
  _INLINE_TB_FRAME,
  _TB_EXC_LINE,
  _inlineTracebackHit,
  _inlineTracebackHintText,
  _TRACEBACK_LIBISH,
};
