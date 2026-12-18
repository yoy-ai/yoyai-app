/**
 * shell-preflight/stderr-silence.js — self-silencing redirect / curl flag detection.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _topLevelSegments } = require("./segments");

/**
 * [P3-86 2026-10-29] `no stderr` is sometimes the AGENT's own doing.
 *
 * The wrapper prints `Exit code N with no stderr.` when the child's stderr came
 * back empty — which is exactly what the agent asked for when it wrote
 * `2>/dev/null` on the step that broke. The model then reads "no stderr" as
 * "the tool produced no diagnostic", so it re-sends a near-identical command
 * and gets the same nothing: the P3-50 white-turn loop, with the evidence
 * deleted by the caller.
 *
 * Fleet evidence (all local logs, 4 agents, 2026-10-26..29): 68 rows carry the
 * wrapper's `no stderr` phrasing, 31 of them put the stderr suppressor in their
 * OWN command line. 9 of those 31 also came back `No output.` — literally zero
 * diagnostics, e.g. David 2026-10-29T02:15:58Z
 *   `tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat …`
 *   → `Exit code 1 with no stderr. No output.`
 * (tesseract's own complaint — missing traineddata, unwritable output — was the
 * one thing that could have ended the retry, and it was piped to /dev/null).
 *
 * The advice is safe by construction: removing `2>/dev/null` cannot change an
 * exit code, so the SAME command re-run without that token always reproduces
 * the same failure plus the reason it happened.
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {string|null} the redirect token that ate the stderr, or null
 */
const _SELF_SILENCE_TOKENS = [
  { re: /&>>?\s*\/dev\/null/, label: "&>/dev/null" },
  { re: />\s*\/dev\/null\s+2>&1/, label: ">/dev/null 2>&1" },
  { re: /2\s*>>?\s*\/dev\/null/, label: "2>/dev/null" },
];

// [P3-99 2026-10-30] `curl -s` is the same self-silencing as `2>/dev/null`, one
// flag deeper, and P3-86 did not recognise it. Fleet evidence (14h window,
// Brian + GraceRoy): 11× `Exit code 7 with no stderr. No output.` — the caller
// had written `curl -s --max-time 5 http://127.0.0.1:9222/json/version`, and
// `-s` deletes the ONE line that explains exit 7 (`curl: (7) Failed to connect
// … Couldn't connect to server`). Verified on this macOS: `curl -s <closed>` →
// exit 7 / zero bytes; `-sS` and `--silent --show-error` → same exit 7 plus the
// missing sentence. So the safe fix is `-sS` (adds the message, changes no exit
// code) — never a rewrite of the call.
const _CURL_VALUE_SHORT = "owdHXuTFebcAxmKQYzArE";

const _CURL_SILENT_LONG = new Set(["--silent", "--quiet"]);

const _CURL_VALUE_LONG =
  /^--(?:output|write-out|data|data-raw|data-binary|data-urlencode|header|request|url|max-time|connect-timeout|cookie|cookie-jar|referer|user-agent|user|proxy|form|upload-file|retry|retry-delay|retry-max-time|limit-rate|resolve|interface|config|cert|key|cacert|output-dir)(?:=|$)/;


/**
 * Split a raw command into the first simple-command line starting at each curl.
 * @param {string} cmd raw shell command
 * @returns {string[]} curl segments (no `;`/`&&`/newline tail)
 */
function _curlSegments(cmd) {
  const src = String(cmd || "");
  const out = [];
  const re = /\bcurl\b/g;
  let m = re.exec(src);
  while (m) {
    out.push(src.slice(m.index).split(/\n|;|&&|\|\|/)[0]);
    m = re.exec(src);
  }
  return out;
}


/**
 * The token that silenced curl's own error output, if any.
 * `-s` / `--silent` / `--quiet` suppress it; `-S` / `--show-error` restore it,
 * so a cluster containing BOTH (`-sS`) is not a suppressor.
 * @param {string} cmd raw shell command
 * @returns {string|null} e.g. `-s`, or null
 */
/**
 * Fold one curl token into the segment scan state — single owner of the
 * P3-99 flag rules: `-s` family silences, `-S`/`v`/`--show-error` restore,
 * value flags eat the next token unconditionally.
 * @param {string} t token after the curl word
 * @param {{silent:string|null,shows:boolean,expectValue:boolean}} st scan state
 * @returns {boolean} false = `--` seen — stop scanning this segment
 */
function _curlFlagFold(t, st) {
  if (st.expectValue) {
    // curl always takes the NEXT token as the value (`-o -s` writes to a
    // file literally named `-s`), so consume it unconditionally.
    st.expectValue = false;
    return true;
  }
  if (t === "--") return false;
  if (t.startsWith("--")) {
    if (_CURL_SILENT_LONG.has(t)) st.silent = t;
    else if (t === "--show-error" || t === "--verbose") st.shows = true;
    else if (_CURL_VALUE_LONG.test(t) && !t.includes("=")) st.expectValue = true;
    return true;
  }
  if (!/^-[A-Za-z]+$/.test(t)) return true; // URL / bare value
  if (t.includes("S") || t.includes("v")) st.shows = true;
  if (t.includes("s")) st.silent = t;
  if (_CURL_VALUE_SHORT.includes(t[t.length - 1])) st.expectValue = true;
  return true;
}

function _curlSilenceToken(cmd) {
  for (const seg of _curlSegments(cmd)) {
    const toks = seg.match(/'[^']*'|"[^"]*"|\S+/g) || [];
    // [P3-99 split 2026-11-19] the flag state machine has ONE owner
    // (_curlFlagFold above); this loop only sequences tokens and applies
    // the `-s`-without-any-`-S` verdict.
    const st = { silent: null, shows: false, expectValue: false };
    for (const t of toks.slice(1)) {
      if (!_curlFlagFold(t, st)) break;
    }
    if (st.silent && !st.shows) return st.silent;
  }
  return null;
}


/**
 * [P3-124 2026-10-31] `no stderr` does not always mean the diagnostic was
 * DELETED — `cmd > /tmp/x.log 2>&1` MOVES it into a file the agent can still
 * read. The wrapper text is identical (`Exit code 1 with no stderr.` /
 * `No output.`), so P3-86 read the empty stream as an accusation and told the
 * model to re-run the same line, which overwrites the same log and prints the
 * same nothing (white turn).
 *
 * Fleet evidence (1113 shell_exec rows: 6 local agents + both minis,
 * 2026-10-26..31, replayed through `shellPreflightHints`): P3-86 fires on 79
 * rows; 12 of those 79 send stderr through `2>&1` (merged into stdout or into a
 * file), and 5 of the 12 carry a readable diagnostic in `Last output` — i.e. the
 * "the cause is in the message you deleted" claim is provably false there.
 * Canonical row (GraceRoy 2026-10-27T18:58:30Z):
 *   `python3 j3_audit_0600.py > /tmp/j3_audit.log 2>&1; … cat … 2>/dev/null`
 *   → `Exit code 1 with no stderr. No output.` and P3-86 named `2>/dev/null`,
 *      while the traceback sat in /tmp/j3_audit.log the whole time.
 *
 * Only redirects that DESTROY the stream (/dev/null) stay P3-86 deletions; a
 * real path means "read it here". Closing `2>&1 > file` is deliberately not
 * matched: there stderr goes to the ORIGINAL stdout, not the file.
 * @param {string} cmd raw shell command
 * @returns {string|null} the file that received stderr, or null
 */
function _stderrFileRedirect(cmd) {
  const src = String(cmd || "");
  if (!/2\s*>&\s*1|&>>?|2\s*>>?/.test(src)) return null;
  const clean = (t) => String(t || "").trim().replace(/^["']|["']$/g, "");
  const keep = (f) => (f && f !== "/dev/null" && !f.startsWith("&") ? f : null);
  for (const seg of _topLevelSegments(src)) {
    const t = seg.text;
    let m = /(?:^|[^0-9&])&>>?\s*("[^"]*"|'[^']*'|[^\s;&|)]+)/.exec(t);
    if (m) {
      const f = keep(clean(m[1]));
      if (f) return f;
    }
    m = /(?:^|[^0-9>])>>?\s*("[^"]*"|'[^']*'|[^\s;&|)]+)\s+2>&1/.exec(t);
    if (m) {
      const f = keep(clean(m[1]));
      if (f) return f;
    }
    m = /(?:^|\s)2>>?\s*("[^"]*"|'[^']*'|[^\s;&|)]+)/.exec(t);
    if (m) {
      const f = keep(clean(m[1]));
      if (f) return f;
    }
  }
  return null;
}


// [P3-202 2026-11-02] How many places delete stderr. P3-86's advice ("drop THAT
// ONE token") is only actionable when there IS one such token: it presumes the
// suppressor sits on the step that broke. When a chain silences four steps
// (`… 2>/dev/null && … 2>/dev/null && …`), the model cannot tell which one to
// drop, drops the wrong one, and the SAME blank failure comes back.
const _STDERR_SUPPRESS_RE = /(?:&>>?|2\s*>>?)\s*\/dev\/null/g;

/**
 * Number of independent stderr-suppression points in a raw command.
 * Counts redirect-shaped `>/dev/null` forms only — a `/dev/null` inside a quoted
 * string or a path argument (`> /tmp/dev/null.bak`) is not a suppressor.
 * @param {string} cmd raw shell command
 * @returns {number}
 */
function _stderrSuppressorCount(cmd) {
  const src = String(cmd || "");
  if (!src) return 0;
  const m = src.match(_STDERR_SUPPRESS_RE);
  return m ? m.length : 0;
}

/**
 * Why the wrapper saw an empty stderr stream, and where the diagnostic went.
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {{token:string,file:string|null,count:number}|null} null = no self-redirect claim
 */
function _selfSilencedStderrHint(cmd, out) {
  if (typeof out !== "string" || !/with no stderr/i.test(out)) return null; // wrapper must be speaking
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(out)) return null; // not a redirect problem
  const src = typeof cmd === "string" ? cmd : "";
  if (!src) return null;
  const count = _stderrSuppressorCount(src);
  // [P3-124] A stderr redirect to a real file wins over any /dev/null elsewhere:
  // the stream is empty BECAUSE it was written to that file, not because it died.
  const file = _stderrFileRedirect(src);
  if (file)
    return {
      token: _SELF_SILENCE_TOKENS.find((t) => t.re.test(src))?.label || "2>&1",
      file,
      count,
    };
  for (const t of _SELF_SILENCE_TOKENS)
    if (t.re.test(src)) return { token: t.label, file: null, count };
  const curl = _curlSilenceToken(src); // [P3-99] curl silences itself too
  return curl ? { token: "curl -s", file: null, count } : null;
}


module.exports = {
  _SELF_SILENCE_TOKENS,
  _CURL_VALUE_SHORT,
  _CURL_SILENT_LONG,
  _CURL_VALUE_LONG,
  _curlSegments,
  _curlSilenceToken,
  _stderrFileRedirect,
  _stderrSuppressorCount,
  _selfSilencedStderrHint,
};
