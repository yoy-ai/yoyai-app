// [AME C302 2026-10-25] Extracted VERBATIM from agent.js §1 Select model.
// Sticky provider affinity (P2-11) + terminal-quota circuit-breaker skip
// (P2-13) + first model selection with early-error return.
// Zero this-deps: config/text/threadId/source/skipEntries passed in; returns
// { selected, sticky, errorResult } (factory-return-handle) so the agent seam
// can re-bind sticky for its cascade re-selection site.
"use strict";

const { selectModel } = require("./providers");
const { getProviderAffinity, applyCircuitBreaker, maybeResetProviderAffinity } = require("./agent-helpers");
const { maskSecrets } = require("./secret-masking");

function selectModelEntry({ config, text, threadId, source, skipEntries }) {
  // [2026-11-04] User reordered/edited apiKeys → drop all sticky pins FIRST so
  // the new first preference wins on the very next turn (see provider-state).
  maybeResetProviderAffinity(config?.apiKeys || []);
  // [P2-11 2026-10-24] Sticky provider: a conversation with >50K cumulative
  // input tokens on one entry keeps that entry (warm prefix cache) unless
  // cascade/skipEntries overrides. Prevents glm↔deepseek ping-pong where every
  // switch is a ~300K-token full cache miss on David-scale sessions.
  const _sticky = getProviderAffinity(threadId, source);
  // [P2-13] Terminal-dead providers (TTL window) are skipped up front so we
  // don't burn maxRetries on a plan that cannot revive itself this turn.
  // Merged into skipEntries (fail-open lives in applyCircuitBreaker).
  const _skipForSelect = applyCircuitBreaker(config?.apiKeys || [], skipEntries);
  let selected;
  try {
    selected = selectModel(config, text, {
      skipEntries: _skipForSelect.size ? _skipForSelect : undefined,
      sticky: _sticky || undefined,
    });
  } catch (e) {
    console.error("[SDK:Agent] No provider available:", maskSecrets(e.message));
    return {
      selected: null,
      sticky: _sticky,
      errorResult: {
        content: `Error: ⚠️ No AI provider available: ${maskSecrets(e.message)}`,
        provider: "error",
        model: "none",
        toolsUsed: [],
      },
    };
  }
  return { selected, sticky: _sticky, errorResult: null };
}

module.exports = { selectModelEntry };
