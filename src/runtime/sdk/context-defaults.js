"use strict";

/**
 * CONTEXT-WINDOW FALLBACK — the single source of truth.
 *
 * WHY THIS EXISTS
 * ───────────────
 * The old fallback was 200_000 because 200K was the 2024/25 mainstream window.
 * As of 2026 the mainstream window is ~1M (Gemini 1–2M, GPT-6 400K, DeepSeek
 * V4.1 1M, Claude 200K, GLM 200K). A 200K fallback made every session on an
 * unknown model compress ~5x earlier than necessary — the "memory feels weak"
 * symptom Boss reported on 2026-11-09.
 *
 * Boss directive (2026-11-09): an unknown model should be assumed to have a
 * 1M window, not 200K. Fewer premature compressions, fewer lost turns.
 *
 * WHY THIS IS NOT RECKLESS — the safety net
 * ─────────────────────────────────────────
 *   1. KNOWN WINDOWS ALWAYS WIN. Resolution order is:
 *        live observation → external registry → exact table → family prefix
 *        → THIS fallback.
 *      The fallback only ever applies to a genuinely unknown model id.
 *   2. If a request really does overflow, the failure is not silent and not
 *      repeated:
 *        • `src/ai/failover.js` (CONTEXT_LIMIT_PATTERNS) classifies
 *          `context_length_exceeded` / "maximum context length is N tokens".
 *        • `src/runtime/sdk/context-cap-registry.js` + relay
 *          `_learnEffectiveContextCap()` record the TRUE ceiling from the
 *          rejection and ACO trims aggressively from the very next turn.
 *        • `ContextWindowRegistry.updateObservedContext()` lets a real API
 *          report override the table permanently for that model.
 *      So the worst case is one over-eager turn that self-heals, versus the
 *      old behaviour of permanently under-filling every unknown model.
 *
 * DO NOT inline 200000 again. Import this constant.
 */

const DEFAULT_CONTEXT_WINDOW = 1_000_000;

module.exports = { DEFAULT_CONTEXT_WINDOW };
