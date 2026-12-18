// === AME Cycle 75 - src/tools/cdp-cookie-banner.js ==========================
// [P0 Cookie/Consent Banner Auto-Dismiss -- BOSS DIRECTIVE 2026-10-19 深夜]
// Spec: AME/specs/pc-automation-fusion.md P0. Boss watched Fay get wedged on a
// cookie consent banner mid-task: every element query / click on the real page
// content fails or hits the overlay because the CMP (consent management
// platform) banner is intercepting clicks / covering the viewport.
//
// Architecture (aligned with the P1 Popup Guardian, AME C64):
//   - SENTINEL: wired once per page-level CDP client inside getCDPClient
//     (cdp-session.js). Listens Page.loadEventFired -> fires the detector.
//     NON-BLOCKING by design: the sentinel watches automation, it must never
//     gate it (every internal failure is swallowed + logged).
//   - DETECTOR: injected via Runtime.evaluate (returnByValue) — a self-contained
//     IIFE that finds a visible CMP banner (30+ selectors) and taps the most
//     privacy-preserving button available, in strict priority order:
//       1. hard reject-all selectors (CMP-vendor ids: OneTrust, Cookiebot, ...)
//       2. any button whose accessible text matches REJECT / ESSENTIAL-ONLY
//          intents (en + zh-Hant/zh-Hans, normalized whitespace/case)
//       3. LAST RESORT: minimal accept ("Accept all") — only when a banner is
//         confirmed visible AND no reject-affordance exists. Never taps on
//         non-banner pages.
//     Anti-collision shields:
//       s1. banner-first: candidate buttons must live inside a detected banner
//           container (selector table or heuristic overlay), never the page
//           body at large — "Reject" in an article paragraph is never tapped.
//       s2. ACP (anti-click-pathology): fallback-accept only matches the
//           canonical allow-all phrasings, never "manage preferences".
//       s3. never engages the popup guardian's targets — this runs INSIDE the
//           page, the guardian runs at browser level; zero overlap by scope.
//   - STANDALONE: ensureCookieBannerDismissal() is exported for tests and for
//     explicit mid-page retries (e.g. SPA soft-nav surfaces a CMP later).
//
// Purity: module-scope _sentinelAlive WeakMap only (no cdp-state key — the
// sentinel is keyed by the client object itself and dies with it).
//
// [AME C137 — P1c completion, BOSS DIRECTIVE 2026-10-20] undecided path:
// detector action:"none" (banner confirmed, no actionable button) now snaps
// the page via CDP Page.captureScreenshot to os.tmpdir()/yoy-cookie-banner/
// and warns loudly — 唔識揀就 snapshot 報告. Evidence path rides the sweep
// result as .undecided. Screenshot failure is non-fatal (logged, sweep ok).

const logger = require("../runtime/logger.js");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const cdpState = require("./cdp-state");
const fs = require("fs");
const os = require("os");
const path = require("path");

// sentinel liveness keyed per CDP client object (dies with the client ref)
const _sentinelAlive = new WeakMap();

// ── Detector (in-page IIFE, ES5-safe, no closures over Node state) ──────────
// Returns a small JSON result object via returnByValue.
const BANNER_DETECTOR_SRC = `(function () {
  function norm(t) {
    return String(t || "").replace(/\\s+/g, " ").trim().toLowerCase();
  }
  // one owner for the best-effort NodeList->array idiom (was 3 duplicated slice+catch sites)
  function safeList(get) {
    try { return Array.prototype.slice.call(get() || []); } catch (e) { return []; }
  }
  // one owner for "a tap may fail, but never invisibly". Bounded so a hidden or
  // refusing element cannot flood the page console; the budget is per detect() run.
  var tapMissBudget = 3;
  var canWarn = typeof console !== "undefined" && !!console && typeof console.warn === "function";
  function noteTapMiss(step, e) {
    if (!canWarn || tapMissBudget <= 0) return;
    tapMissBudget -= 1;
    console.warn("[cookie-banner] tap " + step + " failed: " + ((e && e.message) || e));
  }
  function tap(el) {
    try { el.scrollIntoView({ block: "center" }); } catch (e) { noteTapMiss("scrollIntoView", e); }
    ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach(function (t) {
      try {
        el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
      } catch (e) { noteTapMiss("dispatch:" + t, e); }
    });
    try { el.click(); } catch (e) { noteTapMiss("click", e); }
  }
  function visible(el) {
    try {
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      var s = getComputedStyle(el);
      return s.visibility !== "hidden" && s.display !== "none" && (s.opacity === "" || parseFloat(s.opacity) > 0.02);
    } catch (e) { return false; }
  }
  // depth-1 shadow pierce + depth-2 iframe (same-origin only — no cross-origin access)
  function qsa(sel) {
    var out = Array.prototype.slice.call(document.querySelectorAll(sel));
    var roots = document.querySelectorAll("*");
    for (var i = 0; i < roots.length && out.length < 400; i++) {
      var sr = roots[i].shadowRoot;
      if (sr) out = out.concat(safeList(function () { return sr.querySelectorAll(sel); }));
    }
    var fr = document.querySelectorAll("iframe");
    for (var j = 0; j < fr.length; j++) {
      var fd = null;
      try { fd = fr[j].contentDocument; } catch (e) { fd = null; }
      if (fd) out = out.concat(safeList(function () { return fd.querySelectorAll(sel); }));
    }
    return out;
  }
  // [s1 banner-first] 30+ high-confidence CMP containers (vendor ids first)
  var BANNER_SEL = [
    "#onetrust-consent-sdk", "#onetrust-banner-sdk", "#onetrust-accept-btn-handler",
    "#onetrust-reject-all-handler", "#cybotCookiebotDialog", "#CybotCookiebotDialog",
    ".cookie-consent", ".cookie-consent-banner", ".cookie-banner", ".cookie-banner-container",
    ".cookie-notice", ".cookie-notice-container", ".cookie-popup", ".cookie-message",
    ".cookie-disclaimer", ".cookie-alert", ".cookie-bar", ".cookies-bar",
    "#cookie-notice", "#cookie-banner", "#cookie-consent", "#cookie-law-info-bar",
    "#cookieLawInfoBar", "#cookie-law-info-again", ".cli-bar-container",
    "#hs-eu-cookie-confirmation", ".js-cookie-consent", "[data-testid*='cookie-consent' i]",
    "[data-testid*='cookie-banner' i]", "[data-qa='cookie-consent']", "[data-automation='cookie-banner']",
    ".truste-consent-content", "#truste-consent-content", "#truste-consent-track",
    ".cmpbox", "#cmpbox", ".cmp-container", "#cmp-container", ".cmp-wrapper",
    ".qc-cmp2-container", "#qc-cmp2-container", ".osano-cm-window", ".osano-cm-dialog",
    "#usercentrics-root", ".cm-frame", "[role='dialog'][aria-label*='cookie' i]",
    "[class*='CookieConsent']", "[id*='cookieConsent']", "[class*='consent-banner']",
    ".moove_gdpr_cookie_info_bar", "#moove_gdpr_cookie_info_bar",
    ".amgdprcookie-bar-container", ".cc-window", ".cc-banner", ".cc-revoke",
    ".sp-message-container", "#sp_message_container_", ".message-container",
    ".dimmed > .cmp", ".cmp-main", ".syconsent", ".cookieconsent-container"
  ];
  // hard vendor reject-all ids (never fall back to accept when one exists)
  var HARD_REJECT = [
    "#onetrust-reject-all-handler",
    "#cybotCookiebotDialogBodyLevelButtonLevelOptoutDeclineAll",
    ".cm-btn-accept-decline #declineAll", ".cmpboxbtnsave",
    "#cookiescript_reject", "#cookiescript_accept_reject",
    ".sp_choice_type_11", ".sp_choice_type_13",       // Sourcepoint reject
    ".qc-cmp2-summary-buttons button[mode='secondary']",
    ".osano-cm-deny", ".osano-cm-denyAll",
    ".moove-gdpr-modal-save-settings", ".amgdprcookie-button--save",
    "#truste-consent-button-required", ".pdynamicbutton",
    "[data-testid='cookie-banner-reject']", "[data-testid*='reject' i][class*='cookie']",
    "#cookie-banner-reject", ".cookie-consent__reject", ".cc-deny", ".cc-bckdeny"
  ];
  var REJECT_RE = [
    /^reject([ :-]+all)?([ :-]+non[- ]?essential)?([ :-]+cookies)?$/,
    /^(decline|refuse|deny|block)([ :-]+all)?([ :-]+cookies)?$/,
    /^(opt[- ]out|reject)( of| all)?( non[- ]?essential| optional| tracking)?( cookies)?$/
  ];
  var ESSENTIAL_RE = [
    /^essential([ :-]+cookies)?([ :-]+only)?$/,
    /^necessary([ :-]+cookies)?([ :-]+only)?$/, /^strictly necessary$/,
    /^only (necessary|essential)( cookies)?$/, /^(necessary|essential) only$/,
    /^reject non[- ]?essential$/, /^continue (with )?(only )?(necessary|essential)/
  ];
  var ACCEPT_RE = [
    /^accept([ :-]+all)?([ :-]+cookies)?$/, /^allow all$/, /^agree( to all)?$/,
    /^i (accept|agree)( to all)?$/, /^ok(ay)?[,.]?$/, /^got it$/, /^i understand$/,
    /^continue( without accepting)?( all)?$/, /^accept selected$/, /^allow selection$/,
    /^(接受|同意)(全部|所有)?( cookies)?$/, /^(全部)?(接受|同意)$/, /^知道了$/
  ];
  var REJECT_ZH = [/^拒絕(全部|所有)?$/, /^只?(接受|允許|使用)(必要|必需|嚴選)/, /^僅(限)?(必要|必需)/, /^(仅|只)(限)?(必要|必需)/, /^拒绝(全部|所有)?$/];
  function intent(text) {
    var t = norm(text);
    if (!t || t.length > 80) return null;
    var i, l;
    for (i = 0, l = REJECT_ZH.length; i < l; i++) if (REJECT_ZH[i].test(t)) return "reject";
    for (i = 0, l = REJECT_RE.length; i < l; i++) if (REJECT_RE[i].test(t)) return "reject";
    for (i = 0, l = ESSENTIAL_RE.length; i < l; i++) if (ESSENTIAL_RE[i].test(t)) return "essential";
    // [s2 ACP] manage/settings/open prefs open a SECOND layer — never auto-tap
    if (/^(manage|settings|preferences|options|customise|customize|more options|cookie settings|管理|設定|自訂)/.test(t)) return "manage";
    for (i = 0, l = ACCEPT_RE.length; i < l; i++) if (ACCEPT_RE[i].test(t)) return "accept";
    return null;
  }
  function buttonsIn(rootEl) {
    var els = safeList(function () { return rootEl.querySelectorAll("button, a, input[type='button'], input[type='submit'], [role='button'], [onclick]"); });
    return els.filter(function (el) { return visible(el); });
  }
  // step 1: banner container present?
  var banner = null, via = null, k;
  for (k = 0; k < BANNER_SEL.length && !banner; k++) {
    var hit = qsa(BANNER_SEL[k]).filter(visible);
    if (hit.length) { banner = hit[0]; via = BANNER_SEL[k]; }
  }
  if (!banner) return JSON.stringify({ banner: false });
  // step 2: hard vendor reject first (guaranteed intent)
  for (k = 0; k < HARD_REJECT.length; k++) {
    var hr = qsa(HARD_REJECT[k]).filter(visible);
    if (hr.length) { tap(hr[0]); return JSON.stringify({ banner: true, selector: via, action: "reject", via: "hard:" + HARD_REJECT[k], text: (hr[0].innerText || hr[0].value || "").slice(0, 40) }); }
  }
  // step 3: intent-matched buttons inside the banner only ([s1])
  var cands = buttonsIn(banner);
  var pick = null, pickKind = null;
  for (k = 0; k < cands.length; k++) {
    var el = cands[k];
    var label = el.getAttribute("aria-label") || el.innerText || el.value || el.title || "";
    var it = intent(label);
    if (it === "reject") { pick = el; pickKind = "reject"; break; }
    if (it === "essential" && !pick) { pick = el; pickKind = "essential"; }
  }
  if (pick) { tap(pick); return JSON.stringify({ banner: true, selector: via, action: pickKind, via: "intent", text: (pick.innerText || pick.value || "").slice(0, 40) }); }
  // step 4: LAST RESORT minimal accept — only inside a confirmed banner
  for (k = 0; k < cands.length; k++) {
    var lab = cands[k].getAttribute("aria-label") || cands[k].innerText || cands[k].value || "";
    if (intent(lab) === "accept") {
      tap(cands[k]);
      return JSON.stringify({ banner: true, selector: via, action: "accept-fallback", via: "intent", text: (cands[k].innerText || "").slice(0, 40), note: "no reject affordance — minimal accept" });
    }
  }
  return JSON.stringify({ banner: true, selector: via, action: "none", note: "no actionable button matched" });
})()`;

// ── Undecided-banner reporter (P1c, AME C137) ──────────────────────────────
// Boss spec: 唔識揀就 snapshot 報告. Banner detected + no actionable button ->
// PNG evidence to os.tmpdir()/yoy-cookie-banner/ + loud warn. NEVER fatal: a
// failed screenshot must not break the sweep (every catch logs — W50 ratchet).
async function _reportUndecidedBanner(res) {
  const out = { reported: false };
  try {
    const _cdpPage = cdpState.get("_cdpPage");
    if (!_cdpPage || typeof _cdpPage.captureScreenshot !== "function") {
      logger?.warn?.(`[cookie-banner] undecided banner (selector ${res.selector || "?"}) — no page client to snapshot`);
      out.reason = "no page client for screenshot";
      return out;
    }
    const shot = await _cdpPage.captureScreenshot({ format: "png" });
    const b64 = shot && shot.data;
    if (!b64) {
      logger?.warn?.(`[cookie-banner] undecided banner (selector ${res.selector || "?"}) — empty screenshot payload`);
      out.reason = "empty screenshot payload";
      return out;
    }
    const dir = path.join(os.tmpdir(), "yoy-cookie-banner");
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      logger?.warn?.(`[cookie-banner] evidence dir create failed (non-fatal): ${e?.message || e}`);
    }
    const file = path.join(dir, `undecided-${Date.now()}.png`);
    fs.writeFileSync(file, Buffer.from(b64, "base64"));
    out.reported = true;
    out.screenshot = file;
    logger?.warn?.(
      `[cookie-banner] UNDECIDED banner @ ${res.selector || "?"} — no actionable button matched; snapshot evidence: ${file}`,
    );
    return out;
  } catch (e) {
    logger?.warn?.(`[cookie-banner] undecided-banner report failed (non-fatal): ${e?.message || e}`);
    out.reason = `report failed: ${e?.message || e}`;
    return out;
  }
}

// ── Standalone sweep (exported) ──────────────────────────────────────────────
// Runs the detector once against the currently bound page client. Safe to call
// at any time (SPA soft-navs surface CMPs after loadEventFired). Never throws.
async function ensureCookieBannerDismissal() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  if (!_cdpRuntime) return { error: "no active CDP runtime (bind first)" };
  try {
    const r = await withEvaluateTimeout(
      async () =>
        _cdpRuntime.evaluate({
          expression: BANNER_DETECTOR_SRC,
          returnByValue: true,
        }),
      { label: "cdp-cookie-banner:254" },
    );
    let res = {};
    try {
      res = JSON.parse((r && r.result && r.result.value) || "{}");
    } catch (e) {
      // W50: log, never swallow — a malformed detector result must be visible
      logger?.warn?.(`[cookie-banner] non-JSON detector result: ${e?.message || e}`);
    }
    if (res.action && res.action !== "none") {
      logger?.info?.(
        `[cookie-banner] auto-${res.action} via ${res.via || "?"} (selector ${res.selector || "?"}, text "${res.text || ""}")`,
      );
    }
    // [P1c completion — BOSS DIRECTIVE 2026-10-20, AME C137] 唔識揀就 snapshot 報告:
    // banner visible but nothing tappable -> capture evidence + report loudly.
    if (res.action === "none") {
      const rep = await _reportUndecidedBanner(res);
      return { ok: true, ...res, undecided: rep };
    }
    return { ok: true, ...res };
  } catch (e) {
    logger?.warn?.(`[cookie-banner] sweep failed (non-fatal): ${e?.message || e}`);
    return { ok: false, error: String(e?.message || e) };
  }
}

// ── Sentinel wiring (called from getCDPClient — cdp-session.js) ─────────────
// Arms Page.loadEventFired -> sweep. Idempotent per client (WeakMap). Debounced
// 900ms so late SPA banners (post-load CMP injection) are still caught by the
// sweep itself, while zero banners cost one evaluate per load. NON-BLOCKING:
// wiring failures are swallowed + logged (sentinel must never gate automation).
async function wireCookieBannerSentinel() {
  const _client = cdpState.get("_client");
  const _cdpPage = cdpState.get("_cdpPage");
  if (!_client || !_cdpPage) return { skipped: "no page client" };
  if (_sentinelAlive.get(_client)) return { skipped: "already armed" };
  try {
    _cdpPage.loadEventFired(() => {
      setTimeout(() => {
        ensureCookieBannerDismissal().catch((e) => {
          // W50: log, never swallow — a failed sweep must be visible
          logger?.warn?.(`[cookie-banner] post-load sweep failed (non-fatal): ${e?.message || e}`);
        });
      }, 900);
    });
    _sentinelAlive.set(_client, true);
    logger?.info?.("[cookie-banner] sentinel armed (Page.loadEventFired -> auto-dismiss sweep)");
    return { armed: true };
  } catch (e) {
    logger?.warn?.(`[cookie-banner] sentinel wiring failed (non-fatal): ${e?.message || e}`);
    return { error: `sentinel wiring failed: ${e?.message || e}` };
  }
}

module.exports = {
  BANNER_DETECTOR_SRC,
  ensureCookieBannerDismissal,
  wireCookieBannerSentinel,
};
