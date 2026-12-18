// [DEBT 2026-11-17 COMPLEXITY BATCH 3] settle-detection predicates for
// cdp-nav.js navigate() — extracted as single owners so navigate keeps only
// the loop policy and call order (was cognitive-complexity 118 vs 30 allowed).
// Bodies moved verbatim from cdp-nav.js; timeout literals stay pinned by
// w21-network-quiet.test.js. Consumer: cdp-nav.js only (one-way dep).
const logger = require("../runtime/logger.js");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");

async function waitForLoad(_cdpRuntime) {
  for (let i = 0; i < 10; i++) {
    try {
      const rs = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ expression: "document.readyState" }), {
        label: "cdp-nav-settle:11",
      });
      if (rs && rs.result && rs.result.value === "complete") break;
    } catch (_) {
      /* page navigating — keep polling */
      logger.debug("[cdp-nav] readyState poll failed mid-navigation — continuing");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function networkQuiet(_cdpRuntime) {
  // [W21 2026-10-17 NETWORK-QUIET] readyState=complete still fires BEFORE SPA
  // XHR/fetch settle — clicks landing in that window fail on missing nodes.
  // Quiet-check: resource entry count stable across 2 polls (400ms apart),
  // capped at 2s. Zero event-listener setup (works on shared CDP client).
  try {
    let prev = -1;
    for (let q = 0; q < 5; q++) {
      const cnt = await withEvaluateTimeout(
        async () =>
          _cdpRuntime.evaluate({
            expression: "performance.getEntriesByType('resource').length",
            returnByValue: true,
          }),
        { label: "cdp-nav-settle:29" },
      );
      const n = cnt && cnt.result ? cnt.result.value : -1;
      if (n === prev && n >= 0) break; // quiet — count stopped growing
      prev = n;
      await new Promise((r) => setTimeout(r, 400));
    }
  } catch (_) {
    /* quiet-check is best-effort — readyState already confirmed */
    logger.debug(`[cdp-nav] network-quiet check failed — proceeding on readyState (${_})`);
  }
}

async function currentUrl(_cdpRuntime, url) {
  let finalUrl = url;
  try {
    const u = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ expression: "location.href" }), {
      label: "cdp-nav-settle:47",
    });
    if (u && u.result && u.result.value) finalUrl = u.result.value;
  } catch (_) {
    /* keep original */
    logger.debug(`[cdp-nav] location.href read failed — login-wall checks use requested url (${_})`);
  }
  return finalUrl; // owner contract: always resolve a URL (requested fallback)
}

module.exports = { waitForLoad, networkQuiet, currentUrl };
