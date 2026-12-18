"use strict";
/**
 * Truncation hint builder — [AME C345] extracted verbatim from agent.js
 * (source zone was 6 lines / 445 bytes at agent.js L1791-1796).
 *
 * PURE by construction: no logger, no mutation, no I/O, no require.
 * The caller keeps the `fullText` assignment AND the single logger.debug line,
 * so the observable log sequence is byte-identical to the pre-cut code.
 *
 * Original inline semantics: `fullText += SUFFIX` guarded by the predicate.
 * Here we RETURN the hinted text (or null) so the caller can decide.
 *
 * Identifiers are unchanged from the source zone (verbatim move):
 *   _finalTruncated, fullText, _wasTruncated, _lastFinishReason, _fullTextIsError
 *
 * @param {{ fullText: string, _wasTruncated: boolean, _lastFinishReason: string, _fullTextIsError: boolean }} p
 * @returns {string|null} hinted text, or null when no hint applies
 */
const TRUNCATION_HINT_SUFFIX =
  '\n\n⚠️ *(Response reached its length limit and was cut off — say "continue" and I\'ll finish the rest.)*';

function buildTruncationHint({ fullText, _wasTruncated, _lastFinishReason, _fullTextIsError }) {
  const _finalTruncated = _wasTruncated && (_lastFinishReason === "length" || _lastFinishReason === "max_tokens");
  if (_finalTruncated && fullText && !_fullTextIsError && !/Response cut off/.test(fullText)) {
    return fullText + TRUNCATION_HINT_SUFFIX;
  }
  return null;
}

module.exports = { buildTruncationHint };
