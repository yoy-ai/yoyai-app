// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/chatroom-init.js touched by the restart no-auto-resume policy fix (appendCrashedTurnNotice wording: DO NOT re-run / do NOT ask, one-shot per taskId marker + dedupe; recoverCrashedTurn warn wording) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// chatlink-off-for-launch — Boss directive 2026-12-07 22:18
//
// Chat Link (QR pairing → phone web app) is NOT ready for launch. Until it is:
//   G1  the backend flag is OFF           (chatroom-init.js — the relay channel
//                                         "yoy-link" must never be registered)
//   G2  the whole UI block is hidden      (#yoy-link-hidden-wrapper carries the
//                                         HTML `hidden` attribute — not a CSS class,
//                                         not a style string, the real attribute)
//   G3  the wrapper still closes properly (hidden ≠ deleted: everything inside is
//                                         intact so re-enabling is a one-line flip)
//   G4  no second entry point             (no visible phone/chat-link button
//                                         outside the wrapper)
//   G5  the tab keeps its shipped name   (Boss 2026-12-08, option B — the tab stays
//                                         "AnyWhere" in every pack; no renamed label
//                                         exists, so no pack carries tab_messaging_apps)
//   G6  the hero card is hidden too        (the card above the wrapper sold phone
//                                         chat + QR pairing — that promise is now
//                                         false; hidden, not deleted)
//   G7  Telegram is the first card on the tab (Boss: "主推薦 Telegram")
//   G8  the Channels tab itself still exists (Telegram + the other messaging
//                                         apps live in it — G2/G6 must not take
//                                         them down)
//   G9  what the user still sees is on-message (every remaining visible i18n
//                                         string on the tab is free of Chat Link
//                                         / phone-pairing talk. NOTE: the personal
//                                         WeChat card has its OWN QR login — that is
//                                         a messaging app's legitimate flow, not
//                                         Chat Link, and is allowed by name.)
//
// Re-enabling later: flip the flag in chatroom-init.js, remove `hidden` from
// #yoy-link-hidden-wrapper and the hero card, delete this file. (The tab button
// never left tab_anywhere — option B.)
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(REPO, "src/renderer/index.html"), "utf8");
const INIT = fs.readFileSync(path.join(REPO, "src/chatroom-init.js"), "utf8");
const PACKDIR = path.join(REPO, "src/renderer/i18n/packs");

// The packs are data-only IIFes with NO module.exports: they assign
// G.TRANSLATIONS[lang] = {...} on the global they see (window in the renderer).
// So a pack is loaded by evaluating it in a sandbox whose global carries an
// empty TRANSLATIONS object — NOT by require()ing it.
function loadPack(lang) {
  const src = fs.readFileSync(path.join(PACKDIR, lang + ".js"), "utf8");
  const sandbox = { TRANSLATIONS: {}, console };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox);
  return sandbox.TRANSLATIONS[lang];
}
const EN = loadPack("en");
const LANGS = fs
  .readdirSync(PACKDIR)
  .filter((f) => f.endsWith(".js"))
  .map((f) => f.replace(/\.js$/, ""));

// ---- helpers ---------------------------------------------------------------
function openTag(id) {
  const i = HTML.indexOf('id="' + id + '"');
  if (i < 0) return null;
  const start = HTML.lastIndexOf("<", i);
  const end = HTML.indexOf(">", i);
  return { text: HTML.slice(start, end + 1), pos: start };
}

function hasAttr(tagText, name) {
  // matches ` hidden` / `hidden=""` / `hidden` — never an attribute that merely
  // STARTS with the same letters (e.g. data-hidden-x).
  return new RegExp("(^|\\s)" + name + "(\\s|=|/?>$)", "m").test(tagText);
}

const HERO_MARKER_END = "<!-- end AnyWhere intro -->";
const WRAPPER_MARKER_END = "</div><!-- /yoy-link-hidden-wrapper -->";

const HERO = (() => {
  const start = HTML.indexOf("<!-- ── AnyWhere intro ── -->");
  const end = HTML.indexOf(HERO_MARKER_END, start);
  if (start < 0 || end < 0) return null;
  return { start, end: end + HERO_MARKER_END.length, text: HTML.slice(start, end) };
})();

const WRAPPER = (() => {
  const tag = openTag("yoy-link-hidden-wrapper");
  if (!tag) return null;
  const end = HTML.indexOf(WRAPPER_MARKER_END, tag.pos);
  if (end < 0) return null;
  return { start: tag.pos, end: end + WRAPPER_MARKER_END.length };
})();

const TAB = (() => {
  const start = HTML.indexOf('id="content-channels"');
  const end = HTML.indexOf('id="content-', start + 10);
  return { start, end, text: HTML.slice(start, end) };
})();

// the part of the Channels tab a user can actually see once G2 + G6 are applied
function visibleTab() {
  let t = TAB.text;
  if (HERO) t = t.replace(HTML.slice(HERO.start, HERO.end), "<!--HERO-->");
  if (WRAPPER) t = t.replace(HTML.slice(WRAPPER.start, WRAPPER.end), "<!--WRAPPER-->");
  return t;
}

const OFF_MESSAGE = /chat[ -]?link|yoy link/i;
const PAIRING_TALK =
  /point your (phone )?camera|from your phone|on your phone|without opening the desktop|qr code with your phone|scan once|save to your home screen/i;
// the personal-WeChat card runs its OWN QR login — a messaging app's flow, allowed by name
const ALLOWED_KEYS = new Set([
  "any_scan_qr_to_login",
  "any_scan_with_wechat_to_autofill_your_acco",
  "any_waiting_for_scan",
]);

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("Chat Link is OFF for launch (Boss directive 2026-12-07)", () => {
  test("G1: backend — the yoy-link flag in chatroom-init.js is false", () => {
    const m = INIT.match(/const YOY_LINK_ENABLED\s*=\s*(true|false)\s*;/);
    expect(m, "YOY_LINK_ENABLED declaration not found in chatroom-init.js").not.toBeNull();
    expect(m[1]).toBe("false");
  });

  test("G2: UI — #yoy-link-hidden-wrapper carries the HTML hidden attribute", () => {
    const tag = openTag("yoy-link-hidden-wrapper");
    expect(tag, "#yoy-link-hidden-wrapper not found in index.html").not.toBeNull();
    expect(hasAttr(tag.text, "hidden")).toBe(true);
  });

  test("G3: hidden, not deleted — QR, device list and settings panel are all still inside the wrapper", () => {
    expect(WRAPPER, "wrapper open/close pair not found").not.toBeNull();
    for (const id of [
      "yoy-link-qr",
      "yoy-add-panel",
      "yoy-devices-container",
      "yoy-link-settings-panel",
      "yoy-chat-link",
    ]) {
      const p = HTML.indexOf('id="' + id + '"');
      expect(p, "#" + id + " missing from index.html").toBeGreaterThan(-1);
      expect(p > WRAPPER.start && p < WRAPPER.end, "#" + id + " is outside the wrapper").toBe(true);
    }
    expect(HTML.match(/id="yoy-link-qr"/g).length).toBe(1);
  });

  test("G4: no second entry point — no phone/chat-link control outside the wrapper", () => {
    expect(WRAPPER).not.toBeNull();
    const outside = HTML.slice(0, WRAPPER.start) + HTML.slice(WRAPPER.end);
    for (const id of ["phone-chat-btn", "phone-dot-circle", "phone-dot-label"]) {
      expect(outside.includes('id="' + id + '"'), "#" + id + " exists outside the wrapper").toBe(false);
    }
    const re = /onclick="([A-Za-z_$][\w$]*(?:YOYLink|YOYDevice|ChatLinkDevice|AddDevicePanel|YOYInvites)[\w$]*)\(/g;
    let m;
    let found = 0;
    while ((m = re.exec(HTML)) !== null) {
      found++;
      const inside = m.index > WRAPPER.start && m.index < WRAPPER.end;
      expect(inside, m[1] + "() button is outside the wrapper").toBe(true);
    }
    expect(found, "Chat Link onclick handlers should still exist (hidden, not deleted)").toBeGreaterThan(4);
  });

  test("G5: the tab keeps its shipped name — the button is the original tab_anywhere / AnyWhere, in EN and every pack", () => {
    expect(typeof EN, "en pack did not load (TRANSLATIONS.en missing)").toBe("object");
    const btn = HTML.match(/<button[^>]*showTab\('channels'\)[^>]*>([\s\S]*?)<\/button>/);
    expect(btn, "Channels tab button not found").not.toBeNull();
    expect(btn[0]).toContain('data-i18n="tab_anywhere"');
    expect(btn[0]).not.toContain("tab_messaging_apps");
    expect(btn[1].trim()).toBe("AnyWhere");

    const en = EN.tab_anywhere;
    expect(typeof en, "tab_anywhere missing from en.js").toBe("string");
    expect(en.length).toBeGreaterThan(3);

    expect(LANGS.length, "expected 23 locale packs").toBe(23);
    const bad = [];
    for (const lang of LANGS) {
      const T = loadPack(lang);
      // loadPack(lang) already returns TRANSLATIONS[lang] itself — do not index twice
      const v = T ? T.tab_anywhere : undefined;
      if (typeof v !== "string") {
        bad.push(lang + ": no tab_anywhere (R17-GUARD-2 parity)");
        continue;
      }
      if (v.trim().length <= 2) bad.push(lang + ": tab_anywhere is blank");
      if (v.includes("tab_anywhere")) bad.push(lang + ": echoes the raw key");
      if (T.tab_messaging_apps !== undefined) bad.push(lang + ": carries a leftover tab_messaging_apps label");
    }
    expect(bad, "tab label problems across packs:\n  " + bad.join("\n  ")).toEqual([]);
  });

  test("G6: the hero card that sold phone chat / QR pairing is hidden", () => {
    expect(HERO, "hero intro block not found").not.toBeNull();
    // the first element after the intro marker is the hero card
    const open = HERO.text.indexOf("<div");
    const tagEnd = HERO.text.indexOf(">", open);
    const tag = HERO.text.slice(open, tagEnd + 1);
    expect(hasAttr(tag, "hidden")).toBe(true);
    // hidden, not deleted: its content is intact
    expect(HERO.text.match(/data-i18n="/g).length).toBeGreaterThanOrEqual(8);
  });

  test("G7: Telegram is the first messaging card on the tab", () => {
    const tg = TAB.text.search(/<!--\s*1\.\s*TELEGRAM\s*-->/i);
    expect(tg, "TELEGRAM section marker not found").toBeGreaterThan(-1);
    expect(TAB.text.slice(0, tg).match(/<!--\s*\d+\.\s*[A-Z]/)).toBeNull();
  });

  test("G8: the Channels tab still exists and still carries Telegram + the other apps", () => {
    expect(HTML.includes('id="content-channels"')).toBe(true);
    expect(HTML.includes("showTab('channels')")).toBe(true);
    for (const marker of ["TELEGRAM", "WHATSAPP", "DISCORD", "SLACK", "LINE"]) {
      expect(TAB.text.includes(". " + marker + " -->"), marker + " card missing").toBe(true);
    }
    expect(WRAPPER).not.toBeNull();
    expect(WRAPPER.end).toBeLessThan(HTML.indexOf("<!-- Messaging Apps Section -->"));
    // order: hero → chat-link wrapper → messaging apps (the two hidden blocks are adjacent at the top)
    expect(HERO.end).toBeLessThanOrEqual(WRAPPER.start);
  });

  test("G9: everything the user can still see on the tab is free of Chat Link / phone-pairing talk", () => {
    const vis = visibleTab();
    // sanity: the two hidden blocks were actually removed from the visible remainder
    expect(vis).toContain("<!--HERO-->");
    expect(vis).toContain("<!--WRAPPER-->");
    expect(vis.length).toBeGreaterThan(5000);
    expect(vis).toContain("TELEGRAM");
    expect(vis).not.toContain('id="yoy-link-qr"');
    expect(vis).not.toContain("toggleYOYLinkSettings");
    expect(vis).not.toContain("any_talk_to_yoy_anywhere_you_already_chat");

    const keys = Array.from(vis.matchAll(/data-i18n="([^"]+)"/g)).map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(20);
    const offenders = [];
    for (const k of keys) {
      if (ALLOWED_KEYS.has(k)) continue;
      const v = EN[k];
      if (typeof v !== "string") continue; // missing-key parity is R17's job, not this guard's
      const s = v.replace(/<[^>]+>/g, " ").toLowerCase();
      if (OFF_MESSAGE.test(s) || PAIRING_TALK.test(s)) offenders.push(k + " → " + v.slice(0, 90));
    }
    expect(offenders, "visible copy still references Chat Link / phone pairing:\n  " + offenders.join("\n  ")).toEqual(
      [],
    );

    // hardcoded (non-i18n) English text in the visible remainder — comments stripped first
    const textOnly = vis
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x?[0-9a-f]+;/gi, " ")
      .replace(/\s+/g, " ");
    expect(textOnly).not.toMatch(OFF_MESSAGE);
    expect(textOnly).not.toMatch(/point your (phone )?camera|qr code with your phone/i);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20b] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] pinned source touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Anywhere-tab intro card (launch-visible explanation + Telegram Recommended badge) and the six new any_intro_* / any_recommended i18n keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
