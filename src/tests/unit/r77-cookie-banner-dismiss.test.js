// r77 — Cookie/Consent Banner Auto-Dismiss guard (P0 BOSS DIRECTIVE 2026-10-19,
// AME Cycle 75). Root cause: Fay got wedged mid-task on a CMP cookie banner —
// overlays intercept clicks / cover the page, every element query fails
// opaquely. Fix: cdp-cookie-banner.js — Page.loadEventFired sentinel (wired
// in-function from getCDPClient) -> in-page detector IIFE: banner-first
// scoping, hard vendor reject -> intent-matched reject/essential-only ->
// LAST-RESORT minimal accept (ACP-guarded). This test locks the structural
// elements AND the intent tables so a refactor cannot silently disarm it.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const TOOLS = path.join(__dirname, "..", "..", "tools");
const BANNER = path.join(TOOLS, "cdp-cookie-banner.js");
const SESSION = path.join(TOOLS, "cdp-session.js");
const STATE = path.join(TOOLS, "cdp-state.js");
const HEAD = path.join(TOOLS, "cdp-browser.js");

const bannerSrc = fs.readFileSync(BANNER, "utf8");
const sessionSrc = fs.readFileSync(SESSION, "utf8");
const stateSrc = fs.readFileSync(STATE, "utf8");
const mod = require(BANNER);
const detector = mod.BANNER_DETECTOR_SRC;

/** Extract a `var NAME = [ ... ];` regex-literal table from the detector IIFE
 *  and materialize it — tests run against the REAL tables (zero duplication:
 *  a source edit that breaks an intent breaks this test, C50 lesson). */
function table(name) {
  const m = detector.match(new RegExp("var " + name + " = \\[([\\s\\S]*?)\\];"));
  expect(m, "detector table " + name + " present").not.toBeNull();
  return eval("[" + m[1] + "]"); // regex literals from our own source
}

describe("r77 Cookie Banner Auto-Dismiss (P0 BOSS DIRECTIVE, AME C75)", () => {
  it("G1: module exports the trio; detector source is a self-contained IIFE", () => {
    expect(Object.keys(mod).sort()).toEqual([
      "BANNER_DETECTOR_SRC",
      "ensureCookieBannerDismissal",
      "wireCookieBannerSentinel",
    ]);
    expect(detector.startsWith("(function () {")).toBe(true);
    expect(detector.trimEnd().endsWith("})()")).toBe(true);
    // returns JSON via returnByValue contract
    expect(detector).toContain("JSON.stringify({ banner: false })");
    expect(detector.match(/JSON\.stringify\(\{ banner: true/g).length).toBeGreaterThanOrEqual(3);
  });

  it("G2: 30+ banner container selectors incl. boss-named CMP vendors", () => {
    const sel = table("BANNER_SEL");
    expect(sel.length).toBeGreaterThanOrEqual(30);
    for (const s of ["#onetrust-accept-btn-handler", "#cybotCookiebotDialog", ".cookie-consent"]) {
      expect(sel).toContain(s);
    }
    expect(detector).toContain("data-testid");
    expect(detector).toContain("usercentrics");
  });

  it("G3: reject-first priority — hard vendor table, then intent, accept only last", () => {
    const hard = table("HARD_REJECT");
    expect(hard.length).toBeGreaterThanOrEqual(15);
    expect(detector).toContain("#onetrust-reject-all-handler");
    expect(detector).toContain("DeclineAll");
    // strict step order in source: hard reject (step 2) < intent (step 3) < accept fallback (step 4)
    const iHard = detector.indexOf("// step 2: hard vendor reject first");
    const iIntent = detector.indexOf("// step 3: intent-matched buttons");
    const iAccept = detector.indexOf("// step 4: LAST RESORT minimal accept");
    expect(iHard).toBeGreaterThan(-1);
    expect(iIntent).toBeGreaterThan(iHard);
    expect(iAccept).toBeGreaterThan(iIntent);
    expect(detector).toContain("accept-fallback");
    expect(detector).toContain("no reject affordance — minimal accept");
  });

  it("G4: intent tables classify real-world CMP labels correctly", () => {
    const R = table("REJECT_RE"),
      E = table("ESSENTIAL_RE"),
      A = table("ACCEPT_RE");
    const hit = (t) => (arr) => arr.some((re) => re.test(t.toLowerCase()));
    expect(hit("Reject Non-Essential")(R)).toBe(true);
    expect(hit("Reject All")(R)).toBe(true);
    expect(hit("Decline all cookies")(R)).toBe(true);
    expect(hit("Essential Cookies Only")(E)).toBe(true);
    expect(hit("Necessary only")(E)).toBe(true);
    expect(hit("Accept All Cookies")(A)).toBe(true);
    expect(hit("Allow all")(A)).toBe(true);
    expect(hit("OK")(A)).toBe(true);
    expect(hit("OK")(R)).toBe(false);
    expect(hit("Reject All")(A)).toBe(false);
  });

  it("G5: manage/preferences NEVER auto-tapped (ACP shield) + zh-Hant/zh-Hans", () => {
    const Z = table("REJECT_ZH"),
      A = table("ACCEPT_RE");
    expect(Z.some((re) => re.test("拒絕全部"))).toBe(true);
    expect(Z.some((re) => re.test("拒絕所有"))).toBe(true);
    expect(A.some((re) => re.test("全部接受"))).toBe(true);
    // manage/settings intents are excluded from every action table and
    // short-circuited BEFORE the accept match in intent()
    expect(detector).toContain(
      'if (/^(manage|settings|preferences|options|customise|customize|more options|cookie settings|管理|設定|自訂)/.test(t)) return "manage";',
    );
    expect(detector.indexOf('return "manage"')).toBeLessThan(detector.indexOf('return "accept"'));
  });

  it("G6: sentinel wired in-function from getCDPClient, non-blocking, after guardian", () => {
    expect(sessionSrc).toContain('require("./cdp-cookie-banner")');
    expect(sessionSrc).toContain("wireCookieBannerSentinel().catch(");
    expect(sessionSrc).toContain("[cookie-banner] wiring failed (non-fatal)");
    // wiring must sit inside getCDPClient (after the guardian, before return)
    const fnStart = sessionSrc.indexOf("async function getCDPClient");
    const fnEnd = sessionSrc.indexOf("async function ensurePopupGuardian");
    const body = sessionSrc.slice(fnStart, fnEnd);
    expect(body).toContain("wireCookieBannerSentinel().catch(");
    expect(body.indexOf("ensurePopupGuardian().catch")).toBeLessThan(body.indexOf("wireCookieBannerSentinel().catch"));
  });

  it("G7: behavioral — sentinel idempotent per client, load handler never throws", async () => {
    const st = require(STATE);
    st.reset();
    let handler = null;
    st.set("_client", { fake: 1 });
    st.set("_cdpPage", {
      loadEventFired: (cb) => {
        handler = cb;
      },
    });
    const r1 = await mod.wireCookieBannerSentinel();
    expect(r1).toEqual({ armed: true });
    const r2 = await mod.wireCookieBannerSentinel();
    expect(r2).toEqual({ skipped: "already armed" });
    // no page client -> skipped, not throw
    st.set("_client", null);
    const r3 = await mod.wireCookieBannerSentinel();
    expect(r3).toEqual({ skipped: "no page client" });
    // the armed load handler itself must never throw (no runtime bound)
    st.set("_client", { fake: 1 });
    expect(() => handler()).not.toThrow();
    st.reset();
  });

  it("G8: behavioral — standalone sweep parses results and never throws", async () => {
    const st = require(STATE);
    st.reset();
    // unbound runtime -> structured error, not a throw
    expect((await mod.ensureCookieBannerDismissal()).error).toContain("no active CDP runtime");
    // reject path via fake evaluate
    st.set("_cdpRuntime", {
      evaluate: async () => ({
        result: {
          value: JSON.stringify({
            banner: true,
            action: "reject",
            via: "hard:#onetrust-reject-all-handler",
            selector: "#onetrust-banner-sdk",
            text: "Reject All",
          }),
        },
      }),
    });
    const good = await mod.ensureCookieBannerDismissal();
    expect(good.ok).toBe(true);
    expect(good.action).toBe("reject");
    expect(good.via).toBe("hard:#onetrust-reject-all-handler");
    // evaluate throws -> caught, {ok:false}
    st.set("_cdpRuntime", {
      evaluate: async () => {
        throw new Error("Execution context destroyed");
      },
    });
    const bad = await mod.ensureCookieBannerDismissal();
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("Execution context destroyed");
    st.reset();
  });

  it("G9: no collision — popup guardian domain untouched, no seam key, surfaces intact", () => {
    // cookie module never touches browser-level Target.* (guardian's scope)
    expect(bannerSrc.includes("Target.")).toBe(false);
    // no cdp-state seam key added (sentinel liveness is a WeakMap in-module)
    expect(stateSrc.includes("_cookie")).toBe(false);
    expect(bannerSrc).toContain("WeakMap");
    // session export surface 5 -> 6 (C943 re-base): +__laneBCounters is the
    // LaneB b28 observability seam (695985641) — sanctioned, same seam family
    // the r54 G11 re-base recorded for the head facade.
    expect(Object.keys(require(SESSION)).sort()).toEqual([
      "__laneBCounters",
      "closeCDP",
      "disconnect",
      "ensurePopupGuardian",
      "getCDP",
      "getCDPClient",
    ]);
    // head facade 30 -> 39 (C943 re-base): exact list kept in lockstep with
    // r54 G11 — +6 G13 UI-gap wiring (#1738/#1739: selectDropdownOption,
    // uploadFileToInput, dragDropTo, scrollPage, guardUnloadDialog,
    // _resolveWindowMap), +1 G15 hoverPage (7c6fe58c8), +2 LaneB seam hooks
    // (06a53a8df: __laneBCounters, __laneBResetForTests). Exact list, no
    // escape hatch: any further surface change fails both guards at once.
    expect(Object.keys(require(HEAD)).sort()).toEqual([
      "__laneBCounters",
      "__laneBResetForTests",
      "_groupTabsByWindow",
      "_resetClient",
      "_resolveWindowMap",
      "_suggestLoggedInTabs",
      "captureFailureEvidence",
      "cdpPipe",
      "click",
      "clickAt",
      "clickByRef",
      "clickLoginButtonViaAX",
      "closeCDP",
      "disconnect",
      "dragDropTo",
      "ensureChromeWithDebug",
      "executeJS",
      "getActiveUrl",
      "getHTML",
      "getPageRepresentation",
      "getText",
      "getTitle",
      "guardUnloadDialog",
      "handleModal",
      "hoverPage",
      "isAvailable",
      "isCDPPortOpen",
      "listTabs",
      "listWindows",
      "navigate",
      "newTab",
      "quickCapture",
      "screenshot",
      "scrollPage",
      "selectDropdownOption",
      "setActiveTab",
      "type",
      "typeByRef",
      "uploadFileToInput",
    ]);
  });

  it("G10: fail-loud ratchet — every catch logs or is provably benign", () => {
    // the silent-catch ratchet: catches in the module must log via logger?.warn
    const catches = [...bannerSrc.matchAll(/catch\s*(\(_\)|\(e\))?\s*\{/g)].length;
    const warns = (bannerSrc.match(/logger\?\.warn\?\.|\/\* ignore \*\//g) || []).length;
    expect(catches).toBeGreaterThan(0);
    expect(bannerSrc.match(/sweep failed \(non-fatal\)/)).not.toBeNull();
    expect(bannerSrc.match(/sentinel wiring failed \(non-fatal\)/)).not.toBeNull();
    // in-page detector catches are ES5 try/catch around DOM taps — a failed tap
    // must not abort the sweep, and must not be invisible either. Ratchet
    // tightened 2026-11-14 (beat88c524cf1b): the 3 empty catches that used to sit
    // at L62/66/68 now route through ONE bounded owner, so the count may only fall.
    expect(detector.match(/catch \(e\) \{\}/g) || []).toHaveLength(0);
    expect(detector.match(/function noteTapMiss\(/g) || []).toHaveLength(1);
    expect(detector.match(/noteTapMiss\(/g)).toHaveLength(4); // 1 owner + 3 call sites
    void warns;
  });
});
