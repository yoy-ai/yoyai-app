/**
 * [2026-12-05 Hugo] When a provider is rate-limited it can still answer — with a degenerate, looping completion.
 * Hugo's user saw "⚠️ ⚅ 特幽上漲 ⚅" repeated, "… … … …", and "-8589934592-8589934592-…" shipped as a reply.
 *
 * Detection must be cheap and boring: a real answer has varied characters and varied lines. Pure, total, no deps.
 */
"use strict";

const MIN_LEN = 120; // short replies ("ok", "done") can legitimately repeat a word
const MIN_UNIQUE_RATIO = 0.2; // a real sentence uses far more than a fifth of its characters distinctly

/** @returns {{degenerate:boolean, reason:string, detail?:object}} */
function detectDegenerateOutput(text) {
  const s = String(text || "");
  // A tiled phrase is conclusive at any length (39+ chars) — check it before the short-reply gate so a 40-char
  // "abcabc…" loop is caught too.
  const _TILE_RE = new RegExp("(.{2,12}?)\\1{12,}", "s"); // built once: a heredoc edit once ate the \1
  const _tiledEarly = s.length >= 36 ? _TILE_RE.exec(s) : null;
  if (_tiledEarly) {
    return { degenerate: true, reason: "phrase-tile", detail: { sample: String(_tiledEarly[1]).slice(0, 24) } };
  }
  if (s.length < MIN_LEN) return { degenerate: false, reason: "too-short" };

  // 1) character variety — the clearest signal ("aaaa…" and "⚠️ X ⚅" loops collapse to a handful of chars)
  const uniq = new Set(s.replace(/\s+/g, "")).size;
  const chars = s.replace(/\s+/g, "").length || 1;
  const ratio = uniq / chars;
  if (ratio < MIN_UNIQUE_RATIO) {
    return { degenerate: true, reason: "char-variety", detail: { uniq, chars, ratio: Number(ratio.toFixed(3)) } };
  }

  // 2) one line repeated — a loop that still has variety overall
  const lines = s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length >= 8) {
    const counts = new Map();
    for (const l of lines) counts.set(l, (counts.get(l) || 0) + 1);
    const [topLine, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || ["", 0];
    if (topCount >= 8 && topCount / lines.length >= 0.5) {
      return {
        degenerate: true,
        reason: "line-loop",
        detail: { topCount, lines: lines.length, sample: String(topLine).slice(0, 40) },
      };
    }
  }

  // 3) a short phrase tiled back-to-back ("abcabcabc…")
  const tiled = /(.{2,12}?)\1{12,}/s.exec(s);
  if (tiled) {
    return { degenerate: true, reason: "phrase-tile", detail: { sample: String(tiled[1]).slice(0, 24) } };
  }

  return { degenerate: false, reason: "ok" };
}

const DEGENERATE_REPLACEMENT =
  "⚠️ The model returned a degenerate, repeating reply and it was suppressed rather than shown. " +
  "This usually means the provider was rate-limited or the model failed mid-generation — nothing was lost. " +
  "Say \"continue\" to retry, or switch model in Settings → API Keys.";

module.exports = { detectDegenerateOutput, DEGENERATE_REPLACEMENT, MIN_LEN, MIN_UNIQUE_RATIO };
