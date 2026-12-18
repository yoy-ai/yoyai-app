/**
 * Quality Gate verification — "smart acceptance" decision.
 *
 * [AME C343] Extracted VERBATIM from src/runtime/sdk/agent.js L2074-2109
 * (36 lines / 1,777B). Identifiers untouched; zero behaviour change.
 *
 * Rule: accept the verification pass's text only when it genuinely improved
 * the response — never swap a 2,000-char analysis for "Looks good!".
 * Short "confirmed / no changes" replies are recognised and ignored.
 *
 * @param {object}  o
 * @param {string}  o._verifyText text produced by the verification pass
 * @param {string}  o.fullText    current response text
 * @param {number}  o._pass       pass number (used only in log labels)
 * @param {object}  o.logger      logger exposing .debug
 * @returns {string} text to keep — the original, or the accepted replacement
 */
function decideVerifyAcceptance({ _verifyText, fullText, _pass, logger }) {
  // Smart acceptance: only replace if verification actually improved the response
  // Avoid replacing a 2000-char analysis with "Looks good!" (70 chars)
  if (_verifyText && _verifyText.trim().length > 50) {
    const _origLen = fullText.length;
    const _verifyLen = _verifyText.length;
    // Detect "confirmed, no changes" responses (which are short confirmations)
    const _isConfirmation =
      /^(confirmed|i.?ve reviewed|i reviewed|looks good|no changes|correct|verified|the response is (correct|accurate))/i.test(
        _verifyText.trim(),
      );
    if (_isConfirmation) {
      logger.debug("[SDK:Agent] ✅ Quality Gate pass " + _pass + " CONFIRMED response — no changes needed");
    } else if (_verifyLen > _origLen * 0.3) {
      // Replacement is substantial (at least 30% of original) — accept as improved version
      logger.debug(
        "[SDK:Agent] ✅ Quality Gate pass " + _pass + " produced " + _verifyLen + " chars (was " + _origLen + ")",
      );
      fullText = _verifyText;
    } else {
      logger.debug(
        "[SDK:Agent] ✅ Quality Gate pass " +
          _pass +
          " produced thin output (" +
          _verifyLen +
          " chars) — keeping original",
      );
    }
  } else {
    logger.debug("[SDK:Agent] ✅ Quality Gate pass " + _pass + " produced no output — keeping original");
  }
  return fullText;
}

module.exports = { decideVerifyAcceptance };
