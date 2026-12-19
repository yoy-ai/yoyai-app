// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * launch57 — backlog #57 / first-run:welcome-cta-reachable (2026-11-27)
 *
 * Defect (three independent FAILs today: canonical 04:32, Grace CDP live 10:40,
 * Charles code-verified 12:38): clicking ANY welcome starter chip removes the
 * WHOLE #welcome-banner. Chain:
 *   src/renderer/js/index-inline-welcome.js  fireWelcomePrompt(text)  → sendMessage()
 *   src/renderer/js/index-tail.js:159        sendMessage() calls _hideWelcomeBanner()
 *   src/renderer/js/index-tail.js:118-121    _hideWelcomeBanner() → banner.remove()
 * One chip click and the 3 untouched starter questions + the 🚀 API-key CTA are
 * all gone with no way back — on a FRESH BED, before the user has done anything.
 *
 * Fix (minimal, no banner redesign): a chip-origin send keeps the banner mounted
 * — every CTA stays reachable; a manual typed send keeps the original full
 * dismissal. Mechanism: index-inline-welcome.js (the sanctioned welcome-behaviour
 * file, loaded AFTER index-tail.js — pinned by launch44 P3) overrides
 * window._hideWelcomeBanner with a chip-aware version. The global-scope lookup
 * inside sendMessage() resolves to the override, same last-wins mechanism
 * launch44 already used for fireWelcomePrompt.
 *
 * Behavioural tests execute the REAL markup (src/renderer/index.html), the REAL
 * index-inline-welcome.js (window.eval, same doctrine as #4669), and the REAL
 * index-tail.js _hideWelcomeBanner installed first so the override must actually
 * win. The chat pipeline is stubbed at the sendMessage() boundary — the exact
 * seam fireWelcomePrompt targets — with the call relationship the real file has
 * (sendMessage() invokes _hideWelcomeBanner() at send time, pinned structurally
 * by P1). No model turn, no network.
 *
 * Run: npx vitest run src/tests/unit/launch57-welcome-cta-reachable.test.js
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const ROOT = process.cwd();
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
// hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
// wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
// added or removed. This test's assertions against index.html were re-run green in the same
// change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const TAIL = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-tail.js"), "utf8");
const WELCOME = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-inline-welcome.js"), "utf8");

// Functions are contiguous; slice up to the next top-level declaration
// (same helper doctrine as renderer-error-path-string-shape.test.js).
function fnSource(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at === -1) return null;
  const next = src.indexOf("\nfunction ", at + 10);
  return src.slice(at, next === -1 ? src.length : next).trim();
}

/**
 * Real markup + real index-tail _hideWelcomeBanner (as loaded first in the page)
 * + the REAL welcome file evaluated in the window (as loaded second — the
 * override must win through the same load order the page uses).
 * sendMessage is stubbed at the boundary fireWelcomePrompt targets, and mirrors
 * the real call relationship: sendMessage() calls _hideWelcomeBanner() at send
 * time (index-tail.js, launch57 P1 pins that call site).
 */
function liveWelcomeBed() {
  const dom = new JSDOM(HTML, { url: "file:///renderer/index.html", runScripts: "outside-only" });
  const { window } = dom;
  const doc = window.document;

  for (const id of ["welcome-banner", "welcome-cta-api-key", "message-input", "messages"]) {
    if (!doc.getElementById(id)) throw new Error(`real markup missing #${id} — index.html changed`);
  }

  // Install the REAL index-tail definitions first (page load order: tail first).
  // Evaluated in the window itself so the top-level declaration lands on the
  // window exactly as a <script> tag would — the harness premise is the page's
  // own load order, nothing else.
  window.eval(fnSource(TAIL, "_hideWelcomeBanner"));
  if (typeof window._hideWelcomeBanner !== "function") {
    throw new Error("real index-tail _hideWelcomeBanner failed to install — harness premise broken");
  }

  // The REAL welcome file, evaluated in the window (page load order: welcome second —
  // its window bindings must win for the override to be effective at runtime).
  window.eval(WELCOME);

  // sendMessage boundary stub — mirrors the real send-time call relationship.
  const sends = [];
  // Evaluated inside the window so the _hideWelcomeBanner() reference below is a BARE
  // global reference resolving through the global object at call time — the exact
  // reference form index-tail.js's own sendMessage() uses. The override must win by
  // BINDING, not because this harness spelled the property out by hand.
  window.__launch57Sends = sends;
  window.eval(`
    window.sendMessage = function () {
      window.__launch57Sends.push(document.getElementById("message-input").value);
      _hideWelcomeBanner();
    };
  `);
  // openSettings boundary stub — the API-key CTA target (launch44 P4 owner).
  const settingsOpened = [];
  window.openSettings = (tab) => settingsOpened.push(tab);

  return { dom, window, doc, sends, settingsOpened };
}

const CHIP_SELECTOR = "#welcome-banner button:not(#welcome-cta-api-key)";

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("launch57: welcome CTAs stay reachable after a chip send", () => {
  // P1 — structural: the premise of the behavioural tests. sendMessage() must
  // still call _hideWelcomeBanner() at send time; if that call site moves, the
  // harness above must be re-pointed before trusting anything else.
  it("P1: index-tail.js sendMessage() still calls _hideWelcomeBanner() at send time", () => {
    const call = "_hideWelcomeBanner(); // Remove welcome on first manual message too";
    expect(TAIL).toContain(call);
    const sendAt = TAIL.indexOf("async function sendMessage()");
    const callAt = TAIL.indexOf(call);
    expect(sendAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(sendAt);

    // The chip-aware guard only holds while that call is SYNCHRONOUS with the click:
    // fireWelcomePrompt clears the flag in its `finally`, which runs before any await
    // resolves. If the call site ever moves past an await, the removal would happen
    // AFTER the flag is gone and the defect would quietly come back — so the ordering
    // is pinned, not just the presence of the call.
    const body = TAIL.slice(sendAt);
    const firstAwait = body.search(/\bawait\b/);
    expect(firstAwait).toBeGreaterThan(-1);
    expect(body.indexOf(call)).toBeLessThan(firstAwait);
  });

  // P2 — THE defect, behavioural: chip click dispatches AND the banner survives
  // with every remaining CTA still functional.
  it("P2: one chip click dispatches the prompt AND keeps banner + all other CTAs reachable", () => {
    const { window, doc, sends, settingsOpened } = liveWelcomeBed();
    const chips = doc.querySelectorAll(CHIP_SELECTOR);
    expect(chips.length).toBe(3); // 3 starter chips; the API-key CTA is not a chip

    // Click chip #1 through the REAL onclick attribute wiring. jsdom
    // (runScripts:"outside-only") does not compile inline attribute handlers, so
    // evaluate the attribute text in the window — the exact compilation a
    // browser performs for an inline handler on click.
    window.eval(chips[0].getAttribute("onclick"));

    // (a) the clicked prompt went through the chat pipeline entry (acceptance 1)
    expect(sends).toEqual(["What makes YOY different from other AI assistants like ChatGPT or Claude?"]);

    // (b) the banner was NOT removed (acceptance 2) — this is the RED assertion on main
    expect(doc.getElementById("welcome-banner")).not.toBeNull();

    // (c) the 2 untouched starter chips are still present AND functional
    //     (the fired chip stays mounted too — re-click is a legitimate re-send)
    const remaining = doc.querySelectorAll(CHIP_SELECTOR);
    expect(remaining.length).toBe(3);
    window.eval(remaining[1].getAttribute("onclick"));
    expect(sends[1]).toBe("How can YOY help me in my daily life and work? Give me specific examples.");
    expect(remaining[2].getAttribute("onclick")).toContain("fireWelcomePrompt");

    // (d) the API-key CTA is still present AND functional (opens key setup, never sends)
    const cta = doc.getElementById("welcome-cta-api-key");
    expect(cta).not.toBeNull();
    window.eval(cta.getAttribute("onclick"));
    expect(settingsOpened).toEqual(["api"]);
    expect(sends.length).toBe(2);
  });

  // P3 — manual typed send keeps the original full dismissal (no behaviour change
  // for the non-chip path; the override must delegate to the same removal).
  it("P3: a manual (non-chip) _hideWelcomeBanner() still removes the whole banner", () => {
    const { doc } = liveWelcomeBed();
    expect(doc.getElementById("welcome-banner")).not.toBeNull();
    doc.getElementById("message-input").value = "user typed this manually";
    // The real sendMessage() calls _hideWelcomeBanner() with no chip origin set.
    doc.defaultView._hideWelcomeBanner();
    expect(doc.getElementById("welcome-banner")).toBeNull();
  });

  // P4 — structural: the chip-aware override is bound in the sanctioned welcome
  // file (the single owner of welcome behaviour; index-tail.js is r23-frozen).
  it("P4: index-inline-welcome.js binds a chip-aware _hideWelcomeBanner override", () => {
    expect(WELCOME).toContain("function _hideWelcomeBanner");
    expect(WELCOME).toContain("window._hideWelcomeBanner = _hideWelcomeBanner");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
