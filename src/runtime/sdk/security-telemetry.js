/**
 * security-telemetry.js — [AME C273] extracted verbatim from agent.js L803-L833.
 * Two scan-only telemetry probes: [Tier1-C] local PII + [Tier2-3] prompt-injection.
 * Both NEVER rewrite, NEVER block, NEVER break a turn.
 */

// ── [Tier1-C] Local PII telemetry (scan-only: never rewrites, never blocks) ──
// ── [Tier2-3] Prompt-injection telemetry (detection-only: never blocks) ──
function runSecurityTelemetry(text) {
  try {
    const { scan: piiScan } = require("../../security/pii-detector");
    const _pii = piiScan(text);
    if (_pii.level !== "none") {
      console.log(
        `[PII] telemetry: level=${_pii.level} score=${_pii.score} cats=${_pii.categories.map((c) => c.category + "x" + c.count).join(",")}`,
      );
    }
  } catch (e) {
    console.debug("[sec-tel] swallowed:", e && e.message);
    /* PII telemetry must never break a turn */
  }

  try {
    const { scan: _injScan, telemetryLine: _injLine } = require("../../security/injection-guard");
    const _inj = _injScan(text);
    if (_inj.hit) {
      console.log(_injLine(_inj, "user-message"));
      // Real nerve-bus channel. The previous `this._nerve?.warn?.()` was a
      // phantom: no such property exists anywhere, so it silently no-opped.
      try {
        const { nerveBus } = require("../../chatroom/nerve-bus");
        nerveBus.warn("security-scan", "suspect-directive-text-detected");
      } catch (e) {
        console.debug("[sec-tel] swallowed:", e && e.message);
        /* telemetry only — never fatal */
      }
    }
  } catch (e) {
    console.debug("[sec-tel] swallowed:", e && e.message);
    /* guard must never break a turn */
  }
}

module.exports = { runSecurityTelemetry };
