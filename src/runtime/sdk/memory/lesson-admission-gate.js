/**
 * lesson-admission-gate.js — SOURCE-LEVEL quality gate for the DCI learning dir.
 *
 * WHY THIS EXISTS (Boss directive 2026-11-03):
 *   An audit of ~/YOY/internal-docs/learning found 16,090 files, of which
 *   7,838 (47.5%) were under 1KB — conversation fragments, heartbeat records,
 *   restart dialogue, probe output. Mining the whole pool with a strict
 *   structural scorer surfaced only 21 real lessons (0.13%).
 *
 *   Root cause was NOT the mirror (agent-helpers._mirrorLearningToHub already
 *   had 4 filter layers). It was the two RAW writers that call fs.writeFileSync
 *   directly and never asked whether the content was worth keeping:
 *     - sdk/memory/LessonExtractor.js   → _writeMemory()   (zero gate)
 *     - sdk/memory/FailureDetector.js   → _writeMemory()   (20-char gate only)
 *
 *   Garbage on disk is not free: it is indexed, embedded, ranked, and injected
 *   back into LLM context as "lessons". 47% noise means the signal gets buried
 *   — exactly the failure the Boss reported ("lessons 冇 feel 到").
 *
 * DESIGN RULES
 *   1. PURE function — no fs, no clock, no env. Trivially unit-testable.
 *   2. CONSERVATIVE — when in doubt, ADMIT. Losing a real lesson is worse than
 *      keeping one mediocre file. Only reject on positive evidence of noise.
 *   3. EXPLAINABLE — every reject returns a machine-readable reason so the
 *      counter shows WHY the volume dropped (never a silent filter).
 *   4. NO REGRESSION — test workers (JEST_WORKER_ID / VITEST) bypass entirely;
 *      the gate must never make a test's tmpDir writes fail.
 */

"use strict";

/** Minimum substantive body length (chars, after header/meta stripping). */
const MIN_BODY_CHARS = 200;

/** Absolute hard floor — below this, not even a generous rule saves it. */
const HARD_FLOOR_CHARS = 60;

/**
 * A substance marker only counts if the body is at least this long.
 * Without this, a truncated conversation fragment ("I just tried 4 tool calls
 * (read today log, read commit message") passes on the word "commit" alone —
 * that exact string was a real false-admit from the 16K-file garbage pool.
 * A genuine root-cause/fix statement cannot be made in under 100 chars.
 */
const MARKER_MIN_CHARS = 100;

/**
 * Titles/tasks that are execution logs, not lessons.
 * Ported from agent-helpers._mirrorLearningToHub so both paths agree.
 *
 * [2026-12-09] UN-ANCHORED ON PURPOSE. The old form was /^…\[/: it only matched
 * a bracket at the very start of a line. LessonExtractor.formatLesson() writes
 * "Task: " + summary, so every scheduled-task record that went through that
 * writer carried its bracket one prefix later and sailed through: 17 caught at
 * line start vs 4,095 missed behind "Task: ". The marker is specific enough
 * (a bracketed ALL-CAPS tag) that it does not need the anchor.
 */
const LOG_TITLE_RX = /\[(?:SCHEDULED TASK FIRED|SCHEDULED|AME AUTO-FIRE|LATENCY PROBE)\b[^\]]*\]/i;

/** Transport/provider weather — other agents learn nothing from it. */
const TRANSPORT_NOISE_RX =
  /couldn'?t reach the ai provider|ai failed to respond after multiple attempts|please check your internet connection|auto[- ]switching:|ai_retryerror|connection (?:closed|reset) unexpectedly|stream (?:was )?interrupted|compressionTier undefined/i;

/** Pure lifecycle chatter: restarts, boot probes, heartbeats. */
const LIFECYCLE_NOISE_RX = /^(?:hi|hello|ok|okay|收到|明白|好|係|yes|no|please continue|continue)\s*[.!。！]?$/i;

/** Test-artifact markers — must never reach the shared hub. */
const TEST_ARTIFACT_RX = /\[MEMORY TEST\]|\[TEST ARTIFACT\]|\[E2E TEST\]/i;

/**
 * Substance markers — any ONE of these is enough to admit, regardless of length.
 * Chinese + English, because this codebase writes both.
 */
const SUBSTANCE_MARKERS = [
  /root\s*cause/i,
  /根[本源]?原因/,
  /真兇|元兇/,
  /診斷|诊断/,
  /\bfix(?:ed)?\b/i,
  /修[復复]|修好|已修/,
  /解決|解决|解法/,
  /\bverif(?:y|ied)\b/i,
  /驗證|验证/,
  /\bcommit\b|\bPR\s*#?\d+/i,
  /\bregression\b|回歸|回归/,
  /\blesson\b|教訓|教训/,
  /\bguard\b|\bgate\b|閘|闸/,
  /唔可以|不可|必須|必须|should\s+never|must\s+not/i,
];

/**
 * Strip headings, metadata bullet lines, and code fences so length checks
 * measure CONTENT, not boilerplate.
 * @param {string} raw
 * @returns {string}
 */
function substantiveText(raw) {
  const s = String(raw || "");
  const out = [];
  let inFence = false;
  for (const line of s.split("\n")) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*#/.test(line)) continue; // markdown heading
    // Metadata bullets written by the mirror/writers (- **Agent:** ...)
    if (/^\s*[-*]\s*\*\*(?:Agent|Date|Kind|Source|Domain|Priority|Tags|Severity):\*\*/.test(line)) continue;
    // Bare pointer/placeholder bodies
    if (/^\s*\(no detail\)\s*$/i.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

/**
 * CJK-aware effective length.
 *
 * A Chinese character carries roughly 2.5x the information of a Latin one
 * ("真兇：索引空表" vs "root cause: empty index"). Using a raw character count
 * would silently discard valid Chinese lessons — this codebase writes both
 * languages, so a length gate MUST normalise before comparing.
 *
 * @param {string} body
 * @returns {number} effective length in "Latin-character equivalents"
 */
function effLenForFloor(body) {
  return effectiveLength(body);
}

function effectiveLength(body) {
  const s = String(body || "");
  let cjk = 0;
  let total = 0;
  for (const ch of s) {
    total++;
    const cp = ch.codePointAt(0);
    const isCjk =
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xff00 && cp <= 0xffef);
    if (isCjk) cjk++;
  }
  // ASCII/other text keeps its RAW character count — zero behaviour change vs
  // the pre-CJK gate. Each CJK character adds +1.5 on top of its own count,
  // because one ideograph carries far more meaning than one Latin letter.
  return Math.round(total + cjk * 1.5);
}

/**
 * Decide whether a learning entry may be written to the DCI learning dir.
 *
 * @param {object} input
 * @param {string} [input.key]      filename key, e.g. "lesson_1789" / "failure_error_..."
 * @param {string} input.value      body that would be written
 * @param {string} [input.title]    optional title (falls back to key)
 * @param {string} [input.kind]     "lesson" | "failure" | other
 * @param {string} [input.source]   writer name, for the reason string
 * @returns {{admit: boolean, reason: string, bodyChars: number}}
 */
function admitLesson(input) {
  const key = String((input && input.key) || "");
  const title = String((input && input.title) || key);
  const value = String((input && input.value) || "");

  // Rule 4 — test workers never gated (would break tmpDir fixtures).
  if (process.env.JEST_WORKER_ID || process.env.VITEST) {
    return { admit: true, reason: "test-worker-bypass", bodyChars: value.length };
  }

  // Rule: empty is never a lesson.
  if (!value.trim()) {
    return { admit: false, reason: "empty-body", bodyChars: 0 };
  }

  // Rule: scheduled-task execution records are logs, not lessons.
  if (LOG_TITLE_RX.test(title) || LOG_TITLE_RX.test(value.slice(0, 200))) {
    return { admit: false, reason: "scheduled-task-log", bodyChars: value.length };
  }

  // Rule: probe/heartbeat titles ("LATENCY PROBE: reply OK").
  if (/^\s*LATENCY PROBE/i.test(title)) {
    return { admit: false, reason: "probe-record", bodyChars: value.length };
  }

  // Rule: test artifacts must never pollute the shared hub.
  if (TEST_ARTIFACT_RX.test(value) || TEST_ARTIFACT_RX.test(title)) {
    return { admit: false, reason: "test-artifact", bodyChars: value.length };
  }

  const body = substantiveText(value);

  // Rule: absolute floor — a two-word fragment is never a lesson.
  if (effLenForFloor(body) < HARD_FLOOR_CHARS) {
    return { admit: false, reason: "below-hard-floor", bodyChars: body.length };
  }

  // Rule: pure lifecycle chatter ("Hi", "OK", "收到").
  if (LIFECYCLE_NOISE_RX.test(body)) {
    return { admit: false, reason: "lifecycle-chatter", bodyChars: body.length };
  }

  // Rule: the lesson's own "Task:" line is pure lifecycle chatter.
  // [w1221 2026-12-18] LessonExtractor.formatLesson writes "Task: <summary>"
  // (e.g. "Task: Please continue"), so the anchored LIFECYCLE_NOISE_RX above
  // can never match — the body is the whole reply, not the phrase alone. The
  // gate admitted thousands of "Task: Please continue" transcripts that way
  // (lesson_1797597778853 = a 3KB dump of a "Please continue" turn).
  const _taskLine = /^\s*(?:\*\*)?Task(?:\*\*)?\s*:\s*(.+)$/m.exec(body);
  if (_taskLine && LIFECYCLE_NOISE_RX.test(_taskLine[1].trim())) {
    return { admit: false, reason: "lifecycle-task-title", bodyChars: body.length };
  }

  // Rule: transport weather without any learning content.
  const effLen = effectiveLength(body);
  const hasSubstance = effLen >= MARKER_MIN_CHARS && SUBSTANCE_MARKERS.some((rx) => rx.test(body));
  if (TRANSPORT_NOISE_RX.test(body) && !hasSubstance) {
    return { admit: false, reason: "transport-noise", bodyChars: body.length };
  }

  // Rule: below the soft minimum AND no substance marker → fragment.
  if (body.length < MIN_BODY_CHARS && !hasSubstance) {
    return { admit: false, reason: "short-no-substance", bodyChars: body.length };
  }

  // Otherwise admit — conservative default (rule 2).
  return { admit: true, reason: hasSubstance ? "substance-marker" : "sufficient-length", bodyChars: body.length };
}

module.exports = {
  admitLesson,
  substantiveText,
  effectiveLength,
  MIN_BODY_CHARS,
  HARD_FLOOR_CHARS,
  MARKER_MIN_CHARS,
  // exported for tests
  _internals: {
    LOG_TITLE_RX,
    TRANSPORT_NOISE_RX,
    LIFECYCLE_NOISE_RX,
    TEST_ARTIFACT_RX,
    SUBSTANCE_MARKERS,
  },
};
