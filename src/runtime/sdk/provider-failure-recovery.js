const moduleLogger = require("../logger"); // [silent-catch sweep 2026-11-09] infra-only.
// Named moduleLogger (not logger): learnContextCap destructures a `logger`
// param that SHADOWS any module-level `logger` — a fallback written as
// `logger?.debug` would silently no-op whenever the caller omits the param.

/**
 * Provider failure recovery — [AME C349] extracted from agent.js.
 *
 * Two decisions taken inside the catch handler when a provider call fails.
 * Both bodies moved VERBATIM (mechanical dedent only); identifiers unchanged
 * except the injected dependency names.
 *
 *   learnContextCap  <- agent.js L2160-2176 (17L / 920B)
 *   resolveNextLabel <- agent.js L2201-2227 (27L / 1368B)
 *
 * Dependencies are INJECTED (registry / logger / selectModel /
 * applyCircuitBreaker), so each keeps its existing single owner and agent.js
 * keeps its imports live.
 */

/**
 * B2: learn the REAL context ceiling on overflow.
 * Returns true when a cap was learned, false otherwise.
 */
function learnContextCap({ error, provider, modelName, estimatedTokens, registry, logger }) {
  // ── B2 fix (2026-09-25): learn the REAL context ceiling on overflow ────
  // Registry over-reported the window (e.g. glm-5.3 = 1,000,000), so ACO
  // never trimmed and the provider hard-rejected with no recovery. Record a
  // cap just below what we just sent; min(registry, probe, learned) then
  // forces ACO to trim from the next turn onward.
  if (
    /context.length.exceeded|context_length_exceeded|max.*token.*exceed|too.long|token.limit|reduce the length|maximum context|prompt is too long/i.test(
      error.message || String(error),
    )
  ) {
    try {
      registry.learnCap(provider, modelName, estimatedTokens || 0);
      logger.warn(
        `[SDK:Agent] B2: learned effective context cap for ${provider}/${modelName} (sent ~${estimatedTokens || 0} tokens)`,
      );
    } catch (_) {
      // [silent-catch sweep 2026-11-09] learnCap throwing must not break the
      // overflow recovery path — trail only (injected logger, module fallback).
      (logger || moduleLogger).debug(
        `[SDK:Agent] B2: learnCap threw (cap NOT learned) for ${provider}/${modelName}: ${(_.message || String(_)).slice(0, 120)}`,
      );
    }
  }
  return false;
}

/**
 * What the next provider will be, for the failover notification.
 * Returns the label to show the user ("next AI" when nothing resolves).
 */
function resolveNextLabel({
  config,
  text,
  skipEntries: nextSkip,
  sticky: _sticky,
  failedLabel,
  selectModel,
  applyCircuitBreaker,
}) {
  // Peek at what the next provider will be (for the notification message)
  // [FIX 2026-09-13] The 2026-09-11 same-label skip loop added same-MODEL
  // keys to `nextSkip`, and that polluted set was passed to the retry below —
  // the user's 2nd same-model key (often a DIFFERENT account with its own
  // quota pool) was silently NEVER tried. Same model != same quota pool.
  // The retry now skips ONLY the genuinely-failed entry; same-label keys
  // get their chance, and the hint disambiguates them with the key number.
  let nextLabel = "next AI";
  try {
    const nextSel = selectModel(config, text, {
      skipEntries: applyCircuitBreaker(config?.apiKeys || [], nextSkip),
      sticky: _sticky || undefined,
    });
    if (nextSel) {
      const nl = nextSel.label || `${nextSel.provider}/${nextSel.modelName}`;
      if (nl === failedLabel) {
        const _idx = Array.isArray(config?.apiKeys) ? config.apiKeys.indexOf(nextSel.selectedEntry) : -1;
        nextLabel = `${nl} (key #${_idx >= 0 ? _idx + 1 : "?"})`;
      } else {
        nextLabel = nl;
      }
    }
  } catch (_) {
    /* no more keys — will be caught on the retry call */
    // [silent-catch sweep 2026-11-09] selectModel throwing here means "no
    // next provider resolves" — expected terminal state. Trail only.
    moduleLogger.debug(
      `[SDK:Agent] resolveNextLabel: selectModel threw (label stays "${nextLabel}"): ${(_.message || String(_)).slice(0, 120)}`,
    );
  }
  // [row 258 A6/FAILOVER-TOAST-LEAKS-INTERNAL-SENTINEL] A resolved label that is
  // really an internal sentinel ("error"/"none"/...) is NOT a destination: the
  // cascade has nowhere left to go. Returning it made the desktop toast say
  // "switching to error". Report "no destination" instead so the caller renders
  // the honest terminal message.
  if (_isSentinelLabel(nextLabel)) return null;
  return nextLabel;
}

/** Internal placeholder labels that must never be shown to a user as a provider. */
function _isSentinelLabel(v) {
  if (v === null || v === undefined) return true;
  if (typeof v !== "string") return true;
  const t = v.trim().toLowerCase();
  if (!t) return true;
  return ["error", "none", "null", "undefined", "unknown", "all-failed", "false", "0"].indexOf(t) !== -1;
}

module.exports = { learnContextCap, resolveNextLabel, _isSentinelLabel };
