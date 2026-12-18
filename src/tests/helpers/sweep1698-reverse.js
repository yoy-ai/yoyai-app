/**
 * sweep1698-reverse — reverse-map the #1698 silent-catch sweep (55dbee965).
 *
 * WHY THIS EXISTS
 * #1698 annotated 245 lanes / 422 files: empty `catch` bodies were documented
 * with a comment (and a few standalone annotation lines were inserted inside
 * existing catch bodies). That is a real quality win, but it is byte-positive,
 * so every lineage pin test that rebuilds a pre-sweep artifact from the LIVE
 * files went red — the pinned sha256/bytes no longer matched a file that is
 * *semantically identical*.
 *
 * Charles' template (79f2d2569 seam8ReverseHead) and Hugo's seam8ReverseTab
 * (ea7202713) hand-wrote exact-string replacements per file. At 245 lanes that
 * does not scale, so this helper generalises the same idea: an exact-string
 * allowlist of the annotation texts ADDED by 55dbee965
 * (sweep1698-texts.json, generated from `git show 55dbee965`), applied in
 * three passes.
 *
 * SAFETY
 *  - Only comments whose FULL TEXT is in the allowlist are touched. No regex
 *    guessing, no "any comment inside a catch" normalisation.
 *  - Pass C (inline strip) only applies to texts with a real word-run
 *    (4+ consecutive alphanumerics). Punctuation-only texts — a bare
 *    double-slash, an empty block-comment pair — are FORBIDDEN from inline
 *    stripping: split-joining on a bare double-slash would corrupt every
 *    banner/URL comment in the file. Root cause of the 2026-11-11 r92
 *    "MCP banner anchor missing" failure — texts.json legitimately contains
 *    a bare double-slash annotation (pass B handles whole-line occurrences;
 *    an inline bare double-slash is never a sweep annotation).
 *  - Callers still assert the pinned sha256 / byte count / newline count
 *    afterwards, so a wrong unwind fails loudly instead of silently
 *    normalising a future edit.
 *  - Idempotent: stripping twice equals stripping once.
 *
 * Verified x1 (post-guard): connect-render.js MCP banner line survives;
 * r90/r91/r92/r101 connect-family G2 reassembles green.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Two provenance layers, unioned because they are the same class of artifact:
//  1. sweep1698-texts.json  — #1698 55dbee965 (generated from that commit alone)
//  2. sweep-w1109-renderer-texts.json — the renderer W1109 silent-catch sweeps
//     (e.g. 3eef92313 index-tail.js 8 sites -> 0) which landed AFTER #1698 and
//     therefore were never in the #1698 allowlist. Same shape (comment-only
//     annotations inserted into empty catch bodies), same reverse mapping.
const TEXTS = new Set([
  ...JSON.parse(fs.readFileSync(path.join(__dirname, "sweep1698-texts.json"), "utf8")),
  ...JSON.parse(
    fs.readFileSync(path.join(__dirname, "sweep-w1109-renderer-texts.json"), "utf8"),
  ),
]);

const BLOCK_ONLY_COMMENT = /\{\s*(\/\*(?:[^*]|\*(?!\/))*\*\/)\s*\}/g;

/** Inline-safe texts only: a bare punctuation marker (double-slash, empty
 *  block pair) appears in every comment banner — inline-splitting it is
 *  data corruption, never a sweep annotation. */
const INLINE_SAFE = (text) => /\w{4}/.test(text);

/**
 * Reverse the #1698 comment-only annotations in `src`.
 * @param {string} src file contents (utf8)
 * @returns {string} pre-sweep equivalent
 */
export function stripSweep(src) {
  if (typeof src !== "string" || src.length === 0) return src;

  // A) a block whose entire body is one allowlisted comment -> {}
  //    (the `} catch (_) {` + reason + `}` shape)
  let out = src.replace(BLOCK_ONLY_COMMENT, (whole, comment) =>
    TEXTS.has(comment) ? "{}" : whole,
  );

  // B) whole lines that are exactly one allowlisted annotation
  out = out
    .split("\n")
    .filter((line) => !TEXTS.has(line.trim()))
    .join("\n");

  // C) anything left inline (annotation inside a non-empty catch body)
  //    — guarded: punctuation-only texts are never stripped inline.
  // C1: remove the annotation AND the whitespace run that preceded it. The sweep
  // inserted `{ // reason` in place of `{`, so a naive split leaves `{ ` — a
  // trailing space the pre-sweep pin never had. Only whitespace abutting an
  // allowlisted annotation is touched, so untouched lines keep their exact bytes.
  for (const text of TEXTS) {
    if (!INLINE_SAFE(text)) continue;
    if (!out.includes(text)) continue;
    out = out.replace(new RegExp("[ \\t]*" + text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "");
  }

  return out;
}

/** Convenience: read a file and return its pre-sweep equivalent. */
export function readStripped(filePath) {
  return stripSweep(fs.readFileSync(filePath, "utf8"));
}

export const SWEEP_TEXTS = TEXTS;
