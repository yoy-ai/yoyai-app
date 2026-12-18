"use strict";
/**
 * Recall budget — extracted so the turn's memory-recall window is testable (P3-52).
 *
 * WHY (Boss 2026-10-28): "Brian 同 David 成日都冇反應". The recall window
 * (`runGsCompression` + `runMemoryRecall` + `runLessonSearch`) was an UNBOUNDED
 * `await Promise.all([...])` executed BEFORE the progress watchdog existed, so a
 * stall inside recall was invisible to every guard:
 *
 *   Brian 12:15:39 last log line (memory_search) → 12:19:30 next log line
 *   = 231 s of absolute silence. No timeout, no cascade, no warning. The client
 *   disconnected first, which is exactly what Boss saw as "no response".
 *
 * Recall is an optimisation, not a correctness requirement. If it cannot finish
 * inside the budget, the turn continues with whatever context is ready and says
 * so out loud. The in-flight work is left running: its results still land in
 * their closure variables (they are read on the NEXT turn, never this one).
 */

/**
 * @param {Promise<any>} promise work to bound (never rejected to the caller)
 * @param {number} ms budget in milliseconds
 * @param {(elapsedMs:number)=>void} [onTimeout] called once when the budget expires
 * @returns {Promise<{timedOut:boolean, elapsedMs:number, value?:any, error?:Error}>}
 */
function withBudget(promise, ms, onTimeout) {
  const startedAt = Date.now();
  const budget = Number(ms) > 0 ? Number(ms) : 0;
  if (budget === 0) {
    // Explicit opt-out: no timer, but still report the outcome (never throw).
    return Promise.resolve(promise).then(
      (value) => ({ timedOut: false, elapsedMs: Date.now() - startedAt, value }),
      (error) => ({ timedOut: false, elapsedMs: Date.now() - startedAt, error }),
    );
  }
  let timer = null;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timedOut: true }), budget);
  });
  const settled = Promise.resolve(promise).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  return Promise.race([settled, guard]).then((outcome) => {
    if (timer) clearTimeout(timer);
    const elapsedMs = Date.now() - startedAt;
    if (outcome && outcome.__timedOut) {
      // Detach the still-running work: its rejection must not become an
      // unhandledRejection that crashes the main process minutes later.
      settled.then((late) => {
        if (late && late.error && typeof onTimeout === "function") {
          onTimeout(elapsedMs, late.error);
        }
      });
      return { timedOut: true, elapsedMs };
    }
    if (outcome && outcome.error) {
      // A recall failure is non-fatal by contract — surface it, do not throw.
      return { timedOut: false, elapsedMs, error: outcome.error };
    }
    return { timedOut: false, elapsedMs, value: outcome ? outcome.value : undefined };
  });
}

module.exports = { withBudget };
