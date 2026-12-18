"use strict";

// [AME C339] AUTO-CONTINUE #2 -- dangling lead-in detection.
// Extracted verbatim from agent.js (zero behaviour change).
// The caller still owns the continuation budget, the increment and
// the console.warn / return false sequence -- this module is a pure
// predicate over the last assistant text.
//
// Returns true when the last written line is *only* a lead-in phrase with
// no delivered content (e.g. "...the following:", "Now let me check"),
// so the turn should be continued instead of dying.
function detectDanglingLeadIn(lastText) {
  const _tail = (lastText || "").trimEnd();
  // Expanded (2026-09-14): the original check only caught a trailing
  // colon or bare bullet. Real-world dangling lead-ins are broader —
  // e.g. "Let me gather this." / "Now let me check..." / "Here's what
  // I found:" — all ended a turn mid-task. Detect the last written line
  // when it is *only* a lead-in phrase with no delivered content.
  const _tailLastLine =
    _tail
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() || "";
  const _endsOpen =
    /[:：]\s*$/.test(_tail) || /(?:\.\.\.|…)\s*$/.test(_tail) || /(?:^|\n)\s*[-*\u2022]\s*$/.test(_tail);
  // Optional leading adverb ("Now let me…", "Next, let me…",
  // "Then I'll…", "OK let me…") followed by a lead-in verb. The old
  // pattern hard-coded only "now I'll" / "next I" and therefore
  // MISSED the very common "Now let me check…" form (found by the
  // P1 unit test, 2026-09-15).
  // [T2-BC w46 2026-11-16] MEASURED LINEAR, lint false positive (aa48f7ab6 +
  // followup-engine L276 precedent). The optional prefix group is '?' (single
  // occurrence, not '*'), so there is no cross-iteration repartition: every edge
  // consumes a fixed literal word + [,:\s]+, alternatives diverge on the first
  // char. Probe (adversarial adverb-sea / space-run, doubling 4k->256k): all
  // <=0.25ms and FLAT (256k=0.036ms). Input = assistant tail last line (<100 chars
  // guard upstream). Measured in wt-grace-debt @ f1ec4c0f8.
  const _enLeadIn =
    // eslint-disable-next-line security/detect-unsafe-regex
    /^(?:[-*\u2022]\s*)?(?:(?:now|next|then|first|ok|okay|alright|all right|so|good|great|right|cool|sure)[,:\s]+)?(?:let me|let'?s|i'?ll|i will|i'?m going to|i am going to|i'?m gonna|here'?s|going to)\b/i.test(
      _tailLastLine,
    );
  // Chinese / Cantonese lead-ins (YOY is multilingual) — marker may sit
  // mid-line, e.g. "最後一步，等我睇睇". A short line ending on a lead-in
  // verb with nothing delivered means the turn is unfinished.
  const _zhLeadIn = /(?:等我|我而家|我依家|我現在|跟住我|接著我|下一?步我|首先我|讓我)/.test(_tailLastLine);
  const _leadInOnly = (_enLeadIn || _zhLeadIn) && _tailLastLine.length < 100;
  return _endsOpen || _leadInOnly;
}

module.exports = { detectDanglingLeadIn };
