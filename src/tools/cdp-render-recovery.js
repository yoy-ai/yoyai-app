"use strict";
/**
 * cdp-render-recovery.js — P2-4 bounded render recovery ladder (2026-11-07)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY (PC-Automation audit G-gap follow-up): cdp-render.js gives the agent the
 * render-discipline VERBS (wait_settled / fresh_nav / chain), but after a
 * failed step the agent must hand-compose the recovery — and hand-composed
 * recovery is where blind retry loops come from (retry the same click against
 * a zombie render instead of re-mounting the app first).
 *
 * This module makes the ladder EXPLICIT and BOUNDED:
 *   rung 1 — wait_settled barrier, then verify()
 *   rung 2 — fresh_nav (about:blank hop + re-mount, 2 passes), then verify()
 * 2 rungs is the WHOLE ladder. After the final verify fails the ladder stops
 * and returns `exhausted` with the evidence — the caller (agent) must change
 * strategy (different lane, bridge, human hand-off), NOT fire the same
 * action again. This is the anti-blind-retry doctrine, enforced by shape.
 *
 * NEVER claims recovery without a verify() probe. Without verify(), the
 * result is `unverified:true` — honest by construction, no fake success.
 *
 * Kill switch: YOY_DISABLE_RENDER_RECOVERY=1 → no-op ladder (passthrough).
 * Fail-open contract: NEVER throws; every error returns {ok:false, reason}.
 */
const cdpState = require("./cdp-state");

// [LaneB 2026-11-09] lazy require keeps the production module graph
// identical, and gives tests a hermetic impl seam (vi.mock does NOT work for
// this CJS module — batch #1483 lesson).
let _cdpRenderImpl = null; // test seam (additive; production null)
const _cdpRender = () => _cdpRenderImpl || require("./cdp-render");

// [LaneB 2026-11-09] silent-catch surfacing (audit S5): a throwing verify
// probe was indistinguishable from a failed verdict. Counter + warn-once.
// Fail-open pin: verdict stays false — probe errors NEVER count as recovery.
const _laneBCounters = { verifyProbeThrows: 0 };
const _laneBWarned = {};

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function _evalBool(expression) {
  try {
    const rt = cdpState.get("_cdpRuntime");
    if (!rt) return false;
    const r = await rt.evaluate({ expression, returnByValue: true });
    return !!(r && r.result && r.result.value);
  } catch (_) {
    return false;
  }
}

function _currentUrlStr() {
  return Promise.resolve().then(async () => {
    try {
      const rt = cdpState.get("_cdpRuntime");
      if (!rt) return null;
      const r = await rt.evaluate({ expression: "location.href", returnByValue: true });
      return (r && r.result && r.result.value) || null;
    } catch (_) {
      return null;
    }
  });
}

/**
 * JSON-safe verify probe resolver (agents cannot pass functions over the tool
 * JSON boundary). Spec shapes (object) OR a plain function (internal/tests):
 *   {selector: "css"}     → element present in DOM
 *   {urlContains: "str"}  → current URL contains str
 *   {text: "str"}         → visible body text contains str
 * Anything else → null (unverified mode).
 */
function _resolveVerify(verify) {
  if (typeof verify === "function") return verify;
  if (!verify || typeof verify !== "object") return null;
  if (typeof verify.selector === "string" && verify.selector.length) {
    const sel = JSON.stringify(verify.selector);
    return () => _evalBool(`!!document.querySelector(${sel})`);
  }
  if (typeof verify.urlContains === "string" && verify.urlContains.length) {
    const needle = String(verify.urlContains);
    return async () => {
      const u = await _currentUrlStr();
      return !!u && u.includes(needle);
    };
  }
  if (typeof verify.text === "string" && verify.text.length) {
    const needle = JSON.stringify(verify.text);
    return () => _evalBool(`!!(document.body && document.body.innerText && document.body.innerText.includes(${needle}))`);
  }
  return null;
}

function _clamp(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(Math.max(n, lo), hi);
}

/**
 * recover(opts)
 * @param {object} opts
 *   verify     {fn | probe spec} — post-rung probe; MUST return truthy for
 *              the rung to count as recovered. JSON-safe specs (LLM boundary):
 *                {selector:"css"} | {urlContains:"str"} | {text:"str"}
 *   why        {string}  — audit note (what failed / why we are recovering)
 *   url        {string}  — optional: re-mount URL for rung 2 (defaults to the
 *                          CURRENT page URL captured before rung 2 runs).
 *   budgetMs   {number}  — settle budget per rung (default 4000, max 15000)
 *   pauseMs    {number}  — post-action pause between verify attempts (200-2000,
 *                          default 400)
 *   verifyRetries {number} — verify probes per rung (0-3, default 1)
 *   killKey    {string}  — override the kill-switch env var name (tests only)
 * @returns {object} result (NEVER throws)
 *   ok:true, recovered:true, rung        — verify PASSED after a rung
 *   ok:true, recovered:false, unverified:true — no verify() given (honest)
 *   ok:false, recovered:false, exhausted:true — verify failed on every rung
 *   ok:false, killSwitch:true, recovered:false — env kill switch engaged
 */
async function recover(opts = {}) {
  const killKey = opts.killKey || "YOY_DISABLE_RENDER_RECOVERY";
  const result = {
    ok: false,
    recovered: false,
    rung: 0,
    rungs: [],
    why: String(opts.why || "").slice(0, 160),
    attempts: 0,
  };

  // [FAIL-OPEN] any unexpected error still returns a shaped answer
  try {
    if (process.env[killKey] === "1") {
      return {
        ...result,
        ok: false,
        killSwitch: true,
        reason: "render-recovery-disabled-by-env:" + killKey,
        hint: "Set " + killKey + "=0 (or unset) to re-enable the recovery ladder.",
      };
    }

    const budgetMs = _clamp(opts.budgetMs, 1000, 15000, 4000);
    const pauseMs = _clamp(opts.pauseMs, 200, 2000, 400);
    const verifyRetries = _clamp(opts.verifyRetries, 0, 3, 1);
    const verify = _resolveVerify(opts.verify);
    result.budgetMs = budgetMs;

    const url = typeof opts.url === "string" ? opts.url : null;

    const ladder = [
      {
        rung: 1,
        name: "settle",
        run: async () => _cdpRender().waitSettled({ budgetMs }),
      },
      {
        rung: 2,
        name: "fresh_nav",
        run: async () => _cdpRender().freshNav(url, { passes: 2, budgetMs: Math.max(budgetMs, 5000) }),
      },
    ];

    for (const step of ladder) {
      result.attempts++;
      let actionRes;
      try {
        actionRes = await step.run();
      } catch (e) {
        actionRes = { ok: false, reason: String((e && e.message) || e).slice(0, 160) };
      }
      result.rung = step.rung;
      result.rungs.push({
        rung: step.rung,
        name: step.name,
        ok: !!(actionRes && actionRes.ok),
        detail: String(
          (actionRes && (actionRes.reason || actionRes.error)) || "",
        ).slice(0, 120),
      });

      // rung action itself hard-failed (e.g. fresh_nav navigate error) → next rung
      if (!actionRes || actionRes.ok === false) continue;

      // no verify probe → do not walk further; honest unverified answer
      if (!verify) {
        result.ok = true;
        result.unverified = true;
        result.reason = "no-verify-probe-given";
        result.hint =
          "Recovery actions ran but nothing proved the page recovered. Do NOT trust " +
          "this as success — re-perceive and confirm the target yourself before acting.";
        return result;
      }

      // verify probes: verifyRetries attempts with a short pause between
      for (let v = 0; v <= verifyRetries; v++) {
        if (v > 0) await _sleep(pauseMs);
        let verdict = false;
        try {
          verdict = !!(await verify());
        } catch (e) {
          // [LaneB 2026-11-09] probe throw silently degraded to "verified
          // false" — count + warn-once so a BROKEN probe is distinguishable
          // from a dead render. Fail-open pin: verdict stays false.
          _laneBCounters.verifyProbeThrows++;
          if (!_laneBWarned.verifyProbe) {
            _laneBWarned.verifyProbe = true;
            console.warn("[laneb] cdp-render-recovery: verify probe threw — counted as failed verdict (fail-open):", (e && e.message) || e);
          }
          verdict = false;
        }
        result.rungs[result.rungs.length - 1].verify = verdict;
        if (verdict) {
          result.ok = true;
          result.recovered = true;
          return result;
        }
      }
      // verify failed on this rung → next rung
    }

    // ladder exhausted — verify never passed
    result.exhausted = true;
    result.reason = "verify-failed-on-all-rungs";
    result.hint =
      "Both rungs failed the verify probe. STOP retrying the same action — the render is " +
      "likely a zombie the CDP lane cannot re-mount (auth wall, server 5xx, or dead tab). " +
      "Change strategy: browser_bridge for cross-origin frames, a different lane/tool, or " +
      "hand this back to the user.";
    return result;
  } catch (e) {
    return {
      ...result,
      ok: false,
      reason: String((e && e.message) || e).slice(0, 160),
      hint: "Recovery ladder errored (fail-open) — treat as not recovered.",
    };
  }
}

module.exports = {
  recover,
  // [LaneB 2026-11-09] additive test seams (production-safe)
  __setLaneBRenderForTests: (impl) => { _cdpRenderImpl = impl; },
  __laneBCounters: () => _laneBCounters,
  __laneBResetForTests: () => {
    _laneBCounters.verifyProbeThrows = 0;
    delete _laneBWarned.verifyProbe;
  },
};
