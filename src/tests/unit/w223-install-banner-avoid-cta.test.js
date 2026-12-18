/**
 * w223-install-banner-avoid-cta.test.js — W223 / mission m-chatlink-rnd-20261024 / P9-3 D3-fix-1
 *
 * THE DEFECT THIS PINS (measured, not theorised)
 * ----------------------------------------------
 * W222 measured it (evidence/W222/, scripts/chat-link-rig/p9d-connect-cta-probe.js):
 *   320x568, working storage, invite in URL
 *     #cg-connect-btn      rect 428..511  fullyInViewport=true
 *     elementFromPoint     "install-banner"   tappable=FALSE
 * W223 re-measured it before and after the fix with a purpose-built probe
 * (scripts/chat-link-rig/p9d2-banner-avoid-probe.js, evidence/W223/):
 *
 *   BEFORE  SE 320x568   banner 351..482  CTA 413..496   hitTest=DIV
 *                        tappable=false   bannerCoversCta=true
 *                        tap -> dials=0, conn-screen hidden        <-- the dead end
 *   BEFORE  iPhone 390x844 banner 661..758 CTA 544..607   hitTest=cg-connect-btn
 *                        tappable=true    tap -> dials=1          <-- control OK
 *   AFTER   SE 320x568   banner 12..143 (placement=top)
 *                        hitTest=cg-connect-btn tappable=true
 *                        bannerCoversCta=false   tap -> dials=1, conn-screen visible
 *   AFTER   iPhone 390x844 placement stays "bottom" (no needless flip)
 *
 * ROOT CAUSE: the banner is `position:fixed; bottom:86px; left/right:12px` and ~145px
 * tall. On a short viewport that band lands exactly on the CTA, so the *visible*
 * connect button is not the hit-tested element. W220 (gate reachable) + W221 (banner
 * reachable under blocked storage) combined into the new dead end.
 *
 * WHAT THESE TESTS ASSERT
 *  1. TRIPWIRE (structure): the collision-avoidance hooks are actually wired —
 *     called right after the banner is inserted, on gate open, and after the gate closes.
 *  2. BEHAVIOURAL: `_w223RectsOverlap` (real text from chat.js) — overlap, clearance
 *     padding, zero-size never counts as an overlap.
 *  3. BEHAVIOURAL: `_w223BannerAvoidCta` (real text) against the measured 320x568
 *     geometry — it must flip to the top instead of leaving the CTA covered.
 *  4. BEHAVIOURAL: when even the top placement collides (absurdly short viewport),
 *     the banner DEFERS (display:none) — the way into the product always wins.
 *  5. BEHAVIOURAL: once the gate is gone, a deferred banner comes back at the bottom.
 *  6. The pointer-events split exists so the banner's own padding cannot eat a tap.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const src = fs.readFileSync(CHAT_JS, "utf8");

/** The shipped W223 block, verbatim, so the tests exercise the real code. */
function w223Source() {
  const start = src.indexOf("const _W223_CTA_ID = 'cg-connect-btn';");
  const endMarker = "let _w223ViewportWired = false;";
  const end = src.indexOf(endMarker);
  if (start < 0 || end < 0) throw new Error("W223 anchors not found in deploy/chat-web/chat.js");
  return src.slice(start, end + endMarker.length);
}

/**
 * Build a fake DOM whose geometry follows the style the code writes, exactly like a
 * real layout would: bottom placement sits low, top placement sits high, display:none
 * has no area at all.
 */
function makeEnv({ gateVisible = true, ctaRect, bottomRect, topRect }) {
  const banner = {
    style: {},
    dataset: {},
    id: "install-banner",
    getBoundingClientRect() {
      if (this.style.display === "none") {
        return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
      }
      const r = this.style.top && this.style.top !== "auto" ? topRect : bottomRect;
      return { ...r };
    },
  };
  banner.style.top = "auto";
  banner.style.bottom = "86px";
  banner.style.display = "flex";

  const cta = {
    id: "cg-connect-btn",
    getBoundingClientRect: () => ({ ...ctaRect }),
  };
  const gate = {
    id: "connect-gate",
    style: { display: gateVisible ? "flex" : "none" },
    getBoundingClientRect: () =>
      gateVisible
        ? { top: 0, bottom: 568, left: 0, right: 320, width: 320, height: 568 }
        : { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 },
  };

  const byId = { "install-banner": banner, [cta.id]: cta, [gate.id]: gate };
  const document = { getElementById: (id) => byId[id] || null };
  const window = { addEventListener: () => {} };

  const factory = new Function(
    "document",
    "window",
    w223Source() +
      "\nreturn { _w223RectsOverlap, _w223BannerAvoidCta, _w223BannerHitsCta, _w223GateVisible, _w223ApplyPlacement };",
  );
  const api = factory(document, window);
  return { api, banner, cta, gate };
}

/** Verbatim geometry measured in Chrome, 320x568 (evidence/W223/p9d2-BEFORE-fix.json). */
const MEASURED_320 = {
  ctaRect: { top: 413, bottom: 496, left: 30, right: 290, width: 260, height: 83 },
  bottomRect: { top: 351, bottom: 482, left: 12, right: 308, width: 296, height: 131 },
  topRect: { top: 12, bottom: 143, left: 12, right: 308, width: 296, height: 131 },
};

describe("W223 / D3-fix-1 — install banner must never cover #cg-connect-btn", () => {
  it("is wired: avoidance runs right after the banner is inserted", () => {
    const insertIdx = src.indexOf("document.body.appendChild(banner);");
    expect(insertIdx).toBeGreaterThan(-1);
    // the call has to live inside _showInstallBanner, after the insert, near the
    // dismiss wiring — not in some unreachable helper at the end of the file.
    const window = src.slice(insertIdx, insertIdx + 2600);
    expect(window).toContain("_w223BannerAvoidCta(banner)");
    expect(window).toContain("_w223WireViewportRecheck()");
  });

  it("is wired: gate open and gate close both re-evaluate the banner", () => {
    const gateFn = src.slice(src.indexOf("function _showConnectionGate()"), src.indexOf("let _expiryTimer = null;"));
    expect(gateFn).toContain("_w223BannerRecheck()");
    const proceedFn = src.slice(
      src.indexOf("window.connectGateProceed = function()"),
      src.indexOf("window.triggerInstall = async function()"),
    );
    expect(proceedFn).toContain("_w223BannerRecheck()");
  });

  it("keeps a pointer-events split so banner padding cannot swallow the tap", () => {
    expect(src).toContain("#install-banner{pointer-events:none}#install-banner>*{pointer-events:auto}");
    expect(src).toContain("@keyframes yoyBannerInFromTop");
  });

  it("_w223RectsOverlap: the measured 320x568 pair IS an overlap", () => {
    const { api } = makeEnv(MEASURED_320);
    expect(
      api._w223RectsOverlap(
        { top: 351, bottom: 482, left: 12, right: 308, width: 296, height: 131 },
        { top: 413, bottom: 496, left: 30, right: 290, width: 260, height: 83 },
        0,
      ),
    ).toBe(true);
  });

  it("_w223RectsOverlap: 8px clearance turns a near-miss into a collision, a real gap stays clear", () => {
    const { api } = makeEnv(MEASURED_320);
    const cta = { top: 413, bottom: 496, left: 30, right: 290, width: 260, height: 83 };
    // banner ends 5px above the CTA => no raw overlap, but inside the safety margin
    const nearMiss = { top: 277, bottom: 408, left: 12, right: 308, width: 296, height: 131 };
    expect(api._w223RectsOverlap(nearMiss, cta, 0)).toBe(false);
    expect(api._w223RectsOverlap(nearMiss, cta, 8)).toBe(true);
    // 40px of air is a real gap at any margin we use
    const clear = { top: 242, bottom: 373, left: 12, right: 308, width: 296, height: 131 };
    expect(api._w223RectsOverlap(clear, cta, 8)).toBe(false);
  });

  it("_w223RectsOverlap: zero-area or missing rects are never an overlap", () => {
    const { api } = makeEnv(MEASURED_320);
    const zero = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    expect(api._w223RectsOverlap(zero, MEASURED_320.ctaRect, 8)).toBe(false);
    expect(api._w223RectsOverlap(null, MEASURED_320.ctaRect, 8)).toBe(false);
    expect(api._w223RectsOverlap(MEASURED_320.bottomRect, null, 8)).toBe(false);
  });

  it("flips the banner to the top on the measured small-phone geometry", () => {
    const { api, banner } = makeEnv(MEASURED_320);
    expect(api._w223GateVisible).toBeTypeOf("function");
    const verdict = api._w223BannerAvoidCta(banner);
    expect(verdict).toBe("flipped-top");
    expect(banner.dataset.w223Placement).toBe("top");
    expect(banner.style.bottom).toBe("auto");
    expect(banner.style.top).toContain("safe-area-inset-top");
    expect(banner.style.display).toBe("flex");
    // and the CTA is now reachable according to the same geometry model
    expect(api._w223BannerHitsCta(banner)).toBe(false);
  });

  it("defers (never covers the CTA) when even the top placement would collide", () => {
    // A viewport so short that the banner's own band lands on the CTA in BOTH
    // placements (huge text / landscape-short). The CTA spans 100..400, the banner
    // band is 160px tall and can only sit at 12..172 (top) or 300..460 (bottom).
    const tight = {
      ctaRect: { top: 100, bottom: 400, left: 30, right: 290, width: 260, height: 300 },
      bottomRect: { top: 300, bottom: 460, left: 12, right: 308, width: 296, height: 160 },
      topRect: { top: 12, bottom: 172, left: 12, right: 308, width: 296, height: 160 },
    };
    const { api, banner } = makeEnv(tight);
    const verdict = api._w223BannerAvoidCta(banner);
    expect(verdict).toBe("deferred");
    expect(banner.style.display).toBe("none");
    expect(banner.dataset.w223Deferred).toBe("1");
  });

  it("brings a deferred banner back at the bottom once the gate is gone", () => {
    // A viewport so short that the banner's own band lands on the CTA in BOTH
    // placements (huge text / landscape-short). The CTA spans 100..400, the banner
    // band is 160px tall and can only sit at 12..172 (top) or 300..460 (bottom).
    const tight = {
      ctaRect: { top: 100, bottom: 400, left: 30, right: 290, width: 260, height: 300 },
      bottomRect: { top: 300, bottom: 460, left: 12, right: 308, width: 296, height: 160 },
      topRect: { top: 12, bottom: 172, left: 12, right: 308, width: 296, height: 160 },
    };
    const { api, banner, gate } = makeEnv(tight);
    expect(api._w223BannerAvoidCta(banner)).toBe("deferred");
    gate.style.display = "none"; // user tapped through -> connectGateProceed hides it
    expect(api._w223BannerAvoidCta(banner)).toBe("bottom-ok");
    expect(banner.style.display).toBe("flex");
    expect(banner.dataset.w223Placement).toBe("bottom");
    expect(banner.dataset.w223Deferred).toBe("0");
  });

  it("leaves the roomy 390x844 case on the bottom (no needless flip, no regression)", () => {
    const roomy = {
      ctaRect: { top: 544, bottom: 607, left: 45, right: 345, width: 300, height: 63 },
      bottomRect: { top: 661, bottom: 758, left: 12, right: 378, width: 366, height: 97 },
      topRect: { top: 12, bottom: 109, left: 12, right: 378, width: 366, height: 97 },
    };
    const { api, banner } = makeEnv(roomy);
    expect(api._w223BannerAvoidCta(banner)).toBe("bottom-ok");
    expect(banner.dataset.w223Placement).toBe("bottom");
    expect(banner.style.display).toBe("flex");
  });
});
