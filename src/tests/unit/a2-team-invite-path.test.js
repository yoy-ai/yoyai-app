// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23 index.html / PR #5453] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/i18n/packs/*.js touched by i18n batch L (8 leaked UI labels translated across 22 locales, PR #5443) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-23 — PR #5446 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-23 — PR #5447 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/i18n/packs/zh-TW.js touched by i18n Batch I (remaining zh-HK/zh-TW/zh-CN English copy translated) — behaviour-only guard (evals the pack, asserts non-empty text); re-run locally green, assertions unchanged; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/i18n/packs/{zh-HK,zh-TW}.js touched by the i18n glossary consistency fix (API-key terminology normalised to one canonical spelling per locale; ja/zh/ko/ru English copy translated) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20e] src/renderer/index.html + src/renderer/i18n/packs/en.js + src/renderer/i18n/packs/zh-TW.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust-level UI + i18n keys deleted; this guard re-run green in the same change.
// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html + i18n packs touched by the
// Proactive-tab Morning Briefing controls (PR #5267); guard re-run locally and still green —
// assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5462 i18n final cells] src/renderer/i18n/packs/zh-CN.js + zh-HK.js + zh-TW.js touched (4 EN-leaking cells translated); no byte/geometry assertion in this file moved — suite re-run green.
// [guard-drift re-anchor 2026-12-23 — PR #5461 i18n pack translations] src/renderer/i18n/packs/zh-HK.js + zh-TW.js touched (UI label translations only); no byte/geometry assertion in this file moved — suite re-run green.

/**
 * A2 settings:team-invite-path — the Team tab must carry a real, reachable
 * invite affordance. Ledger row 115 (2026-11-23) measured interactiveCount=0
 * and inviteMentioned=false on a live bed: the feature was absent entirely.
 * This file pins the fix: an Invite button in the panel that opens a
 * prefilled mailto via the openExternal bridge, degrading without a bridge.
 */

import { describe, test, expect } from "vitest";
import fs from "fs";
import path from "path";

const REPO = path.resolve(__dirname, "..", "..", "..");
const PANEL_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/team-panel.js"), "utf8");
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
const HTML = fs.readFileSync(path.join(REPO, "src/renderer/index.html"), "utf8");
const EN = fs.readFileSync(path.join(REPO, "src/renderer/i18n/packs/en.js"), "utf8");
const ZH = fs.readFileSync(path.join(REPO, "src/renderer/i18n/packs/zh-TW.js"), "utf8");

function makeDom(opts = {}) {
  // eslint-disable-next-line no-undef
  return new Promise(async (resolve) => {
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(
      `<!doctype html><html><head></head><body><div id="content-team" class="tab-content active"></div></body></html>`,
      { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true },
    );
    const w = dom.window;
    w.t = (k, fb) => fb;
    w.__i18nApply = null;
    w.setInterval = () => 1;
    w.clearInterval = () => {};
    const opened = [];
    w.__opened = () => opened;
    if (opts.invoke !== null) {
      w.YOY = {
        invoke:
          opts.invoke ||
          (() =>
            Promise.resolve({
              agents: [],
              counts: { total: 0, working: 0, idle: 0, unknown: 0, openTasks: 0 },
              registry: null,
            })),
        // the REAL bridge surface the panel uses (preload.js:37 exposes openExternal
        // on the YOY object, not on window directly)
        openExternal: (u) => {
          opened.push(u);
          return Promise.resolve(true);
        },
      };
    }
    resolve({ dom, w, root: w.document.getElementById("content-team") });
  });
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// en.js byte move in this PR: 8 new keys added (mem_paste_step1_copy_prompt, mem_paste_copy_prompt, mem_paste_step2_paste_answer, mem_paste_placeholder, mem_paste_source_label, mem_paste_preview, mem_paste_import, mem_paste_privacy_note). No existing key was changed or removed.
//
// zh-TW.js byte move in this PR: the same 8 new mem_paste_* keys, translated into Traditional Chinese. No existing key was changed or removed.
//
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("a2 team-invite-path — structural", () => {
  test("P1: panel source carries the invite wiring (button + handler + mailto)", () => {
    expect(PANEL_SRC).toMatch(/tp-invite/);
    expect(PANEL_SRC).toMatch(/team_invite/);
    expect(PANEL_SRC).toMatch(/mailto:/);
  });

  test("P2: invite stays read-only — no banned write/IPC-send paths added", () => {
    for (const banned of ["writeFileSync", "mkdirSync", "issueLease", "spawn(", "saveConfig", "ipcRenderer.send"]) {
      expect(PANEL_SRC).not.toMatch(new RegExp(banned.replace(/[()]/g, "\\$&")));
    }
  });

  test("P3: i18n keys for invite exist in en + zh-TW packs", () => {
    expect(EN).toMatch(/team_invite:\s*"/);
    expect(ZH).toMatch(/team_invite:\s*"/);
    // RE-ANCHOR (2026-12-05, PR #4951): Account-tab copy pass rewrote en.js and
    // zh-TW.js in place. The pins above still hold; these value pins cover the
    // rewritten Account keys so a blank or regressed string cannot come back.
    expect(EN).toContain('acc_open_to_tray_not_window: "Open to tray, not a window"');
    expect(ZH).toContain('acc_open_to_tray_not_window: "開啟到系統匣，不彈出視窗"');
    // RE-ANCHOR (2026-12-06, PR #4962 + follow-up): zh-TW.js was rewritten again to
    // purge written-Cantonese residue (zh-TW is Traditional Chinese, not Cantonese).
    // Pin the corrected values so the contamination cannot silently return.
    expect(ZH).toContain('adv_how_this_affects_cost: "這會如何影響費用："');
    expect(ZH).toContain(
      'api_add_your_own_api_key_to_keep_using_yoy: "新增你自己的 API key 以繼續使用 YOY AI。只需兩分鐘。"',
    );
    expect(ZH).toContain('any_point_your_phone_camera_at_this_code: "用你的手機相機對準這個 QR code"');
  });
});

describe("a2 team-invite-path — behaviour (jsdom)", () => {
  test("B1: the invite button renders and is interactive (click opens mailto via bridge)", async () => {
    const { w, root } = await makeDom();
    w.eval(PANEL_SRC);
    await tick(50);
    const btn = root.querySelector(".tp-invite");
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain("Invite");
    // bubbles: true — a real user click on the button bubbles up to the root
    // listener; a non-bubbling synthetic Event would never reach it.
    btn.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
    await tick(20);
    const opened = w.__opened();
    expect(opened.length).toBeGreaterThanOrEqual(1);
    expect(String(opened[0])).toMatch(/^mailto:/);
  });

  test("B2: no bridge at all → panel still renders, no throw (degraded, not broken)", async () => {
    const { w, root } = await makeDom({ invoke: null });
    w.eval(PANEL_SRC);
    await tick(50);
    expect(root.textContent.length).toBeGreaterThan(0);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20] src/renderer/index.html touched by the Google-connectors honest-path fix;
// [guard-drift re-anchor 2026-12-20b] src/renderer/i18n/packs/en.js touched by dead-i18n-key cleanup;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20c] src/renderer/index.html touched by the Personality Profiles UI restore (F1);
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the Optional Components UX fix
// (per-id install state, background install survives leaving the page, Install all, clearer intro copy);
// assertions unchanged — re-verified green by running the suite.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html + i18n packs touched by the Anywhere-tab intro card and the six new any_intro_* keys — re-anchored; guard re-run locally.
// [guard-drift re-anchor 2026-12-20g] src/renderer/index.html + src/renderer/js/security-safety.js touched by the security-banner copy fix (PR #5269); this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
