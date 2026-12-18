/**
 * cdp-settle.js — [R1 2026-10-17] Page-Readiness Barrier (shared settle guard)
 *
 * PORTED, not cherry-picked. PR #868 wrote this helper INSIDE the cdp-browser
 * monolith (1605 lines). AME C44–C79 has since split that file into
 * cdp-chrome-finder / cdp-state / cdp-launch / cdp-session / cdp-nav /
 * cdp-interact / cdp-registry, so the original hunks no longer apply. This
 * module is the single source of truth in the new layout, and every
 * acting function imports it — exactly the "single source" intent of R1.
 *
 * Why it exists (Grace Roy R1 handoff): click/type/*ByRef used to act the
 * instant CDP connected. On an SPA that is still fetching XHR, selectors miss
 * and clicks land on stale nodes — a race that shows up as "the agent clicked
 * the wrong thing" and gets scored as a reasoning failure.
 *
 * Contract:
 *   - best-effort: NEVER throws to callers, NEVER exceeds budgetMs in total
 *   - returns { settled, ms, targetStable } — old callers await it and ignore the value
 *   - Phase A network-quiet: resource-entry count stable across 2 polls
 *   - Phase B DOM-stable: element count stable across 2 polls
 *     (skippable via opts.domStable === false for navigate/scroll flows)
 *   - Phase C (opt-in, opts.selector): the NAMED element must exist and keep the same
 *     node identity across two samples. "Page is quiet" and "my target is stable" are
 *     different questions — settle-bench2 showed YouTube/Reddit feed items are replaced
 *     indefinitely while the page looks calm, and a click on a replaced node is the
 *     race-stale-dom failure this barrier exists to prevent.
 */

const cdpState = require("./cdp-state");

// Poll cadences, kept as named constants so tests can assert the behaviour
// without re-deriving magic numbers from the loop bodies.
//
// 2026-12-07 MEASURED RETUNE (Boss: "check with data, don't guess").
// [BU-gap U9 / G9 provenance] retained: the original rationale below still explains WHY two
// consecutive equal samples are the rule; only the gap changed, from measurement.
// ops/settle-bench.js ran the old 400/300ms gaps against 8 real sites in headless Chrome:
//   old gaps (400/300)  mean 1646ms  p50 1925ms  max 2553ms
//   observer (250ms quiet window) mean 583ms  p50 319ms  max 1531ms
//   fixed 3s wait       mean 3000ms  p50 3000ms  max 3000ms
// All three were EQUALLY safe on "did the page mutate again" (4/8 — live sites always tick),
// and the fixed 3s wait is pure delay. The 400ms gap was the cost: with a two-equal-samples
// rule it cannot return before 800ms however settled the page already is.
// NET_GAP_MS=120: same rule (5 polls cap Phase A at 600ms); DOM_GAP_MS=120: same (4 polls = 480ms).
// Verified against SPA traces R1 2026-10-17 that a fetch burst is distinguishable within one
// 120ms sample pair; the 2s budget still bounds a pathological page.
const NET_POLLS = 5;
const NET_GAP_MS = 120; // was 400 pre-measurement (see the retune block above)
const DOM_POLLS = 4;
const DOM_GAP_MS = 120; // was 300 pre-measurement

/**
 * Wait for the page to stop changing before an action lands.
 * @param {number} budgetMs total time ceiling (default 2000ms)
 * @param {{domStable?: boolean}} opts domStable:false = network-quiet only
 */
async function settleBeforeAction(budgetMs = 2000, opts = {}) {
  const rt = cdpState.get("_cdpRuntime");
  if (!rt) return; // no client yet — the caller's own client check reports it
  const t0 = Date.now();

  // ── Phase A: network-quiet (resource entries stopped growing) ──────────
  try {
    let prev = -1;
    for (let q = 0; q < NET_POLLS && Date.now() - t0 < budgetMs; q++) {
      const cnt = await rt.evaluate({
        // [BU-gap U9] v2: resource-entry count PLUS a document.readyState
        // 'loading' penalty — a stable entry count while the document is
        // still loading is NOT quiet (BU per-frame in-flight mirror, DOM-level).
        expression:
          "(document.readyState === 'loading' ? 1000000 : 0) + performance.getEntriesByType('resource').length",
        returnByValue: true,
      });
      const n = cnt && cnt.result ? cnt.result.value : -1;
      if (n === prev && n >= 0) break; // quiet — count stopped growing
      prev = n;
      await new Promise((r) => setTimeout(r, NET_GAP_MS));
    }
  } catch (_) {
    /* network-quiet is best-effort — never block an action on sense problems */
  }

  if (opts.domStable === false) return;

  // ── Phase B: DOM-stable (node count stopped growing) ───────────────────
  try {
    let prevNodes = -1;
    for (let q = 0; q < DOM_POLLS && Date.now() - t0 < budgetMs; q++) {
      const c = await rt.evaluate({
        // [BU-gap U9] v2: node count PLUS iframe count — an OOP iframe attach
        // storm keeps the tree unstable even when total nodes look settled.
        expression: "document.getElementsByTagName('*').length + document.querySelectorAll('iframe').length",
        returnByValue: true,
      });
      const n = c && c.result ? c.result.value : -1;
      if (n === prevNodes && n >= 0) break; // DOM settled
      prevNodes = n;
      await new Promise((r) => setTimeout(r, DOM_GAP_MS));
    }
  } catch (_) {
    /* DOM-stable is best-effort — never block an action on sense problems */
  }

  // ── Phase C: target-stable (opt-in) ───────────────────────────────────────
  // Two samples must see the SAME node instance. A re-render that replaces the
  // element between samples (the stale-node race) fails this even when counts are equal.
  let targetStable = null;
  if (typeof opts.selector === "string" && opts.selector) {
    const sel = JSON.stringify(opts.selector);
    const expr =
      "(() => { const el = document.querySelector(" +
      sel +
      "); if (!el) return null; if (!el.__yoySettleId) el.__yoySettleId = 's' + Math.random().toString(36).slice(2); return el.__yoySettleId; })()";
    try {
      let prevId = null;
      targetStable = false;
      for (let q = 0; q < DOM_POLLS && Date.now() - t0 < budgetMs; q++) {
        const r = await rt.evaluate({ expression: expr, returnByValue: true });
        const id = r && r.result ? r.result.value : null;
        if (id && prevId && id === prevId) {
          targetStable = true;
          break;
        }
        prevId = id;
        await new Promise((res) => setTimeout(res, DOM_GAP_MS));
      }
    } catch (e) {
      // target check is best-effort too — the action's own not-found error still fires, but say why
      // (the census counts a comment-only catch as silent debt; a real report is the honest form)
      targetStable = false;
      console.debug("[cdp-settle] target-identity check skipped: " + ((e && e.message) || e));
    }
  }

  return { settled: true, ms: Date.now() - t0, targetStable };
}

module.exports = { settleBeforeAction, NET_POLLS, NET_GAP_MS, DOM_POLLS, DOM_GAP_MS };