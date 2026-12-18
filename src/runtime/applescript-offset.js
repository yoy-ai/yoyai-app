/**
 * [P3-60 2026-10-29] Map an AppleScript compile-error offset back to the line a
 * human can edit.
 *
 * osascript answers a compile error with a CHARACTER RANGE, not a line number:
 *     `39:41: syntax error: Expected expression but found “st”. (-2741)`
 * P3-26 explains that prefix and names the usual cause (a reserved word used as
 * a variable). 14h audit after it shipped: GraceRoy still burned 5 attempts on
 * ONE script that used `set st to …`, because the hint's first instruction —
 * "write the script to a file so the offset can be mapped to a line" — was
 * already satisfied (she runs a .sh wrapper), and nothing said the offset counts
 * from the start of the HEREDOC BODY, not from line 1 of the .sh. So the hint
 * was accurate and unusable: she could not find the line to change.
 *
 * This module does the mapping instead: find the AppleScript source the command
 * actually fed to osascript (heredoc body, `-e` payload, or the .applescript
 * file it named, including a .sh wrapper), walk the char offset to a real line,
 * and return that line's text plus the exact token sitting at the offset.
 *
 * Pure string work plus one bounded, optional file read. Returns null whenever
 * it cannot be sure — a wrong line number is worse than no line number.
 */

const fs = require("fs");
const path = require("path");

const MAX_SOURCE_BYTES = 200 * 1024;

/**
 * @param {string} command  the shell command that was executed
 * @param {string} error    stderr (or merged output) carrying the -27xx text
 * @param {string} [cwd]    directory the command ran in
 * @returns {string|null}   one `[where] …` line, or null
 */
function locateAppleScriptFault(command, error, cwd) {
  const cmd = String(command || "");
  const err = String(error || "");
  if (!cmd || !err) return null;
  if (!/\(-27\d\d\)|syntax error|script error/i.test(err)) return null;

  const range = parseOffset(err);
  if (!range) return null;
  const found = parseFoundToken(err);
  const cands = collectSources(cmd);
  if (!cands.length) return null;

  const hit = pickCandidate(cands, range, found);
  if (!hit) return null;

  const text = hit.text;
  // osascript offsets are 0-based characters with an EXCLUSIVE end — verified on
  // this box: `set st to 1` → `4:6`, and text.slice(4, 6) === "st".
  const startIdx = range.start;
  if (startIdx < 0 || startIdx >= text.length) return null;

  const before = text.slice(0, startIdx);
  const lineInSrc = before.split("\n").length;
  const col = startIdx - before.lastIndexOf("\n");
  const tokenAtOffset = text.slice(startIdx, range.end) || found || "";
  const srcLine = text.split("\n")[lineInSrc - 1] || "";
  const fileLine = hit.lineBase ? hit.lineBase + lineInSrc - 1 : null;

  const where = hit.fileLabel
    ? `line ${fileLine} of ${hit.fileLabel}`
    : hit.heredoc
      ? `line ${lineInSrc} of the heredoc body`
      : `line ${lineInSrc} of the AppleScript text you passed`;
  const heredocNote = !hit.heredoc
    ? ""
    : hit.fileLabel
      ? ` (AppleScript line ${lineInSrc} of the heredoc whose body starts at line ${hit.lineBase} of the file)`
      : ` (that heredoc body starts at line ${hit.lineBase} of the command)`;
  const tokenNote = tokenAtOffset
    ? isReserved(tokenAtOffset)
      ? `Chars ${range.start}–${range.end} are \`${tokenAtOffset}\` — an AppleScript keyword, so it can never be a variable name: rename that ONE token (e.g. \`${tokenAtOffset}\` → \`${tokenAtOffset}x\`) and re-run the same file.`
      : `Chars ${range.start}–${range.end} are \`${tokenAtOffset}\` — the token the compiler stopped on.`
    : "";

  return (
    `[where] offset ${range.start}:${range.end} = ${where}${heredocNote}: ` +
    `\`${clip(srcLine, 160)}\` (col ${col}). ${tokenNote} These numbers count characters ` +
    "from the first character of the AppleScript source, not shell lines."
  ).replace(/\s+/g, " ").replace(/\s+([.,)])/g, "$1");
}

function parseOffset(err) {
  // "path/to/x.applescript:180:182: script error: …"
  const withPath = /([^\s:]+\.(?:applescript|scpt|sh)):(\d+):(\d+):\s*(?:script error|syntax error)/i.exec(err);
  if (withPath) {
    return { start: Number(withPath[2]), end: Number(withPath[3]), file: withPath[1] };
  }
  // "39:41: syntax error: …"
  const bare = /(?:^|[\s:])(\d{1,5}):(\d{1,5}):\s*(?:script error|syntax error)/i.exec(err);
  if (bare) return { start: Number(bare[1]), end: Number(bare[2]), file: null };
  return null;
}

function parseFoundToken(err) {
  // SECURITY NOTE (T2-BC wave-36, safe-regex audit): FALSE POSITIVE — the only repetition is a
  // bounded {1,40} capture between literal quote classes; the remaining `\s+`/`\s*` runs are over
  // whitespace, so backtrack per start is <=40 steps. MEASURED LINEAR: x1.99-x2.05 per doubling 4k->64k
  // (near-miss `found "` + 40 unclosed chars; median of 5, hrtime.bigint()). Input is osascript stderr.
  // eslint-disable-next-line security/detect-unsafe-regex
  const m = /found\s+(?:the\s+)?[“"']([^”"'\n]{1,40})[”"']/i.exec(err);
  return m ? m[1] : "";
}

function isReserved(tok) {
  return /^(st|text|result|item|line|contents|character|word|paragraph|reference|index|string|number)$/i.test(
    String(tok || ""),
  );
}

function clip(s, n) {
  const t = String(s || "").trim();
  return t.length <= n ? t : t.slice(0, n - 1) + "…";
}

/**
 * Every AppleScript source the command could plausibly have handed to osascript.
 * Each entry: { text, heredoc, lineBase, fileLabel }
 */
function collectSources(cmd) {
  const out = [];
  // 1) heredocs written inline in the command
  for (const h of heredocs(cmd)) {
    out.push({ text: h.text, heredoc: true, lineBase: h.lineInCmd, fileLabel: null });
  }
  // 2) -e payloads
  for (const e of dashE(cmd)) {
    out.push({ text: e, heredoc: false, lineBase: 0, fileLabel: null });
  }
  // 3) files the command handed to osascript (directly, or via a .sh wrapper)
  for (const f of scriptFiles(cmd)) {
    const body = readBounded(f.path);
    if (body === null) continue;
    if (/\.sh$/i.test(f.path)) {
      // a .sh wrapper: the AppleScript lives in one of its heredocs
      for (const h of heredocs(body)) {
        out.push({ text: h.text, heredoc: true, lineBase: h.lineInCmd, fileLabel: f.label });
      }
      continue;
    }
    out.push({ text: body, heredoc: false, lineBase: 1, fileLabel: f.label });
  }
  return out;
}

function heredocs(src) {
  const res = [];
  const re = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const tag = m[2];
    const bodyStart = m.index + m[0].length;
    const term = new RegExp(`(?:^|\\n)[ \\t]*${tag}[ \\t]*(?=\\n|$)`, "m");
    const rest = src.slice(bodyStart);
    const t = term.exec(rest);
    const body = t ? rest.slice(0, t.index) : rest;
    // body starts after `\n` already consumed; line number of its first line:
    const lineInCmd = src.slice(0, bodyStart).split("\n").length;
    res.push({ text: body, lineInCmd });
    re.lastIndex = bodyStart + body.length;
  }
  return res;
}

function dashE(cmd) {
  const res = [];
  const re = /(?:^|\s)-e\s+(?:'([^']*)'|"((?:[^"\\]|\\.)*)")/g;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    const body = m[1] !== undefined ? m[1] : m[2].replace(/\\(["\\])/g, "$1");
    if (body && /\n|tell |set |return /.test(body)) res.push(body);
  }
  return res;
}

function scriptFiles(cmd) {
  const out = [];
  const seen = new Set();
  // `osascript <path>` / `bash <path>.sh` / `chmod +x <path> && <path>`
  const re = /(?:^|[\s"'`])((?:~|\/)[^\s"'`;&|]+\.(?:applescript|scpt|sh))/g;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    const raw = m[1];
    const expanded = raw.startsWith("~") ? path.join(require("os").homedir(), raw.slice(1)) : raw;
    const p = path.isAbsolute(expanded) ? expanded : path.resolve(expanded);
    if (seen.has(p)) continue;
    seen.add(p);
    out.push({ path: p, label: path.basename(p) });
  }
  return out;
}

function readBounded(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > MAX_SOURCE_BYTES) return null;
    return fs.readFileSync(p, "utf8");
  } catch (e) {
    return null; // unreadable path: no mapping is better than a guessed one
  }
}

/**
 * Choose the source whose text at the offset actually matches the token
 * osascript complained about. Without a token, prefer a file/heredoc whose
 * length can contain the offset.
 */
function pickCandidate(cands, range, found) {
  const want = String(found || "");
  const scored = [];
  for (const c of cands) {
    const i = range.start;
    if (i < 0 || i >= c.text.length) continue;
    const at = c.text.slice(i, range.end);
    const near = c.text.slice(Math.max(0, i - 2), Math.min(c.text.length, range.end + 1));
    let score = 0;
    if (want && at === want) score = 3;
    else if (want && near.includes(want)) score = 2;
    else if (!want) score = 1;
    if (score) scored.push({ score, c });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0].c;
}

module.exports = { locateAppleScriptFault, parseOffset, heredocs, isReserved };
