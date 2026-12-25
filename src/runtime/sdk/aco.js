const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
const logger = require("../logger.js");
/**
 * YOY Adaptive Context Orchestrator (ACO) — V2.2 Adaptive Budget Governor
 * ─────────────────────────────────────────────────────────────────────────────
 * V2.2 CHANGE: Adaptive context window tier scaling.
 * Budget % now auto-adjusts based on model context window RANGE to prevent
 * quality degradation (Chroma 2025 research: degradation is proportional to
 * absolute token count, not just % of window).
 *
 * What ACO does:
 *   1. Detects model context window size from registry
 *   2. Applies adaptive scaling based on context window RANGE (not exact size)
 *   3. Calculates budget = (contextWindow × profile% × rangeScale) − overhead
 *   4. Trims oldest messages to fit within that budget
 *   5. Detects topic shifts and builds topic cards
 *   6. Emergency auto-reset ONLY at 95% (true crisis)
 *
 * Architecture:
 *   Layer 1 — Real-time token meter (preflight contextUtilization)
 *   Layer 2 — Context Window Governor (THIS FILE) — adaptive budget trimming
 *   Layer 3 — Topic-aware history compaction (Topic Cards)
 *   Layer 4 — Graduated Summarizer (message-count based compression)
 */

const { detectTopicShift, buildTopicCard } = require("./topic-detector");

// ── User-selectable context profiles ──
// [CTX-V3 2026-12-21] Boss directive: the profile % IS the budget target.
// The old per-profile caps (240K / 400K / 520K) silently cut a 1M window to
// 21.6% / 37.6% / 49.6%, and the compression trigger (pct > profile %) could
// never fire because the budget sat far below the trigger. New scheme:
// 50 / 65 / 80 % of the window. One absolute ceiling guards only 2M+ windows
// (quality tracks absolute tokens — Chroma 2025 / RULER) and it sits at 80%
// of a 1M window, so no <=1M profile is ever clipped.
const ABSOLUTE_HISTORY_CEILING = 800_000;

const CONTEXT_PROFILES = {
  light: {
    label: "Light",
    icon: "☀️",
    description: "Quick tasks — half the window",
    targetUtilization: 0.5,
    maxHistoryTokens: null,
  },
  balanced: {
    label: "Balanced",
    icon: "⚖️",
    description: "Default — smart trade-off",
    targetUtilization: 0.65,
    maxHistoryTokens: null,
  },
  heavy: {
    label: "Heavy",
    icon: "🔋",
    description: "Deep work — maximum retention",
    targetUtilization: 0.8,
    maxHistoryTokens: null,
  },
};

// ── V2.2: Adaptive Context Window Tiers ─────────────────────────────────────
// Scale factors applied to profile % based on model context window RANGE.
// Why: Chroma 2025 research proves quality degrades proportional to ABSOLUTE
// token count (not %). A 1M window at 85% = 850K tokens = catastrophic quality
// loss. These ranges auto-tighten % for larger windows to cap absolute tokens.
//
// Ranges use ≤ boundaries so models with slightly more/less than standard sizes
// (e.g., 131K, 195K, 480K, 976K) are grouped correctly.
const CONTEXT_WINDOW_TIERS = [
  { maxTokens: 128_000, label: "standard", scale: 1.0 }, // ≤128K: current behavior unchanged
  { maxTokens: 256_000, label: "extended", scale: 0.92 }, // 128K-256K: slight tightening
  { maxTokens: 512_000, label: "large", scale: 0.8 }, // 256K-512K: moderate tightening
  { maxTokens: 1_000_000, label: "huge", scale: 0.7 }, // 512K-1M: moderate tightening
  { maxTokens: Infinity, label: "massive", scale: 0.6 }, // 1M+: significant but not aggressive
];

// System prompt + tools + output reserve overhead (in tokens)
const CONTEXT_OVERHEAD = {
  systemPrompt: 12000, // Actual YOY system prompt: SOUL + rules + DCI + tools (~12K tokens)
  toolSchemas: 3500,
  outputReserve: 8000, // Reserve for LLM response output (increased for tool-heavy tasks)
};

// Chars per token for LATIN text, expressed on the SAME scale as _weightedChars()
// below (which folds CJK into Latin-char equivalents: cjk*4.55 == cjk/1.1*5).
//
// [R09-F001 2026-10-11] This was 2.5. That put the char BUDGET (estimateChars)
// on a 2.5-chars/token scale while _weightedChars() measured the SAME messages
// on a 5-chars/token scale, so the two halves of one comparison disagreed by 2x:
// trimming fired at roughly HALF of ACO's own intended budget (premature
// compression), and CJK history was priced 2.27x more leniently here than by the
// tool-result offloader, which feeds the very same context budget. Both now use
// the GLM-measured calibration the offloader already shipped: 5.0 Latin /
// 1.1 CJK chars per token.
const CHARS_PER_TOKEN = 5.0;

// Auto-reset threshold — ONLY fire at true emergency (95%)
const AUTO_RESET_THRESHOLD = 0.95;

// [CTX-V3 W3-1] Two-tier safety net. S1 (soft) at 90% of the window sheds
// Zone-3 (summary/topic) messages only — it NEVER folds. S2 (hard) at 95% is
// the existing structured emergency fold (keep last 10 verbatim).
const SAFETY_NET_S1_THRESHOLD = 0.9;

/**
 * Resolve profile name to profile object. Falls back to 'balanced'.
 */
function resolveProfile(profileName) {
  return CONTEXT_PROFILES[profileName] || CONTEXT_PROFILES.balanced;
}

/**
 * V2.2: Get the adaptive tier for a given context window size.
 * Returns the matching tier object with scale factor and label.
 *
 * @param {number} contextWindow - Model's context window in tokens
 * @returns {{ scale: number, label: string, maxTokens: number }}
 */
function getContextWindowTier(contextWindow) {
  for (const tier of CONTEXT_WINDOW_TIERS) {
    if (contextWindow <= tier.maxTokens) return tier;
  }
  return CONTEXT_WINDOW_TIERS[CONTEXT_WINDOW_TIERS.length - 1]; // massive fallback
}

/**
 * Calculate the chat history token budget with adaptive scaling.
 *
 * V2.2: Budget = (contextWindow × profile% × tierScale) − overhead
 *
 * @param {number} contextWindow - Model's total context window in tokens
 * @param {string} profileName - 'light' | 'balanced' | 'heavy'
 * @returns {number} available tokens for chat history
 */
function calculateBudget(contextWindow, profileName = "balanced") {
  const profile = resolveProfile(profileName);
  // [CTX-HONOR 2026-11-09] Boss directive: the selected profile % IS the target.
  // The old formula multiplied the % by tier.scale (heavy on a 1M window =
  // 0.85 x 0.70 = 59.5%), so a user who chose "Heavy 85%" silently received
  // barely more than half of it. That is the root of "memory feels weak".
  // Replacement: honour the profile % as-is, but cap the ABSOLUTE number of
  // history tokens so a 2M+ window cannot silently balloon to 1.7M tokens
  // (Chroma 2025: quality degrades with absolute token count).
  //   128K heavy   -> 108,800 tokens (unchanged)
  //   1M   heavy   -> 850,000 tokens (85% honoured)
  //   2M   heavy   -> 850,000 tokens (absolute ceiling protects quality)
  // [CTX-V3 W1-3 2026-12-21] The % applies to the USABLE window (window − fixed
  // overhead), not to the raw window. Subtracting 23.5K AFTER the % pushed every
  // profile down a flat 23.5K (200K balanced 106.5K -> 114.7K; 1M heavy
  // 776.5K -> 781.2K) and made the trigger disagree with the budget.
  const overhead = CONTEXT_OVERHEAD.systemPrompt + CONTEXT_OVERHEAD.toolSchemas + CONTEXT_OVERHEAD.outputReserve;
  const usableWindow = Math.max(contextWindow - overhead, 0);
  const targetTokens = usableWindow * profile.targetUtilization;
  // [CTX-CAP v2.4 2026-12-03] Boss directive: lower the base % AND cap each
  // profile's ABSOLUTE history tokens. Reason (Chroma Context Rot 2025 /
  // RULER): quality tracks ABSOLUTE token count, and the EFFECTIVE context of
  // a 1M-window model is ~400K. Percentages alone let 1M-heavy reach 576K
  // (44% past that boundary). Per-profile caps keep the three tiers
  // meaningfully different on big windows while respecting the boundary.
  //   128K light 0.45 -> 57,600  (cap not hit) = 34,100 history
  //   128K heavy 0.65 -> 83,200  (cap not hit) = 59,700 history
  //   1M   light      -> 240,000 (profile cap) = 216,500 history
  //   1M   balanced   -> 400,000 (profile cap) = 376,500 history  <- 400K optimum
  //   1M   heavy      -> 520,000 (profile cap) = 496,500 history
  //   2M   heavy      -> 520,000 (absolute ceiling protects quality)
  // [CTX-V3 2026-12-21] No per-profile absolute cap: the % is the spec.
  // Only the single quality ceiling applies (2M+ windows).
  const cappedTokens = Math.min(targetTokens, ABSOLUTE_HISTORY_CEILING);
  return Math.max(Math.floor(cappedTokens), 1000); // Floor of 1000 tokens
}

/**
 * [CTX-V3 W1-3 2026-12-21] Window utilisation at which compression should fire.
 *
 * Defect A: `didCompress` compared contextUtilization (a fraction of the WHOLE
 * window) against the profile %. But the profile % is a budget on HISTORY tokens,
 * while 23.5K of fixed overhead is always spent as well — so the two disagreed:
 * a session at "80%" on a 1M window was still inside budget, and on 128K light
 * the trigger fired at 64K TOTAL (only 40.5K of history against a 52.25K budget).
 *
 * Trigger = (history budget + fixed overhead) / window.
 */
function calculateCompressionTrigger(contextWindow, profileName = "balanced") {
  const budget = calculateBudget(contextWindow, profileName);
  const overhead = CONTEXT_OVERHEAD.systemPrompt + CONTEXT_OVERHEAD.toolSchemas + CONTEXT_OVERHEAD.outputReserve;
  return (budget + overhead) / contextWindow;
}

/**
 * Estimate token count from character count.
 */
function estimateTokens(charCount) {
  return Math.ceil(charCount / CHARS_PER_TOKEN);
}

/**
 * Estimate character count from token count.
 */
function estimateChars(tokenCount) {
  return Math.floor(tokenCount * CHARS_PER_TOKEN);
}

/**
 * Trim messages from the oldest end to fit within the char budget.
 * This is the ONLY trimming logic — no hardcoded turn counts.
 *
 * @param {Array} messages - Processed messages (after GraduatedSummarizer)
 * @param {number} maxChars - Maximum characters allowed
 * @returns {Object} { trimmed: Array, removedCount: number, totalChars: number }
 */
// [R09] CJK-aware weighted size: Latin char = 1 unit (2.5/token), CJK char =
// 1.67 units (1.5 chars/token). Keeps budgetChars comparison untouched while
// measuring true token weight — prevents CJK history overflowing the window.
function _weightedChars(str) {
  // [C949 2026-11-12] Delegated to the single script-weights source of truth.
  // Calibration pins preserved: Latin char = 1 unit, dense char = 5.6 units
  // ([dae97a39a] 5.0/0.9 ≈ 5.6 — real Han ≈1.4 tok/char; was 4.55, 23%
  // optimistic and the direct cause of Grace/Eric CJK overflows). Adds wide
  // (Arabic/Hebrew/Cyrillic/Greek) + Brahmic coverage the old regex lacked.
  return require("./script-weights").weightedChars(str);
}

// [CTX-V3 W2-2] Zone-1 floor + continuous Zone-3-only trim (defect D).
//
// BEFORE: trimToFitBudget() dropped the oldest messages one by one with NO
// zone awareness and NO floor. Under a tight budget it would happily eat the
// NEWEST verbatim (Zone 1) messages — the part of the conversation the user
// just had — and it had no notion of "the summary zone is the only zone a
// budget trim may touch".
//
// Contract locked here (see trimZone3Only):
//   - a budget trim may ONLY remove Zone-3 messages (summary / topic tiers)
//   - removal is CONTINUOUS from the oldest end (always a prefix → no holes)
//   - Zone 1 (verbatim "_tier === full") is NEVER removed
//   - at least ZONE1_FLOOR messages always survive
//   - when Zone 3 alone is not enough the trim STOPS and reports
//     zone3Exhausted: true — the two-layer safety net (S1 90% / S2 95%) owns
//     the rest, never this silent path.
const ZONE1_FLOOR = 10;
const ZONE3_TIERS = new Set(["summary", "topic"]);

function _isZone3(m) {
  return !!(m && typeof m._tier === "string" && ZONE3_TIERS.has(m._tier));
}

function _msgWeight(m) {
  return _weightedChars((m && (m.content || m.text)) || "") + 40;
}

function trimZone3Only(messages, maxChars, opts = {}) {
  if (!messages || messages.length === 0) {
    return {
      trimmed: [],
      removedCount: 0,
      totalChars: 0,
      zone3Removed: 0,
      zone3Exhausted: false,
    };
  }

  const n = messages.length;
  const floor = Math.min(Number.isFinite(opts.floor) ? Math.max(0, Math.floor(opts.floor)) : ZONE1_FLOOR, n);

  let totalChars = 0;
  for (const m of messages) totalChars += _msgWeight(m);

  if (totalChars <= maxChars) {
    return {
      trimmed: messages,
      removedCount: 0,
      totalChars,
      zone3Removed: 0,
      zone3Exhausted: false,
    };
  }

  // Continuous from the oldest end: stop at the first non Zone-3 message,
  // at the floor, or as soon as the budget is met.
  let idx = 0;
  while (idx < n - floor && totalChars > maxChars && _isZone3(messages[idx])) {
    totalChars -= _msgWeight(messages[idx]);
    idx++;
  }

  const trimmed = messages.slice(idx);
  const zone3Exhausted = totalChars > maxChars;

  if (idx > 0) {
    logger.debug(
      `[ACO] Zone-3 trim: removed ${idx} oldest summary/topic messages, ` +
        `${totalChars.toLocaleString()} chars remaining (budget: ${maxChars.toLocaleString()})` +
        (zone3Exhausted ? " — Zone 3 exhausted, deferring to safety net" : ""),
    );
  }

  return {
    trimmed,
    removedCount: idx,
    totalChars,
    zone3Removed: idx,
    zone3Exhausted,
  };
}

function trimToFitBudget(messages, maxChars) {
  if (!messages || messages.length === 0) {
    return { trimmed: [], removedCount: 0, totalChars: 0 };
  }

  // [CTX-V3 W2-2] Zone-tagged history (the real GS pipeline tags every message
  // with _tier) takes the zone-aware path. Untagged arrays keep the original
  // oldest-first behaviour below, byte-for-byte — they carry no zone contract.
  if (messages.some((m) => m && typeof m._tier === "string")) {
    return trimZone3Only(messages, maxChars);
  }

  let totalChars = 0;
  for (const m of messages) {
    totalChars += _weightedChars(m.content || m.text || "") + 40;
  }

  if (totalChars <= maxChars) {
    return { trimmed: messages, removedCount: 0, totalChars };
  }

  let startIdx = 0;
  let currentChars = totalChars;

  while (startIdx < messages.length && currentChars > maxChars) {
    const msg = messages[startIdx];
    currentChars -= _weightedChars(msg.content || msg.text || "") + 40;
    startIdx++;
  }

  const trimmed = messages.slice(startIdx);
  const removedCount = startIdx;

  logger.debug(
    `[ACO] Budget trim: removed ${removedCount} oldest messages, ` +
      `${currentChars.toLocaleString()} chars remaining (budget: ${maxChars.toLocaleString()})`,
  );

  return { trimmed, removedCount, totalChars: currentChars };
}

/**
 * Main ACO decision function — V2.2 Adaptive Budget Governor.
 * Called by agent.js before building context each turn.
 *
 * @param {object} params
 * @param {number} params.contextUtilization — 0–1 from preflight (real token %)
 * @param {string} params.compressionTier    — 'full'|'soft'|'hard'|'core'|'floor' (legacy compat)
 * @param {Array}  params.history            — full conversation history array
 * @param {string} params.newMessage         — incoming user message text
 * @param {Array}  [params.topicCards]       — existing topic cards (in-session state)
 * @param {string} [params.contextProfile]   — 'light' | 'balanced' | 'heavy'
 * @param {number} [params.contextWindow]    — model context window in tokens (from registry)
 *
 * @returns {object} ACO result with budget info, topic cards, and trim recommendation
 */
function acoProcess({
  contextUtilization = 0,
  compressionTier = "full",
  history = [],
  newMessage = "",
  topicCards = [],
  contextProfile = "balanced",
  contextWindow = DEFAULT_CONTEXT_WINDOW,
  topicId = "",
  windowSource = "unknown",
} = {}) {
  const pct = contextUtilization;
  const updatedCards = [...topicCards];
  const profile = resolveProfile(contextProfile);
  const tier = getContextWindowTier(contextWindow);
  // Profile percentage is the user-selected target. The absolute history ceiling
  // is enforced by calculateBudget(); do not silently multiply Heavy 85% by a
  // context-window tier scale, or action timing disagrees with the real budget.
  const effectiveUtil = profile.targetUtilization;

  // ── Layer 3: Topic shift detection ───────────────────────────────────────
  const topicShift = detectTopicShift(newMessage, history);

  if (topicShift.shift && topicShift.type !== "return" && history.length >= 6) {
    // [2026-11-04] 20 → 30: a topic card is the ONLY record of what happened before
    // a shift, so a too-small slice silently drops the decision that caused the shift.
    // 30 messages ≈ 1-2 turns of real work; it is a one-off summary, not a per-turn cost.
    const recentSlice = history.slice(-30);
    const card = buildTopicCard(recentSlice, topicShift.label || "Prior Work");
    if (card) {
      updatedCards.push(card);
      if (updatedCards.length > 5) updatedCards.shift();
      logger.debug(`[ACO] Topic shift (${topicShift.type}) → card: "${topicShift.label}"`);
    }
  }

  // ── Layer 2: Adaptive Budget Governor ────────────────────────────────────
  const budget = calculateBudget(contextWindow, contextProfile);
  // [CTX-V3 W1-3] trigger = (budget + overhead) / window — see calculateCompressionTrigger
  const triggerUtil = calculateCompressionTrigger(contextWindow, contextProfile);
  const budgetChars = estimateChars(budget);
  const maxHistoryChars = budgetChars;

  const pctDisplay = Math.round(pct * 100);
  const budgetDisplay = Math.round(budget / 1000);
  const ctxDisplay = Math.round(contextWindow / 1000);
  logger.debug(
    `[ACO V2.3] Profile: ${profile.label} (${Math.round(effectiveUtil * 100)}% target; absolute ceiling applies) | ` +
      `Window: ${ctxDisplay}K (${tier.label}) | Utilization: ${pctDisplay}% | Budget: ${budgetDisplay}K tokens`,
  );

  // ── Emergency auto-reset at 95% (true crisis only) ──
  const needsReset = pct >= AUTO_RESET_THRESHOLD;

  // [CTX-V3 W3-1] Two-tier safety net — S1 (soft, ≥90%) trims Zone-3 only;
  // S2 (hard, ≥95%) is the existing structured emergency fold (needsReset).
  const safetyNetTier = needsReset ? "s2" : pct >= SAFETY_NET_S1_THRESHOLD ? "s1" : null;
  const needsZone3Trim = safetyNetTier === "s1";
  if (needsReset) {
    logger.warn(`[ACO] ⚠️ EMERGENCY: Context at ${pctDisplay}% — auto-reset triggered`);
  }

  // ── B5: ACO decision observability — one INFO line per tier decision ────────
  // Emitted at INFO (visible WITHOUT YOY_DEBUG) so main.log always records WHY
  // ACO acted and which effective window source it trusted (registry/probe/learned).
  const acoAction = needsReset ? "reset" : pct > triggerUtil ? "compress" : "no-op";
  try {
    logger.info(
      `[ACO] decision topic=${topicId || "?"} util=${pctDisplay}% ` +
        `tier=${tier.label} window=${ctxDisplay}K windowSource=${windowSource} ` +
        `budget=${budgetDisplay}K effUtil=${Math.round(effectiveUtil * 100)}% trigger=${Math.round(triggerUtil * 1000) / 10}% net=${safetyNetTier || "none"} action=${acoAction}`,
    );
  } catch (_) {
    /* logging must never break the turn */
  }

  // promptTier is pinned to "full" BY DESIGN — tiered prompt stripping was
  // tried and caused long-session quality degradation (Brian pattern Apr 27).
  // See agent.js intent-tiering comment + Token Audit V3 (P3 frozen).
  return {
    promptTier: "full",
    fileCaps: null,
    maxHistoryTurns: null,
    maxHistoryChars: maxHistoryChars,
    topicCards: updatedCards,
    topicShift,
    didCompress: pct > triggerUtil,
    compressionSummary: `${pctDisplay}% used, ${budgetDisplay}K token budget (${tier.label} ${ctxDisplay}K window)`,
    profile,
    budget,
    budgetChars,
    contextWindowTier: tier.label, // V2.2: expose tier for logging/UI
    effectiveUtilization: effectiveUtil, // V2.3: profile target; ceiling is token-based
    triggerUtilization: triggerUtil, // CTX-V3 W1-3: (budget + overhead) / window — what didCompress compares against
    needsReset, // NEW: emergency auto-reset signal for agent.js
    safetyNetTier, // CTX-V3 W3-1: "s1" (90% Zone-3-only trim) | "s2" (95% fold) | null
    needsZone3Trim, // CTX-V3 W3-1: S1 — shed Zone-3 messages only, never fold
    action: acoAction, // B5: tier decision (reset/compress/no-op)
    windowSource, // B5: which window source ACO trusted
    resetReason: needsReset ? `Context saturated at ${pctDisplay}%` : null,
  };
}

/**
 * Build a topic cards block for injection into context
 */
function buildTopicCardsBlock(topicCards) {
  if (!topicCards || topicCards.length === 0) return "";
  const lines = ["## Previous Topics (Session Memory)\n"];
  for (const card of topicCards) {
    if (card.label) lines.push(`### ${card.label}`);
    if (card.summary) lines.push(card.summary);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * PRE-FLIGHT OVERSIZE GUARD (2026-09-19)
 * ─────────────────────────────────────
 * ROOT CAUSE FIX for "paste long content → no response" (affected ALL HQ agents).
 *
 * ACO sizes HISTORY against the budget but never sized the INCOMING message.
 * When a user pastes a very large blob (logs, a report, a long email thread),
 * that single message could exceed the model window on its own. The request was
 * still sent → the provider rejected it (context_length_exceeded) → that error
 * is classified NON-retryable (see isRetryableProviderError in agent.js) → the
 * turn died with no usable reply, while the SDK's maxRetries:3 re-sent the
 * identical oversized payload and merely burned wall-clock time.
 *
 * This helper truncates a single oversized message while preserving BOTH ends:
 * the head (what the user is setting up) and the tail (usually where the actual
 * question or the most recent error sits). A visible marker is inserted so both
 * the model and the user know truncation happened — never a silent cut.
 *
 * @param {string} text        - raw incoming message text
 * @param {number} budgetChars - total char budget for the context
 * @returns {{text:string, truncated:boolean, originalChars:number, keptChars:number}}
 */
// [LaneB 2026-11-09 b24] §5 — the zero-loss artifact write failure was a
// silent downgrade to LOSSY truncation (the exact data loss the artifact
// path exists to prevent). Counter + warn-once; fail-open unchanged.
let oversizeArtifactWriteFailures = 0;
let _oversizeArtifactWarned = false;

function __getLaneBOversizeCountersForTest() {
  return { oversizeArtifactWriteFailures };
}

function guardOversizeMessage(text, budgetChars) {
  const str = typeof text === "string" ? text : String(text || "");
  const originalChars = str.length;
  if (!budgetChars || budgetChars <= 0) {
    return { text: str, truncated: false, originalChars, keptChars: originalChars };
  }
  // A single incoming message should never consume more than 45% of the budget —
  // the remainder must stay available for the system prompt, history and reply.
  const maxSingleMsgChars = Math.floor(budgetChars * 0.45);
  if (maxSingleMsgChars <= 0 || originalChars <= maxSingleMsgChars) {
    return { text: str, truncated: false, originalChars, keptChars: originalChars };
  }
  const headChars = Math.floor(maxSingleMsgChars * 0.6);
  const tailChars = Math.floor(maxSingleMsgChars * 0.35);
  const dropped = originalChars - headChars - tailChars;
  const marker =
    `\n\n[... YOY truncated ${dropped.toLocaleString()} characters from the middle of ` +
    `this message so it fits the model's context window (${Math.round(
      budgetChars / 1000,
    )}K char budget). The START and the END are intact. If the removed middle ` +
    `matters, send it in smaller parts ...]\n\n`;
  const truncatedText = str.slice(0, headChars) + marker + str.slice(originalChars - tailChars);
  return { text: truncatedText, truncated: true, originalChars, keptChars: truncatedText.length };
}

/**
 * OVERSIZE MESSAGE OFFLOAD — V3 (Boss redesign 2026-09-19)
 * ────────────────────────────────────────────────────────
 * SUPERSEDES the head/tail middle-cut design (commit a04cf4ab). Boss
 * directive: the user's CURRENT message is the most important content in
 * the turn and must NEVER be cut — not the middle, not anywhere. If a
 * single message is genuinely too large for the wire (would overflow the
 * model window on its own), the FULL text is saved to a workspace artifact
 * and the wire payload becomes a pointer + short preview. The agent then
 * reads the artifact with full fidelity. Zero information loss.
 *
 * @param {string} text        - raw incoming message text
 * @param {number} budgetChars - total char budget for the context
 * @param {string} [artifactDir] - dir for the full-text artifact (instance workspace)
 * @returns {{text:string, truncated:boolean, originalChars:number, keptChars:number,
 *            offloaded:boolean, artifactPath:(string|null)}}
 */
// Lane B silent-catch observability: oversize artifact write failures.
// Zero-loss offload relies on a workspace artifact write; when that fails the
// message degrades to head+tail truncation — that degradation must be visible.
// (Counters are the canonical b24 declarations above — single source of truth.)

function offloadOversizeMessage(text, budgetChars, artifactDir) {
  const str = typeof text === "string" ? text : String(text || "");
  const originalChars = str.length;
  const _ok = () => ({
    text: str,
    truncated: false,
    originalChars,
    keptChars: originalChars,
    offloaded: false,
    artifactPath: null,
  });
  if (!budgetChars || budgetChars <= 0) return _ok();
  // Same wire-carry ceiling as before: one message above this genuinely
  // cannot fit alongside system prompt + history + reply.
  const maxSingleMsgChars = Math.floor(budgetChars * 0.45);
  if (maxSingleMsgChars <= 0 || originalChars <= maxSingleMsgChars) return _ok();

  const PREVIEW_CHARS = Math.min(1500, Math.max(200, Math.floor(maxSingleMsgChars * 0.05)));
  const preview = str.slice(0, PREVIEW_CHARS);

  // Zero-loss path: persist the FULL text untouched.
  let artifactPath = null;
  try {
    const _fs = require("fs");
    const _path = require("path");
    if (artifactDir) {
      _fs.mkdirSync(artifactDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      artifactPath = _path.join(artifactDir, "oversize-" + stamp + ".txt");
      _fs.writeFileSync(artifactPath, str, "utf8");
    }
  } catch (_e) {
    // [LaneB 2026-11-09 b24] §5 — artifact write failed: we are about to
    // downgrade zero-loss offload to a lossy cut. That must be visible.
    oversizeArtifactWriteFailures += 1;
    if (!_oversizeArtifactWarned) {
      _oversizeArtifactWarned = true;
      logger.warn(
        "[ACO] oversize artifact write failed (" +
          ((_e && _e.code) || (_e && _e.message) || "unknown") +
          ") — falling back to lossy truncation (count: " +
          oversizeArtifactWriteFailures +
          ")",
      );
    }
    artifactPath = null; // fall through to last-resort truncation below
  }

  if (artifactPath) {
    const pointer =
      "\u{1F4C2} [YOY OVERSIZE ARTIFACT — never truncated]\n" +
      "Your message is " +
      originalChars.toLocaleString() +
      " characters — larger than what a single message can carry on the wire (~" +
      maxSingleMsgChars.toLocaleString() +
      ").\n" +
      "The FULL text has been saved untouched to:\n" +
      artifactPath +
      "\n" +
      "Read that file (read_file / read_file_chunk) for full fidelity — every character is there.\n\n" +
      "—— First " +
      PREVIEW_CHARS.toLocaleString() +
      " characters for orientation ——\n" +
      preview +
      "\n" +
      "—— End of preview — read the artifact file for the rest ——";
    return { text: pointer, truncated: false, originalChars, keptChars: pointer.length, offloaded: true, artifactPath };
  }

  // LAST RESORT ONLY (artifact write failed): visible head+tail cut — never silent.
  return Object.assign({}, guardOversizeMessage(str, budgetChars), { offloaded: false, artifactPath: null });
}

module.exports = {
  // Lane B silent-catch test seams (additive, zero logic impact)
  __laneBOversizeCounters: () => ({ writeFailures: oversizeArtifactWriteFailures, warned: _oversizeArtifactWarned }),
  __laneBResetOversizeCounters: () => {
    oversizeArtifactWriteFailures = 0;
    _oversizeArtifactWarned = false;
  },

  acoProcess,

  offloadOversizeMessage,

  // V2.2
  calculateBudget,
  calculateCompressionTrigger,
  // [CTX-CAP v2.4] exported so graduated-summarizer can ask instead of copying
  resolveProfile,

  // V2.2
  estimateTokens,
  trimToFitBudget,
  // [CTX-V3 W2-2] zone-aware trim + floor
  trimZone3Only,
  ZONE1_FLOOR,
  SAFETY_NET_S1_THRESHOLD,
  _weightedChars,
  buildTopicCardsBlock,
  // V2.2
  __getLaneBOversizeCountersForTest,
};
