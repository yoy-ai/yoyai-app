/**
 * stt-ghost-guard.js — ONE shared Whisper hallucination ("ghost") guard.
 *
 * [STT-r8 2026-11-07 — Boss directive: ghosts STILL recurring + Cantonese
 * coming out as Mandarin-style text on OTHER transcription paths]
 *
 * WHY THIS MODULE EXISTS
 * The r1-r7 ghost patterns lived ONLY in stt-local-transcribe.js (dictation).
 * Two other transcription paths never got them:
 *   1. speech-tools.js _transcribeAudio (attachment/file + LLM tool calls,
 *      Groq/Z.AI cloud) kept a STALE 13-pattern copy frozen before r4, and
 *      _callWhisper (relay-attachment-whisper.js) passed NO language at all
 *      → auto-detect → Cantonese speech written as standard Chinese (国语式).
 *   2. video-understander.js whisper fallback had NO guard and NO language.
 * This module is now the single source of truth consumed by ALL THREE paths.
 *
 * Empirical basis: whisper hallucinates YouTube-caption boilerplate
 * (「謝謝大家觀看」「感谢观看」「Thanks for watching」「字幕by…」) on silent /
 * noisy tails because those lines are in its training data. r7 lesson: the
 * patterns must be COMPOSABLE (thank-you × audience × watch/listen), and
 * Traditional + Simplified both (DNA lesson 02Nov2026).
 */

"use strict";

// ── SECURITY NOTE (T2-BC ReDoS wave-2, Grace debt beat 2026-11-15) ──────────
// security/detect-unsafe-regex flags 6 patterns in this file. All six are
// BOUNDED per debt spec option (b) (#3109/#3112 documented-suppression
// precedent), NOT exploitable, NOT dead:
//   • the English thank-you blocklist pattern,
//   • the three repeated-word backreference patterns
//     (short-clip blocklist + tail stripper + long-artifact stripper),
//   • the newline-spam and punctuation-spam hygiene replaces in
//     cleanTranscript().
// Every input is WHISPER ASR OUTPUT consumed by exactly three call sites
// (stt-local-transcribe dictation, speech-tools attachments/files,
// whisper-video fallback) — never raw attacker-controlled text; the
// short-clip path is gated to SHORT_CLIP_MAX_CHARS (600) and the long path
// caps damage at linear-ish backreference stepping (star height ≤ 2, no
// nested quantifiers over one subexpression → no exponential blowup).
// These patterns are empirically derived hallucination guards (r1–r8) with
// dedicated tests (stt-hallucination-r4/r5/r8, p25-u04, r14); rewriting them
// for lint hygiene risks ghost-detection regressions. If a future change
// ever feeds raw user/file/message text into these helpers, remove this
// suppression together with that change.
/* eslint-disable security/detect-unsafe-regex -- all inputs are Whisper ASR transcripts via 3 bounded call sites (see SECURITY NOTE above) */

// ── Full-text blocklist (r1..r7, verbatim from stt-local-transcribe.js) ──────
const GHOST_PATTERNS = [
  /字幕\s*由/i,
  /Amara/i,
  /www\.subtitles/,
  /subtitles?\s*by/i,
  /please\s*subscribe/i,
  /thank\s*you\s*for\s*watching/i,
  /請訂閱/i,
  /欢迎订阅/i,
  /更多精彩/i,
  /foreign[\s\-]?language/i,
  /\[?speaking[\s\-]+a?[\s\-]*foreign/i,
  // Bare thank-you tails ("講完之後多謝大家" never said) — whole clip only.
  /^[^\n]{0,30}(多謝大家|多謝各位|謝謝大家|謝謝各位|多謝收睇|感謝大家|谢谢大家|感谢大家|多謝晒|多謝哂|唔該晒|唔該哂|多謝嗮|唔該嗮|多謝|唔該)[。！!！~]*\s*$/,
  /(多謝大家|多謝各位|謝謝大家|謝謝各位)\s*(拜拜|再見)?\s*[。！!]*\s*$/,
  // Bare goodbye tails ("再見呀大家/下次見/拜拜" never spoken).
  /(再見|拜拜)(呀|啦|喇)?(大家|各位|所有人)?\s*[。！!~]*\s*$/,
  /(下次見|遲啲見|聽日見|聽日再見)\s*[。！!~]*\s*$/,
  /(多謝|唔該)(晒|哂|嗮|大家|各位|萬分)?\s*[。！!~]*\s*$/,
  /thank\s*(you|s)\s*(guys|everyone|all|folks)\s*(so\s*much|a\s*lot)?\s*[.!]?\s*$/i,
  // Drama-subtitle dialogue (「你也不许再哭了,好吗?」 never said): Whisper
  // latches onto Chinese drama subs when the tail is silence/noise.
  /^[^\n]{0,8}(你|妳)(也)?不(许|許|准|準)(再)?哭\S{0,6}[，，,]?\s*(好吗|好嗎|好不好|行吗|行嗎)?\s*[。.!！?？~～]*\s*$/,
  // Pronoun-less form: MUST end with coaxing suffix (好吗/好不好...) —
  // the suffix is the drama-dialogue marker; without it, "不准再哭"
  // alone could be real speech to a child, so suffix is mandatory here.
  /^[^\n]{0,8}不(许|許|准|準)(再)?哭\S{0,4}[，，,]?\s*(好吗|好嗎|好不好|行吗|行嗎)\s*[。.!！?？~～]*\s*$/,
  // Bracketed stage-direction noise: [噪音] [掌聲] (音樂) 【笑】
  /^[\s\[\(【（]*(噪音|雜音|噪声|杂音|掌聲|掌声|笑聲|笑声|音樂|音乐|靜音|静音|silence|noise|applause|music|laughs?)[\s\]\)】）]*[。.，,]*$/i,
  /未经著作权人书面许可/i,
  /不得翻唱、翻录或使用/i,
  /MING\s*PAO/i,
  /we'll\s*see\s*you\s*next\s*time/i,
  /let\s*me\s*find\s*where\s*you\s*are/i,
  // Repeated single-word garbage from unsupported lang tokens ("and and and...")
  /^(\w+)(\s+\1){3,}$/i,
  /^(and|you|the|i|we|it|to|of|a|is)\s+\1/i,
  // Subscribe CTA + next-episode. The 收看/收看/聆聽 families are NOT
  // repeated here: the one composable pattern at the end of this array
  // already matches every one of them.
  /訂閱頻道|订阅频道|按讚訂閱|点赞订阅|點讚訂閱/,
  /下集再見|下集再见/,
  // Composable thank-you + optional audience + watch/listen ("謝謝大家觀看"):
  // fixed-adjacency patterns miss the composite. Trad + Simplified, substring.
  /(謝謝|多謝|感謝|唔該|谢谢|多谢|感谢|唔请)(大家|各位|哂|晒|嗮)?(觀看|观看|收看|收聽|收听|收睇|聆聽|聆听)/,
];

// ── Trailing-garbage stripper (r2..r7, verbatim) ─────────────────────────────
// Whisper appends hallucinated repeats + stray punctuation AFTER a valid
// sentence ("...搞掂晒。謝謝大家觀看"). These are stripped from the TAIL while
// the valid sentence before them is kept.
// The whole trailing-ghost family in one place: caption boilerplate (r3),
// drama dialogue (r4), subscribe CTA (r5), composable thank-you x audience x
// watch/listen (r6) — Traditional + Simplified + English.
const TRAILING_GHOST_TAIL =
  /\s*[，,。.！!？?~～]*\s*(?:foreign[\s\-]?language|訂閱頻道|订阅频道|(?:謝謝|多謝|感謝|唔該|谢谢|多谢|感谢|唔请)(?:大家|各位|哂|晒|嗮)?(?:觀看|观看|收看|收聽|收听|收睇|聆聽|聆听)|(?:你|妳)(?:也)?不(?:许|許|准|準)(?:再)?哭\S{0,6}[，，,]?\s*(?:好吗|好嗎|好不好|行吗|行嗎)?)\s*[。！!？?~～]*\s*$/i;

const stripTrailingGarbage = (txt) => {
  if (!txt) return txt;
  let out = txt;
  // 1. Repeated single word 3+ times ("is is is is is") — strip from the
  //    first repeat onward. Safe: normal speech never repeats one word
  //    3+ times consecutively.
  //    Group 2 = the word only (NOT the leading space, which would break
  //    the backreference: (\s+\w+) would make \1 = " is" including space).
  out = out.replace(/(\s+)(\w+)(\s+\2){2,}.*$/i, "");
  // 2. Repeated punctuation 3+ times ("]]]]]]", "??????", "........",
  //    "?? .]]]]]") — strip from the first run onward.
  //    Safe: a single "." or "!" is normal; runs of 3+ are hallucination.
  out = out.replace(/([\][\]{}()?！？。，,、;；:：'"`~\-_=+*&^%$#@!.])\1{2,}.*$/, "");
  // 3. Trailing ghost tail AFTER a valid sentence ("...搞掂晒。謝謝觀看").
  //    ONE pattern, not four. The r3 (08Oct caption boilerplate), r4 (11Oct
  //    drama dialogue), r5 (06Nov 收看/聆聽 CTA) and r6 (07Nov composable
  //    thank-you) rounds were four copies of the same "strip the tail, keep
  //    the sentence before it" mechanism — r6's composable family already
  //    matches every Chinese token r3 and r5 listed; only "foreign language"
  //    and the subscribe CTA were unique to them.
  //    Fixed point, because tails stack ("…搞掂。謝謝觀看 謝謝大家觀看"): the
  //    old code needed one separate pass per pattern to reach the same result.
  for (let prev; out !== prev; ) {
    prev = out;
    out = out.replace(TRAILING_GHOST_TAIL, "");
  }
  return out.trimEnd();
};

/**
 * True if the text is ghost-only (pure hallucination) or strips down to
 * nothing meaningful. Mirrors stt-local-transcribe.js _isHallucination.
 */
const isGhostText = (txt) => {
  if (!txt) return false;
  if (GHOST_PATTERNS.some((re) => re.test(txt))) return true;
  // Mixed case: valid sentence + garbage tail — if nothing survives the
  // tail strip, the whole clip was hallucination.
  return !stripTrailingGarbage(txt);
};

/**
 * Clean a transcript for the NON-dictation paths (attachments, file STT,
 * video whisper). Returns "" when the text is ghost-only; otherwise returns
 * the text with garbage tails stripped + newline spam collapsed.
 * Dictation additionally runs command-word normalization in
 * stt-local-transcribe.js — that part stays dictation-only on purpose.
 */
// Clips at or below this size behave exactly like dictation (ghost-only
// clip = empty; CTA/drama tails stripped). Above it we are looking at a
// long video/file transcript — see LONG semantics below.
const SHORT_CLIP_MAX_CHARS = 600;

// Non-speech watermark / artifact removal for LONG transcripts. These are
// NEVER genuine speech: burned-in subtitle credits, "Foreign Language"
// decoder fallback literal, noise stage-directions, repeated-word spam.
const _stripLongArtifacts = (out) => {
  out = out.replace(/字幕\s*由[^。！!？\n]{0,40}[。！!？]?/g, " ");
  out = out.replace(/(?:Amara\.org|www\.subtitles[^\s。！!？\n]*|subtitles?\s+by\s+[^。！!？\n，,]{0,30})/gi, " ");
  out = out.replace(/\[?\s*foreign[\s\-]?language\s*\]?/gi, " ");
  out = out.replace(/未经著作权人书面许可|不得翻唱、翻录或使用|MING\s*PAO/gi, " ");
  // pure-noise bracketed lines ([音樂] [掌聲] (silence) …) when standalone
  out = out.replace(
    /^[\s\[\(【（]*(噪音|雜音|噪声|杂音|掌聲|掌声|笑聲|笑声|音樂|音乐|靜音|静音|silence|noise|applause|music|laughs?)[\s\]\)】）]*[。.，,]*$/gim,
    "",
  );
  // repeated single word 4+ times anywhere ("and and and and")
  out = out.replace(/(?:^|\s)(\w+)(?:\s+\1){3,}(?=\s|$)/gi, " ");
  return out.replace(/\s{2,}/g, " ").trim();
};

const cleanTranscript = (txt) => {
  if (!txt) return "";
  // LONG transcript semantics (video/file STT): a creator genuinely saying
  // 「多謝各位收看」 at the end of their video is REAL CONTENT — the r1-r7
  // full-block semantics would nuke a 2-hour transcript over a real outro.
  // Whisper only fabricates CTA ghosts on SILENT/NOISY SHORT tails; on long
  // real audio its artifacts are watermarks + noise, so strip only those.
  if (txt.length > SHORT_CLIP_MAX_CHARS) {
    return _stripLongArtifacts(txt);
  }
  // SHORT clip semantics — identical to dictation (proven r1-r7):
  // One strip pass, not two: isGhostText() already strips internally, then the
  // answer was stripped AGAIN on the next line — the same cascade run twice.
  if (GHOST_PATTERNS.some((re) => re.test(txt))) return "";
  let out = stripTrailingGarbage(txt).trim();
  if (!out) return "";
  // same newline/punct-spam hygiene as dictation (p25-U04), minus the
  // dictation command-word conversion which is context-specific.
  out = out.replace(/\r\n?/g, "\n");
  out = out.replace(/\n(?:[ \t]*\n){2,}/g, "\n");
  out = out.replace(/(?:^|\n)[ \t]*[.。,，、!?！？~～][ \t]*(?=\n|$)/g, "");
  out = out.replace(/(?:[.。,，!?！？~～][\s]*){4,}$/g, "");
  return out.trim();
};

module.exports = { GHOST_PATTERNS, stripTrailingGarbage, isGhostText, cleanTranscript };
