"use strict";
/**
 * mission-miner.js — turn raw user messages into a CLEAN, BOUNDED MISSION.md.
 *
 * WHY THIS EXISTS (root-cause fix, 2026-11-08):
 *   The old in-line miner in relay-context-methods.js used raw mid-string regex
 *   matches:
 *       /(?:don'?t|never|always|...)\s+[^.!?\n]{10,200}/gi
 *       /(?:you keep|again|I told you|...)\s*[^.!?\n]{5,200}/gi
 *   Consequences observed in GraceRoy/topics/home/MISSION.md:
 *     - Fragments cut mid-sentence ("always the size is too small it can be
 *       that if there's any moreover is often you have the word inside...")
 *     - Bare keyword entries ("- again") — the regex matched the word alone
 *     - Entries never expired: every run re-added the previous file's bullets
 *       (existingDirectives → Set), so weeks-old one-liners were still injected
 *       into the system prompt as "ACTIVE DIRECTIVES (NEVER IGNORE)".
 *   Net effect: after EVERY restart the agent read a pile of stale half-sentences
 *   instead of the current mission → it re-reported old items and appeared to
 *   have "lost the plot" even though the real work state was on disk.
 *
 * THIS MODULE: sentence-scoped mining (never mid-sentence), quality gates,
 * date stamps, age expiry, dedupe, hard caps. Pure functions, zero I/O.
 */

const DEFAULT_MAX_AGE_DAYS = 21;
const MAX_DIRECTIVES = 12;
const MAX_MISTAKES = 8;
const MIN_WORDS = 6;
const MIN_CHARS = 30;

const DIRECTIVE_HINT =
  /(?:don'?t|do not|never|always|must|need to|have to|remember to|make sure|ensure|important)\b|(?:唔好|唔該|一定要|千祈|記住|永遠|確保|唔可以|必須|要記住|唔准)/i;
const MISTAKE_HINT =
  /(?:you keep|again\b|i told you|how many times|unacceptable|wasted|derail|off track|wrong direction|still not)\b|(?:你又|每次|講過|幾次|唔可以再|搞亂|亂晒|錯晒|唔見曬|冇咗)/i;

/** Collapse whitespace and strip markdown/quote noise. */
function normalize(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[>*_`#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split into sentences on terminal punctuation AND on hard separators
 * (newline handled by normalize → single space, so we rely on punctuation).
 * A sentence is the ONLY unit of extraction: this is what prevents
 * mid-sentence fragments from being captured.
 */
function splitSentences(text) {
  return normalize(text)
    .split(/(?<=[.!?;。！？；])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function wordCount(s) {
  return s.split(/\s+/).filter(Boolean).length;
}

/** Trim a sentence to a clean clause boundary, never mid-word. */
function tidyClause(sentence, maxChars = 180) {
  let s = sentence.trim().replace(/^[-–—:,\s]+/, "");
  // Strip leading conversational filler that carries no directive content.
  s = s.replace(/^(?:ok(?:ay)?|hi|hello|hey|thanks|please|and|so|but|also|then|again)\b[,:\s]+/i, "");
  if (s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 60 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, "") + "…";
}

/** Cheap language detection so we can drop the word-count gate for CJK text. */
function isCjk(s) {
  const cjk = (s.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return cjk >= s.replace(/\s/g, "").length * 0.3;
}

/**
 * Quality gate for a candidate clause.
 * @returns {boolean} true when the clause is substantive enough to be a directive
 */
function isSubstantive(clause) {
  if (!clause) return false;
  const c = clause.trim();
  if (c.length < MIN_CHARS) return false;
  // Must not be a raw keyword / filler-only entry ("again", "again your plan")
  const stripped = c
    .replace(/\bagain\b/gi, "")
    .replace(/[^a-zA-Z\u3400-\u9fff]/g, " ")
    .trim();
  if (!stripped) return false;
  if (!isCjk(c) && wordCount(c) < MIN_WORDS) return false;
  // Reject fragments that clearly start mid-thought
  if (/^(?:is|are|was|were|it|that|which|because|所以|因為)\b/i.test(c) && wordCount(c) < 10) return false;
  return true;
}

function dedupeKey(s) {
  return s.toLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/g, "");
}

/**
 * Mine directives + mistakes out of user messages.
 *
 * @param {Array<{text?:string,content?:string,timestamp?:number|string}>} userMessages
 * @param {{now?:number,maxAgeDays?:number,maxDirectives?:number,maxMistakes?:number}} [opts]
 * @returns {{directives:Array<{text:string,date:string}>, mistakes:Array<{text:string,date:string}>}}
 */
function mine(userMessages, opts = {}) {
  const now = Number(opts.now) || Date.now();
  const maxAgeDays = Number(opts.maxAgeDays) || DEFAULT_MAX_AGE_DAYS;
  const maxDirectives = Number(opts.maxDirectives) || MAX_DIRECTIVES;
  const maxMistakes = Number(opts.maxMistakes) || MAX_MISTAKES;
  const cutoff = now - maxAgeDays * 86400000;
  // Low-traffic topics can sit idle for weeks: also consider the last
  // RECENT_USER_FLOOR user messages even if they fall outside the age window,
  // so a quiet topic does not lose its (still relevant) working directives.
  const RECENT_USER_FLOOR = Number(opts.recentUserFloor) || 12;

  const dMap = new Map(); // key -> {text, date, ts}
  const mMap = new Map();

  const put = (map, clause, ts) => {
    const text = tidyClause(clause);
    if (!isSubstantive(text)) return;
    const key = dedupeKey(text).slice(0, 120);
    if (!key) return;
    const prev = map.get(key);
    // Keep the NEWEST occurrence (freshest wording) but oldest ts is irrelevant.
    if (!prev || ts >= prev.ts) {
      map.set(key, { text, date: new Date(ts).toISOString().slice(0, 10), ts });
    }
  };

  const list = Array.isArray(userMessages) ? userMessages : [];
  const floorIdx = Math.max(0, list.length - RECENT_USER_FLOOR);
  for (let idx = 0; idx < list.length; idx++) {
    const msg = list[idx];
    const raw = msg && (msg.text || msg.content);
    if (!raw) continue;
    const t = typeof msg.timestamp === "number" ? msg.timestamp : Date.parse(msg.timestamp || "");
    const ts = Number.isFinite(t) && t > 0 ? t : now;
    const inFloor = idx >= floorIdx;
    if (ts < cutoff && !inFloor) continue; // age expiration (floor exempt)
    for (const sentence of splitSentences(raw)) {
      if (sentence.length < 8) continue;
      if (DIRECTIVE_HINT.test(sentence)) put(dMap, sentence, ts);
      if (MISTAKE_HINT.test(sentence)) put(mMap, sentence, ts);
    }
  }

  const toList = (map, max) =>
    [...map.values()]
      .sort((a, b) => a.ts - b.ts)
      .slice(-max)
      .map(({ text, date }) => ({ text, date }));

  return { directives: toList(dMap, maxDirectives), mistakes: toList(mMap, maxMistakes) };
}

/**
 * Render MISSION.md content. Entries are date-stamped so staleness is visible
 * and so a later run can expire them.
 */
function render(mined, opts = {}) {
  const now = opts.nowLabel || new Date().toISOString();
  const dirs = (mined && mined.directives) || [];
  const mistakes = (mined && mined.mistakes) || [];
  let out = "# 🎯 MISSION.md — Active Directives & Mistakes\n";
  out += `> Auto-updated at ${now}\n`;
  out += `> Window: last ${opts.maxAgeDays || DEFAULT_MAX_AGE_DAYS} days · max ${MAX_DIRECTIVES} directives / ${MAX_MISTAKES} mistakes\n`;
  out += "> ALWAYS loaded into system prompt. NEVER ignore directives here.\n\n";
  out += "## ⛔️ ACTIVE DIRECTIVES (user instructions)\n";
  out += dirs.length ? dirs.map((d) => `- [${d.date}] ${d.text}`).join("\n") + "\n" : "- (none captured yet)\n";
  if (mistakes.length) {
    out += "\n## ⚠️ MISTAKES TO AVOID (user corrections)\n";
    out += mistakes.map((m) => `- [${m.date}] ${m.text}`).join("\n") + "\n";
  }
  return out;
}

module.exports = {
  mine,
  render,
  // exported for tests / reuse
  normalize,
  splitSentences,
  isSubstantive,
  tidyClause,
  DEFAULT_MAX_AGE_DAYS,
  MAX_DIRECTIVES,
  MAX_MISTAKES,
};
