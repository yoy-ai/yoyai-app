/**
 * [P3-199 2026-11-02] "oldText not found" — say WHY, with a measurement.
 *
 * The old message was one sentence: `oldText not found in <rel>. Read the file
 * again with read_file_chunk to get the exact current text.` That is a
 * re-read-the-whole-file instruction with no numbers attached, and the fleet
 * repeats it: 7 rows / 6 days / 3 agents, DavidParker twice on the same 18KB
 * mission ledger 75 minutes apart (2026-11-01T18:59Z, 20:14Z), HugoDay three
 * times. `patch_source_file` is exact-match by design (no fuzzy matching), so
 * "read it again" leaves the model guessing which of these it got wrong.
 *
 * Both real David rows are diagnosable from the bytes already in memory:
 *   20:14Z oldText was the W307 ledger line CUT MID-LINE plus a trailing "\n"
 *          → the file continues past "三掣"; no amount of re-reading helps
 *            unless the model knows the cut is the problem.
 *   18:59Z oldText was a stale W308-u2 row → the block still sits at line 64,
 *          the row text itself moved on.
 *
 * So: no extra read, no extra spawn. Cheap classifiers first (line endings,
 * Unicode normalisation, invisible chars, trailing whitespace, indentation,
 * mid-line cut), then a real alignment (anchor a line of oldText, then longest
 * common prefix from there) to name the divergence point, then a measured
 * `read_file_chunk` window. Re-sending the same oldText is called out as a
 * guaranteed repeat.
 *
 * Pure: no fs, no child_process, never throws. Returns "" when nothing can be
 * measured, so the caller's legacy sentence survives untouched.
 */

const MAX_DIAG_BYTES = 4 * 1000 * 1000; // above this, skip the byte-level work
const DEFAULT_BUDGET = 470; // chars for the whole appended diagnosis (SDK caps at 600)
const TRAILER = " Re-sending the same oldText reproduces this exactly (exact match, no fuzzy).";

/** Collapse to one printable line for quoting inside a message. */
function _clip(s, n) {
  if (typeof s !== "string") return "";
  let out = s.replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
  if (out.length > n) out = `${out.slice(0, n)}…`;
  return out;
}

/** 1-based line number of character index `idx`. */
function _lineAt(text, idx) {
  let line = 1;
  const end = Math.min(idx, text.length);
  for (let i = 0; i < end; i++) if (text[i] === "\n") line++;
  return line;
}

function _lineCount(text) {
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") n++;
  return n;
}

/** Longest common prefix length of two strings. */
function _common(a, b) {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a[p] === b[p]) p++;
  return p;
}

/** Read window around a 1-based line, clamped to the file. */
function _window(line, total, before = 3, after = 10) {
  const start = Math.max(1, line - before);
  const end = Math.min(total, line + after);
  return `read_file_chunk { startLine: ${start}, endLine: ${end} }`;
}

/**
 * Normalisation variants, cheapest and most common first. `identity` is skipped:
 * the caller already proved the exact bytes are absent.
 */
function _variants(file, old) {
  const out = [];
  if (file.includes("\r\n") && !old.includes("\r")) {
    out.push({
      file: file.replace(/\r\n/g, "\n"),
      old,
      why: "the file on disk uses CRLF line endings, your oldText uses LF",
      fix: "copy the line endings from the file (keep the CR bytes)",
    });
  }
  if (old.includes("\r") && !file.includes("\r")) {
    out.push({
      file,
      old: old.replace(/\r/g, ""),
      why: "your oldText carries CR (\\r) characters but the file is LF-only",
      fix: "drop the \\r characters — they are not in the file",
    });
  }
  if (file.normalize("NFC") !== file || old.normalize("NFC") !== old) {
    out.push({
      file: file.normalize("NFC"),
      old: old.normalize("NFC"),
      why: "same characters, different Unicode normalisation (NFC vs NFD) — visually identical",
      fix: "copy the bytes out of the file instead of retyping them",
    });
  }
  // alternation, not a character class: ZWJ also composes emoji (biome noMisleadingCharacterClass)
  const invis = (s) => s.replace(/\u00a0|\u200b|\u200c|\u200d|\u200e|\u200f|\ufeff/g, " ");
  if (invis(file) !== file || invis(old) !== old) {
    out.push({
      file: invis(file),
      old: invis(old),
      why: "contains invisible characters (NBSP / zero-width / BOM)",
      fix: "replace that character with a plain space (or delete it)",
    });
  }
  out.push({
    file: file.replace(/[ \t]+(?=\r?\n|$)/g, ""),
    old: old.replace(/[ \t]+(?=\r?\n|$)/g, ""),
    why: "differs only in TRAILING whitespace on at least one line",
    fix: "take the line endings from the file — trailing spaces/tabs are part of the match",
  });
  out.push({
    file: file.replace(/[ \t]+/g, " "),
    old: old.replace(/[ \t]+/g, " "),
    why: "differs only in INDENTATION / runs of spaces",
    fix: "keep the file's exact indentation (tabs vs spaces, or a different indent width)",
  });
  return out.filter((v) => v.old.trim());
}

function _nearMiss(file, old, total) {
  for (const v of _variants(file, old)) {
    const at = v.file.indexOf(v.old);
    if (at < 0) continue;
    const line = _lineAt(v.file, at);
    const lines = v.old.split("\n").length;
    return (
      `It DOES match (${lines} line${lines === 1 ? "" : "s"} starting line ${line} of ${total}) except that it ` +
      `${v.why}. ${v.fix}. Take the exact bytes from ${_window(line, total)}.`
    );
  }
  return null;
}

/**
 * oldText that stops in the middle of a line. The fleet shape (DavidParker
 * 2026-11-01T20:14Z, verbatim): a long ledger row copied up to "三掣" with a
 * "\n" appended — the file's row continues past that point on the same line.
 */
function _midLineCut(file, old, total) {
  const probes = [old.replace(/\n+$/, ""), old.trimEnd()];
  for (const probe of probes) {
    if (!probe || probe.length < 12) continue;
    const at = file.indexOf(probe);
    if (at < 0) continue;
    const next = file[at + probe.length];
    if (next === "\n" || next === undefined) continue; // ends on a line boundary — not this shape
    const line = _lineAt(file, at);
    const rest = _clip(file.slice(at + probe.length, at + probe.length + 40), 40);
    return (
      `Your oldText stops MID-LINE at line ${line} of ${total}: the file continues "${rest}" on that same line. ` +
      `Include the rest of the line (or cut before it) — a mid-line cut can never match. ${_window(line, total)}.`
    );
  }
  return null;
}

/**
 * Align oldText against the file: anchor on one of its lines, then measure the
 * common prefix from there. Needed because the file does not start with oldText
 * (a naive whole-file prefix comparison always reports ~0).
 */
function _align(file, old) {
  const oldLines = old.split("\n");
  let offset = 0;
  const anchors = [];
  for (let i = 0; i < oldLines.length; i++) {
    const trimmed = oldLines[i].trim();
    if (trimmed.length >= 12)
      anchors.push({ text: trimmed, offset: offset + (oldLines[i].length - oldLines[i].trimStart().length) });
    offset += oldLines[i].length + 1;
  }
  // A stale row that diverges mid-line still LOCATES on its opening chars, so try
  // successively shorter heads of each line as probes (the prefix itself is always
  // measured on the full strings, so a short probe cannot inflate the result).
  const probes = [];
  for (const a of anchors.sort((x, y) => y.text.length - x.text.length)) {
    probes.push(a);
    for (const len of [40, 24, 16]) {
      if (a.text.length > len && a.text.slice(0, len).trim().length >= 12) {
        probes.push({ text: a.text.slice(0, len), offset: a.offset });
      }
    }
  }
  const seen = new Set();
  const unique = probes.filter((a) => (seen.has(a.text) ? false : seen.add(a.text))).slice(0, 12);

  let best = { start: 0, prefix: 0 };
  for (const a of unique) {
    let from = 0;
    for (let hit = 0; hit < 3; hit++) {
      const at = file.indexOf(a.text, from);
      if (at < 0) break;
      from = at + 1;
      const start = at - a.offset;
      if (start < 0) continue;
      const prefix = _common(file.slice(start), old);
      if (prefix > best.prefix) best = { start, prefix };
    }
  }
  // also consider a plain leading match (oldText is a prefix of the file region)
  if (file.startsWith(old.slice(0, 32))) {
    const prefix = _common(file, old);
    if (prefix > best.prefix) best = { start: 0, prefix };
  }
  return best;
}

/** Longest trimmed line of oldText that appears verbatim in the file. */
function _anchor(file, old) {
  const candidates = old
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 16)
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
  for (const c of candidates) {
    const at = file.indexOf(c);
    if (at >= 0) return { text: c, line: _lineAt(file, at) };
  }
  return null;
}

/** Closest file line to oldText's first substantive line (shared 8-char head). */
function _closestLine(file, old) {
  const firstOld = old
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length >= 8);
  if (!firstOld) return null;
  const head = firstOld.slice(0, 8);
  const fileLines = file.split("\n");
  for (let i = 0; i < fileLines.length; i++) {
    const t = fileLines[i].trim();
    if (t.length < 8) continue;
    if (t.startsWith(head)) return { line: i + 1, text: t };
  }
  return null;
}

/** First k (1..40) where oldText re-syncs with the file, plus the minimal differing text. */
function _resyncTail(file, old, at, prefix) {
  for (let k = 1; k <= 40; k++) {
    if (file.slice(at + k, at + k + 8) !== old.slice(prefix + k, prefix + k + 8)) continue;
    let fileDiff = file.slice(at, at + k);
    let oldDiff = old.slice(prefix, prefix + k);
    const n = Math.min(fileDiff.length, oldDiff.length);
    let tail = 0; // drop the identical tail so the quoted difference is minimal
    while (tail < n - 1 && fileDiff[n - 1 - tail] === oldDiff[n - 1 - tail]) tail++;
    if (tail === 0) return { diffLen: k, fileDiff, oldDiff };
    fileDiff = fileDiff.slice(0, fileDiff.length - tail);
    oldDiff = oldDiff.slice(0, oldDiff.length - tail);
    return { diffLen: Math.max(fileDiff.length, oldDiff.length, 1), fileDiff, oldDiff };
  }
  return { diffLen: 0, fileDiff: "", oldDiff: "" };
}
/** "then diverged by N chars": exact chars when the sides re-sync, else 44-char snippets. */
function _divergenceSnip(file, old, at, prefix) {
  const { diffLen, fileDiff, oldDiff } = _resyncTail(file, old, at, prefix);
  if (diffLen > 0 && diffLen <= 8) {
    return `then diverged by ${diffLen} char${diffLen === 1 ? "" : "s"}: the file has "${_clip(fileDiff, 24)}" where your oldText has "${_clip(oldDiff, 24)}"`;
  }
  return `then diverged: the file has "${_clip(file.slice(at, at + 44), 44)}" where your oldText has "${_clip(old.slice(prefix, prefix + 44), 44)}"`;
}
/** Matched a real prefix (>=12 chars): how much is still current, then the divergence. */
function _prefixDiagnosis(file, old, total, oldLines, start, prefix) {
  const at = start + prefix;
  const line = _lineAt(file, at);
  const goodLines = old.slice(0, prefix).split("\n").length;
  const linesWord = goodLines === 1 ? "line is" : "lines are";
  return (
    `It matched the file for ${prefix} chars — ${goodLines} of your ${oldLines} ${linesWord} still current ` +
    `(through line ${line} of ${total}) — ${_divergenceSnip(file, old, at, prefix)}. Patch against what is current: ${_window(line, total)}.`
  );
}
/** No usable prefix: relocated anchor line, else closest line, else "stale or wrong file". */
function _nothingMatchedDiagnosis(file, old, total, oldLines) {
  const anchor = _anchor(file, old);
  if (anchor) {
    return (
      `Nothing matched, but a line from your oldText sits at line ${anchor.line} of ${total}: ` +
      `"${_clip(anchor.text, 56)}". The block moved or was edited — ${_window(anchor.line, total)} and patch those bytes.`
    );
  }
  const closest = _closestLine(file, old);
  if (closest) {
    return (
      `Nothing matched; the closest line is line ${closest.line} of ${total}: "${_clip(closest.text, 56)}" — ` +
      `your oldText looks stale there. ${_window(closest.line, total)}.`
    );
  }
  if (oldLines > 1 || old.length > 40) {
    return (
      `None of your oldText's substantive lines appear in this ${total}-line file, so nothing was written: ` +
      `stale copy or wrong file. Re-anchor with ${_window(1, total, 0, 25)}.`
    );
  }
  return "";
}
/**
 * @param {string} file current bytes (utf8) · @param {string} old the sent oldText
 * @param {object} [opts] { budget } · @returns {string} diagnosis to append ("" = nothing measured)
 */
function describePatchMismatch(file, old, opts = {}) {
  try {
    if (typeof file !== "string" || typeof old !== "string" || !old) return "";
    if (file.length > MAX_DIAG_BYTES) return "";
    const budget = typeof opts.budget === "number" ? opts.budget : DEFAULT_BUDGET;
    const total = _lineCount(file);
    const oldLines = old.split("\n").length;
    let msg = _nearMiss(file, old, total) || _midLineCut(file, old, total);
    if (!msg) {
      const { start, prefix } = _align(file, old);
      msg =
        prefix >= 12
          ? _prefixDiagnosis(file, old, total, oldLines, start, prefix)
          : _nothingMatchedDiagnosis(file, old, total, oldLines);
    }
    if (!msg) return "";
    const room = budget - TRAILER.length;
    return `${msg.length <= room ? msg : `${msg.slice(0, Math.max(0, room - 1))}…`}${TRAILER}`;
  } catch (_) {
    return "";
  }
}

module.exports = { describePatchMismatch, _align, _common, _lineAt, _midLineCut, MAX_DIAG_BYTES, TRAILER };
