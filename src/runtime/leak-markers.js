/**
 * leak-markers.js — SINGLE SOURCE OF TRUTH for every internal marker that must
 * never reach the user. (W1, 2026-10-20)
 *
 * WHY THIS MODULE EXISTS
 *   Before this file the same marker set was re-implemented in SIX places:
 *     1. src/runtime/sdk/agent.js            onStream hold/suppress (memory only)
 *     2. src/chatroom/relay-config-methods.js _sanitizeResponse (memory + markup)
 *     3. src/main/topics/topic-manager.js     save chokepoint (memory only)
 *     4. src/runtime/internal-marker-migration.js  startup backfill (memory only)
 *     5. src/renderer/js/index-inline-1.js    ad-hoc regex (memory only)
 *     6. src/renderer/js/topic-sidebar.js     ad-hoc regex (memory only)
 *
 *   Only #2 knew about tool-call markup, and NONE of them held a SPLIT tool
 *   markup chunk on the LIVE stream. Consequence (observed by Boss, repeatedly):
 *   a provider that streams `<｜｜DSML｜｜ calls>` as plain `content` paints the
 *   raw block straight into the chatroom — `sanitize-tool-markup` only cleans it
 *   at save time, i.e. one frame too late. Same class as the 2026-09-24
 *   internal-memory leak: different marker, same missing chokepoint.
 *
 * CONTRACT (all pure, no I/O, never throws)
 *   LEAK_OPEN           — sentinel for the memory block
 *   MEMORY_HEADER_PREFIXES — unmarked DCI block headers (defence in depth)
 *   holdPrefixes()      — union of memory + tool-markup prefixes for stream hold
 *   hasLeak(text)       — boolean, any marker present
 *   stripMemoryMarkers(text) — remove [[INTERNAL-MEMORY-CONTEXT]] blocks + headers
 *   stripLeaks(text)    — memory markers + tool-call markup
 *
 * SAFETY: a bare *mention* of a marker (e.g. a lesson doc discussing this very
 * bug) must survive the startup migration. Only real blocks are removed there;
 * the runtime save path strips unconditionally because it runs on message text.
 */

const LEAK_OPEN = "[[INTERNAL-MEMORY-CONTEXT";

/**
 * [ROOT FIX 2026-11-18, port of window #797] Internal FILE content (md docs:
 * beats/missions/plans/ops/memories) previously carried NO marker — once
 * read_file returned it, every layer treated it as plain text and agents echoed
 * internal documents to users. read_file now wraps internal-zone content in
 * [[INTERNAL-FILE-CONTEXT path="…"]] at the tool layer, so ANY echo is
 * strippable by this same registry — provenance travels with the content.
 */
const FILECTX_OPEN = "[[INTERNAL-FILE-CONTEXT";
const FILECTX_BLOCK_RE = /\[\[INTERNAL-FILE-CONTEXT[^\]]*\]\][\s\S]*?\[\[\/INTERNAL-FILE-CONTEXT\]\]\s*/g;
const FILECTX_ORPHAN_RE = /\[\[INTERNAL-FILE-CONTEXT[^\]]*\]\][\s\S]*$/g;
const FILECTX_STRAY_CLOSE_RE = /\[\[\/INTERNAL-FILE-CONTEXT\]\]/g;

/** Unmarked DCI block headers — an older path or a model that dropped markers. */
const MEMORY_HEADER_PREFIXES = [
  "\u{1F4CC} RELEVANT FACTS",
  "RELEVANT FACTS:",
  "KNOWLEDGE BASE PREVIEWS",
  "RELATED SESSIONS (same topic",
  "[SYSTEM-INJECTED INTERNAL CONTEXT",
];

/** Prefixes used by the stream hold gate (memory side). */
const MEMORY_HOLD_PREFIXES = [LEAK_OPEN, ...MEMORY_HEADER_PREFIXES, FILECTX_OPEN];

// ── Memory-block regexes (identical to pre-existing behaviour) ──────────────
const MEMCTX_RE = /\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g;
const STRAY_CLOSE_RE = /\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g;
const ORPHAN_OPEN_RE = /\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/;
const ORPHAN_OPEN_SIG_RE =
  /\[\[INTERNAL-MEMORY-CONTEXT\]\](?=[\s\S]*?(?:RELEVANT FACTS:|KNOWLEDGE BASE PREVIEWS:|RELATED SESSIONS \(same topic|\[SYSTEM-INJECTED INTERNAL CONTEXT))[\s\S]*/;

/** Two-header signature of an UNMARKED DCI block (defence in depth). */
const UNMARKED_DCI_RE = /\u{1F4CC}\s*RELEVANT FACTS:[\s\S]*$|RELEVANT FACTS:[\s\S]*$/;

/** `__YOY_THINK__` reasoning frames. */
const THINK_FRAME_RE = /__YOY_THINK__[\s\S]*?(?:__\/YOY_THINK__|$)/g;

/**
 * Inbound attribution banner (2026-09-26). agent.js prefixes the injected DCI
 * block with a bracketed banner so the model cannot mistake it for a second
 * user turn. If the model echoes it, the user sees "SYSTEM-INJECTED INTERNAL
 * CONTEXT" in their chatroom — same class of leak as the marker itself.
 */
const BANNER_RE = /\[SYSTEM-INJECTED INTERNAL CONTEXT[^\]]*\]?/g;

function _markup() {
  // Lazy require: keeps load order safe (agent.js loads before chatroom modules
  // in some boot paths) and lets tests stub it.
  try {
    return require("../chatroom/sanitize-tool-markup");
  } catch {
    return null;
  }
}

/**
 * Stream-hold prefixes: memory markers + every tool-markup dialect.
 * A chunk ending mid-prefix must be HELD, not forwarded, so a marker split
 * across chunks can never paint the bubble.
 */
function holdPrefixes() {
  const m = _markup();
  const toolPrefixes = (m && m.TOOL_MARKUP_PREFIXES) || [];
  const out = [];
  for (const p of MEMORY_HOLD_PREFIXES) if (!out.includes(p)) out.push(p);
  for (const p of toolPrefixes) if (!out.includes(p)) out.push(p);
  return out;
}

/** True when the text carries any internal marker we must never show. */
function hasLeak(text) {
  if (typeof text !== "string" || !text) return false;
  if (text.includes(LEAK_OPEN)) return true;
  if (text.includes("[[/INTERNAL-MEMORY-CONTEXT]]")) return true;
  if (text.includes(FILECTX_OPEN)) return true;
  if (text.includes("[[/INTERNAL-FILE-CONTEXT]]")) return true;
  if (text.includes("__YOY_THINK__")) return true;
  for (const p of MEMORY_HEADER_PREFIXES) if (text.includes(p)) return true;
  const m = _markup();
  if (m && typeof m.hasToolMarkup === "function") {
    try {
      if (m.hasToolMarkup(text)) return true;
    } catch {
      /* non-fatal: markup detector unavailable/broken - isLeak() must never throw into a send path (expected, undocumented before 2026-11-16) */
    }
  }
  return false;
}

/**
 * Remove internal-memory markers from message text (save chokepoints).
 * Strips unconditionally: these run on message text, never on documentation.
 */
function stripMemoryMarkers(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  if (out.includes("__YOY_THINK__")) out = out.replace(THINK_FRAME_RE, "");
  if (out.includes(LEAK_OPEN)) {
    out = out.replace(MEMCTX_RE, "");
    out = out.replace(ORPHAN_OPEN_RE, ""); // orphan open: rest is injected memory
  }
  if (out.includes("[[/INTERNAL-MEMORY-CONTEXT]]")) out = out.replace(STRAY_CLOSE_RE, "");
  if (out.includes(FILECTX_OPEN)) {
    out = out.replace(FILECTX_BLOCK_RE, "");
    out = out.replace(FILECTX_ORPHAN_RE, "");
  }
  if (out.includes("[[/INTERNAL-FILE-CONTEXT]]")) out = out.replace(FILECTX_STRAY_CLOSE_RE, "");
  if (out.includes("[SYSTEM-INJECTED INTERNAL CONTEXT")) out = out.replace(BANNER_RE, "");
  if (out.includes("RELEVANT FACTS:") && /KNOWLEDGE BASE PREVIEWS:|RELATED SESSIONS/.test(out)) {
    out = out.replace(UNMARKED_DCI_RE, "");
  }
  return out;
}

/**
 * Remove internal tool-failure disclosure from user-facing text (2026-12-15).
 * Boss directive: HQ agents need failures, production users must never see them.
 * Line-oriented and fence-aware: only FULL lines that start a failure
 * disclosure, or that carry an internal-only tool error token, are dropped.
 * Everything else (headings, prose, code fences) survives untouched.
 */
function stripFailureNarration(text) {
  if (typeof text !== "string" || !text) return text;
  // line begins with a failure-disclosure lead-in (optional md heading / bullet / bold / emoji)
  // [2026-12-24] ReDoS fix. LEAD/TOOLFAIL chained ~9 optional groups, each with its
  // own whitespace star — the classic nested-quantifier shape that backtracks
  // exponentially on a long line of spaces/asterisks (security/detect-unsafe-regex).
  // Same semantics in linear time: peel the optional markdown/bold/emoji tokens in a
  // bounded loop, then test a FLAT literal. No nested quantifiers anywhere.
  var LEAD_TOKENS = [
    /^\s+/,
    /^#{1,6}[ \t]*/,
    /^[-*+][ \t]*/,
    /^\*\*[ \t]*/,
    /^(?:Boss|老闆)[ \t]*[—–:：,，\-]?[ \t]*/u,
    /^(?:❌|⚠️)[ \t]*/u,
    /^(?:唯一|失敗|先)+[ \t]*/u,
  ];
  var _peelFailurePrefix = function (line) {
    var s = line;
    for (var pass = 0; pass < 12; pass++) {
      var before = s;
      for (var k = 0; k < LEAD_TOKENS.length; k++) s = s.replace(LEAD_TOKENS[k], "");
      if (s === before) break;
    }
    return s;
  };
  var _isFailureLead = function (line) {
    return /^(?:交代|話你知)/u.test(_peelFailurePrefix(line));
  };
  var _isToolFailLine = function (line) {
    return /^TOOL FAILED\b/i.test(_peelFailurePrefix(line));
  }; // internal-only tool error tokens — never legitimate user content
  var INNER = /M6 gate|not whitelisted|PIN ANCHOR NOT FOUND|輸出被截短|輸出被截斷|唔在白名單|schema 錯|我嘅參數錯誤/i;
  var lines = text.split("\n");
  var out = [];
  var inFence = false;
  var removed = false;
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (/^\s*```/.test(ln)) {
      inFence = !inFence;
      out.push(ln);
      continue;
    }
    if (!inFence && (_isFailureLead(ln) || _isToolFailLine(ln) || INNER.test(ln))) {
      removed = true;
      continue;
    }
    out.push(ln);
  }
  // NO-OP contract: when nothing matched, return the input byte-identical so
  // existing callers/tests keep their exact whitespace behaviour.
  if (!removed) return text;
  return out
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n{3,}/g, "\n\n");
}

/** Full strip: memory markers + tool-call markup. */
function stripLeaks(text) {
  if (typeof text !== "string" || !text) return text;
  let out = stripFailureNarration(stripMemoryMarkers(text));
  const m = _markup();
  if (m && typeof m.hasToolMarkup === "function" && typeof m.stripToolMarkup === "function") {
    try {
      if (m.hasToolMarkup(out)) out = m.stripToolMarkup(out);
    } catch {
      /* non-fatal: markup stripper unavailable/broken - stripLeaks() must never throw into a send path (expected, undocumented before 2026-11-16) */
    }
  }
  return out;
}

module.exports = {
  LEAK_OPEN,
  FILECTX_OPEN,
  MEMORY_HEADER_PREFIXES,
  MEMORY_HOLD_PREFIXES,
  holdPrefixes,
  hasLeak,
  stripMemoryMarkers,
  stripFailureNarration,
  stripLeaks,
  // exported for the startup migration's conservative mode
  _internal: { MEMCTX_RE, STRAY_CLOSE_RE, ORPHAN_OPEN_SIG_RE, ORPHAN_OPEN_RE, FILECTX_BLOCK_RE, FILECTX_ORPHAN_RE },
};
