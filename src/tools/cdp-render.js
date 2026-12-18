"use strict";
/**
 * cdp-render.js — RENDER DISCIPLINE verbs (WEAPONS-ARSENAL-v2 P1-W4, 2026-10-24)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (see DNA lesson 2026-10-23-prod-spa-settle-remount-chain.md):
 *   • Heavy React/SPA consoles render "zombie" states: a control never appears
 *     because the client-side router is stuck. Polling a zombie never works;
 *     a FRESH navigation re-mounts the app and the control shows up.
 *   • Acting on a page that is still fetching XHR lands clicks on stale nodes.
 *   • Dialogs/popovers live <10s: open→act→confirm must run as ONE chain with
 *     coordinates re-resolved right before each press.
 *
 * EXPORTS (all best-effort, NEVER throw):
 *   waitSettled(opts)      — network-quiet + DOM-stable barrier (cdp-settle)
 *   freshNav(url, opts)    — about:blank → url → settle; passes:1-2
 *   chain(steps, opts)     — atomic action sequence (click/click_coords/type/
 *                            key_seq/wait), re-resolving at each step
 */
const cdpState = require("./cdp-state");
const settle = require("./cdp-settle");
const cdpInput = require("./cdp-input");

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function _clamp(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(n, lo), hi);
}

async function _currentUrl() {
  try {
    const rt = cdpState.get("_cdpRuntime");
    if (!rt) return null;
    const r = await rt.evaluate({ expression: "location.href", returnByValue: true });
    return (r && r.result && r.result.value) || null;
  } catch (_) {
    return null;
  }
}

/** Wait for the page to be ready for actions (network quiet + DOM stable). */
async function waitSettled(opts = {}) {
  const budgetMs = _clamp(opts.budgetMs, 500, 15000, 4000);
  try {
    await settle.settleBeforeAction(budgetMs);
    return { ok: true, settled: true, budgetMs, url: await _currentUrl() };
  } catch (e) {
    return { ok: true, settled: false, budgetMs, reason: String(e.message || e).slice(0, 120) };
  }
}

/**
 * Fresh navigation: leave the page, come back, then settle. Re-mounts the SPA.
 * passes:1 (default). Use passes:2 when a control is still missing — two fresh
 * loads statistically beat any amount of waiting on a zombie render.
 */
async function freshNav(url, opts = {}) {
  if (typeof url !== "string" || !/^https?:|^about:|^file:/.test(url)) {
    return { ok: false, reason: "url-required" };
  }
  const passes = _clamp(opts.passes, 1, 3, 1);
  const budgetMs = _clamp(opts.budgetMs, 1000, 15000, 5000);
  // Lazy require — avoids a circular dependency (cdp-nav → cdp-interact → …)
  const nav = require("./cdp-nav");
  const out = [];
  for (let p = 0; p < passes; p++) {
    try {
      // Last pass: skip the blank hop (a plain reload is enough)
      if (p < passes - 1 || passes === 1) {
        if (p > 0) {
          await nav.navigate("about:blank");
          await _sleep(120);
        }
      }
      const r = await nav.navigate(url);
      await settle.settleBeforeAction(budgetMs);
      out.push({ pass: p + 1, ok: !!(r && r.ok !== false), url: (r && r.url) || url, loginWall: !!(r && r.loginWall) });
      if (r && r.loginWall)
        return { ok: true, freshNav: true, passes: p + 1, loginWall: true, hint: r.hint, results: out };
      if (r && r.ok === false)
        return { ok: false, freshNav: true, passes: p + 1, error: r.error || "navigate failed", results: out };
    } catch (e) {
      return { ok: false, freshNav: true, passes: p + 1, error: String(e.message || e).slice(0, 160), results: out };
    }
  }
  return { ok: true, freshNav: true, passes, url: await _currentUrl(), results: out };
}

/**
 * Atomic chain: run steps in ONE uninterrupted pass (dialog lifecycle safety).
 * Each click re-resolves its target immediately before pressing.
 * Steps: {action:"click",selector} | {action:"click_coords",x,y} |
 *        {action:"type",selector,text} | {action:"key_seq",keys} |
 *        {action:"wait",ms}
 */
async function chain(steps, opts = {}) {
  if (!Array.isArray(steps) || !steps.length) return { ok: false, reason: "steps-array-required" };
  if (steps.length > 12) return { ok: false, reason: "max-12-steps" };
  const gapMs = _clamp(opts.gapMs, 0, 2000, 80);
  const results = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] || {};
    let r;
    try {
      switch (s.action) {
        case "click":
          r = await cdpInput.trustedClick(s.selector, { settleMs: s.settleMs || gapMs });
          break;
        case "click_coords":
          r = await cdpInput.trustedClickCoords(s.x, s.y, { settleMs: s.settleMs || gapMs, double: s.double });
          break;
        case "type":
          r = await cdpInput.trustedType(s.selector, s.text, { append: s.append, settleMs: s.settleMs || gapMs });
          break;
        case "key_seq":
          r = await cdpInput.trustedKeySeq(s.keys, { gapMs: 50 });
          break;
        case "wait":
          await _sleep(_clamp(s.ms, 0, 5000, 300));
          r = { ok: true, waited: true };
          break;
        default:
          r = { ok: false, reason: "unknown-action:" + String(s.action) };
      }
    } catch (e) {
      console.debug("[render] swallowed:", e && e.message);
      r = { ok: false, error: String(e.message || e).slice(0, 160) };
    }
    results.push({ step: i, action: s.action, ...r });
    if (!r || r.ok === false) {
      return {
        ok: false,
        failedAt: i,
        reason: (r && (r.reason || r.error)) || "step-failed",
        hint:
          "Chain stopped at the first failure — re-open the dialog and rerun the WHOLE chain " +
          "(partial state after a failed step is unreliable). If the target was not found, " +
          "fresh_nav first (zombie render), then rerun.",
        results,
      };
    }
    if (gapMs && i < steps.length - 1) await _sleep(gapMs);
  }
  return { ok: true, steps: results.length, results };
}

module.exports = { waitSettled, freshNav, chain };
