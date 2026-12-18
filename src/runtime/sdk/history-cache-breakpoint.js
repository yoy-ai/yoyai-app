// history-cache-breakpoint.js — extracted from agent.js static _applyHistoryCacheBreakpoint (AME C255 knife-Y).
// Adds the SECOND Anthropic cache breakpoint on the last STABLE history message:
// [system | breakpoint 1] + [history | breakpoint 2], so each turn only the NEW tail is pre-filled.
// SAFETY GATE: skips when historyStable=false (GraduatedSummarizer/ACO compression shifts position zones —
// a cache WRITE would cost 1.25x). Anthropic-only; skips histories below the model's minimum cacheable
// length; existing message providerOptions preserved (never clobbered). Single dep: ./anthropic-min-cache-tokens.
const { anthropicMinCacheTokens } = require("./anthropic-min-cache-tokens");

function applyHistoryCacheBreakpoint(messages, provider, modelName, historyStable = true) {
    // SAFETY GATE: only cache when the history is byte-stable across turns.
    // Once GraduatedSummarizer/ACO compression runs (history > 30 messages), the
    // position-based zones shift as the conversation grows, so the "same" prefix
    // re-writes with different text. Marking it then would turn a cache READ into
    // a cache WRITE (1.25x) — a cost REGRESSION. Skip in that case.
    if (!historyStable) return messages;
    if (provider !== "anthropic" || !Array.isArray(messages) || messages.length === 0) {
      return messages;
    }
    try {
      const minTokens = anthropicMinCacheTokens(modelName);
      const estChars = messages.reduce((n, m) => {
        const c = m && m.content;
        return n + (typeof c === "string" ? c.length : Array.isArray(c) ? 2000 : 0);
      }, 0);
      if (estChars < minTokens * 4) return messages; // below minimum → nothing would cache
      const out = messages.slice();
      const last = out[out.length - 1];
      if (!last || typeof last !== "object") return messages;
      const prev = last.providerOptions && typeof last.providerOptions === "object" ? last.providerOptions : {};
      out[out.length - 1] = {
        ...last,
        providerOptions: {
          ...prev,
          anthropic: {
            ...(prev.anthropic && typeof prev.anthropic === "object" ? prev.anthropic : {}),
            cacheControl: { type: "ephemeral" },
          },
        },
      };
      return out;
    } catch {
      return messages;
    }
}

module.exports = { applyHistoryCacheBreakpoint };
