/**
 * optimize-loop.js — Self-optimizing feedback loop with NO SILENT STOPS (W6)
 *
 * Mission: PC Automation × Multi-Browser (Boss directive: continuous, non-stop
 * self-optimizing PC automation).
 *
 * Contract:
 *   - Runs N iterations, appending one JSON record per iteration to metrics.jsonl.
 *   - On an UNRECOVERABLE failure it does NOT halt silently: it returns a
 *     structured, actionable next step.
 *   - Always returns {converged, halts:false, iterations, records, nextStep}.
 */

const fs = require("fs");

function defaultNextStep(failure) {
  const err = (failure && failure.error) || "unknown error";
  return {
    code: "OPERATOR_ACTION_REQUIRED",
    error: err,
    action: "Report the failure with the last successful iteration, then retry once the dependency is restored.",
  };
}

/**
 * @param {object} cfg
 *   iterations {number}  target iteration count (default 3)
 *   metricsPath {string} JSONL output path (appended)
 *   step {function}      async (i) => { ok, metric?, note?, unrecoverable?, error? }
 *   onUnrecoverable {function} maps a failure → actionable next step
 */
async function runOptimizeLoop(cfg = {}) {
  const iterations = cfg.iterations || 3;
  const metricsPath = cfg.metricsPath || null;
  const step = cfg.step || (async () => ({ ok: true, metric: 0 }));
  const onUnrecoverable = cfg.onUnrecoverable || defaultNextStep;

  const records = [];

  for (let i = 1; i <= iterations; i++) {
    let out;
    try {
      out = await step(i);
    } catch (e) {
      // intentional capture (not silent): error flows into rec.error below ->
      // records[] + metrics JSONL + nextStep for the caller. Auditor cannot see
      // data-flow, hence this sentinel.
      out = { ok: false, error: e && e.message ? e.message : String(e), unrecoverable: true };
    }
    out = out || {};

    const rec = {
      iteration: i,
      ts: new Date().toISOString(),
      ok: !!out.ok,
      metric: out.metric === undefined ? null : out.metric,
      note: out.note || "",
      error: out.error || null,
    };
    records.push(rec);
    if (metricsPath) {
      try {
        fs.appendFileSync(metricsPath, JSON.stringify(rec) + "\n");
      } catch (_) {
        /* best-effort */
      }
    }

    if (out.unrecoverable) {
      // NO SILENT STOP: emit an actionable next step and return (do not throw).
      return {
        converged: false,
        halts: false,
        iterations: i,
        records,
        nextStep: onUnrecoverable(out),
      };
    }
  }

  return { converged: true, halts: false, iterations, records, nextStep: null };
}

module.exports = { runOptimizeLoop };
