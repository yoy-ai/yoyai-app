/* global document -- page.evaluate() bodies run in the BROWSER context, not node */
/**
 * hidden-tab-capture.js — [BU-gap U3] G6 hidden-tab capture fallback (additive)
 * ─────────────────────────────────────────────────────────────────────
 * BU mirror: capture.py — probe document.visibilityState; if hidden, give the
 * capture ONE bounded hidden-try window (10s), then bringToFront + retry.
 * Motivation: background-tab screenshots hanging forever is a real YOY failure
 * class (browser-4 incident), and blindly activating tabs steals the user's
 * focus on every capture — so activation is the LAST resort, never the first.
 *
 * All failure paths honest: a refused activation returns ok:false with the
 * real reason (no phantom success); a throwing probe fails open to the plain
 * capture path (visible assumption — old behaviour preserved).
 *
 * Zero-touch: cdp-registry.js / cdp-session.js remain byte-identical;
 * adoption by their owner is a follow-up (BU-gap ledger).
 *
 * Contract:
 *   captureWithVisibilityGuard(page, captureFn, {hiddenTryS=10, label}) →
 *     {ok:true, result, activated:boolean, probe:"visible"|"hidden"|"probe-failed"}
 *     {ok:false, reason, activated:boolean}
 *   HIDDEN_TRY_DEFAULT_S = 10  (BU mirror HIDDEN_CAPTURE_TRY_S)
 *   __captureStats() → {runs, activations, probeFailures}
 */

const HIDDEN_TRY_DEFAULT_S = 10; // BU mirror: HIDDEN_CAPTURE_TRY_S=10.0

const _stats = { runs: 0, activations: 0, probeFailures: 0 };

async function probeVisibility(page) {
  try {
    const v = await page.evaluate(() => document.visibilityState);
    _stats.runs += 0; // stats only, no failure counting here
    return String(v || "visible");
  } catch (_e) {
    _stats.probeFailures += 1;
    return "probe-failed";
  }
}

async function activate(page) {
  try {
    await page.bringToFront();
    _stats.activations += 1;
    return true;
  } catch (_e) {
    return false;
  }
}

function raceWithTimeout(promiseFactory, ms) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("hidden-try window elapsed"), { code: "HIDDEN_TRY_TIMEOUT" })), ms);
  });
  return Promise.race([Promise.resolve().then(promiseFactory), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Capture with visibility guard.
 * @param {{evaluate:Function, bringToFront:Function}} page
 * @param {() => Promise<any>} captureFn — the screenshot/capture call
 * @param {{hiddenTryS?:number, label?:string}} [opts]
 */
async function captureWithVisibilityGuard(page, captureFn, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  let hiddenTryS = Number(o.hiddenTryS);
  if (!Number.isFinite(hiddenTryS) || hiddenTryS <= 0) hiddenTryS = HIDDEN_TRY_DEFAULT_S;
  const label = String(o.label || "capture");
  const capture = typeof captureFn === "function" ? captureFn : async () => null;

  _stats.runs += 1;
  const visibility = await probeVisibility(page);

  if (visibility !== "hidden") {
    // visible or probe-failed: plain capture, old behaviour, no activation
    try {
      const result = await capture();
      return { ok: true, result, activated: false, probe: visibility };
    } catch (cause) {
      return { ok: false, reason: `capture-failed: ${(cause && cause.message) || cause}`, activated: false };
    }
  }

  // hidden: ONE bounded hidden-try window first — no focus theft unless needed
  let hiddenResult;
  try {
    hiddenResult = await raceWithTimeout(capture, hiddenTryS * 1000);
    return { ok: true, result: hiddenResult, activated: false, probe: "hidden" };
  } catch (hiddenErr) {
    // hidden try timed out (or threw) — fall through to activation path
    if (hiddenErr && hiddenErr.code !== "HIDDEN_TRY_TIMEOUT" && !(hiddenErr instanceof Error)) {
      return { ok: false, reason: `capture-failed: ${hiddenErr && hiddenErr.message}`, activated: false };
    }
  }

  const activated = await activate(page);
  if (!activated) {
    return { ok: false, reason: "activate-refused — capture on hidden tab abandoned honestly", activated: false };
  }
  try {
    const result = await capture();
    return { ok: true, result, activated: true, probe: "hidden" };
  } catch (cause) {
    return { ok: false, reason: `capture-failed-after-activate: ${(cause && cause.message) || cause}`, activated: true };
  }
}

function __captureStats() {
  return { ..._stats };
}

module.exports = { captureWithVisibilityGuard, HIDDEN_TRY_DEFAULT_S, __captureStats };
