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
 * T2-BS (part 2) — the Team panel renderer: wiring, safety, and jsdom behaviour.
 *
 * The IPC side (t2bs-team-ipc.test.js) proves list-support-agents can never leave
 * a blank panel. This file proves the renderer keeps that promise: empty state
 * instead of a throw on every failure path (no bridge, rejected invoke, missing
 * root), read-only by construction, and polling armed only while visible.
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
      `<!doctype html><html><head></head><body><div id="content-team" class="tab-content${opts.active ? " active" : ""}"></div></body></html>`,
      { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true },
    );
    const w = dom.window;
    w.t = (k, fb) => fb; // production fallback path when i18n is absent
    w.__i18nApply = null; // ensure the re-apply hook's absence is exercised too
    let intervals = 0;
    w.setInterval = () => {
      intervals++;
      return 1;
    };
    w.clearInterval = () => {};
    w.__intervals = () => intervals;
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

describe("t2bs team-panel wiring", () => {
  test("index.html: script tag, tab button, and content section all exist", () => {
    expect(HTML).toMatch(/<script defer src="js\/team-panel\.js">/);
    expect(HTML).toMatch(/showTab\('team'\)/);
    expect(HTML).toMatch(/data-tab="team"/);
    expect(HTML).toMatch(/id="content-team"/);
  });

  test("i18n: tab_team and team_empty keys exist in en and zh-TW", () => {
    expect(EN).toMatch(/tab_team:\s*"Team"/);
    expect(EN).toMatch(/team_empty:\s*"No support agents yet"/);
    expect(ZH).toMatch(/tab_team:\s*"團隊"/);
    expect(ZH).toMatch(/team_empty:\s*"未有支援 agent"/);
    // RE-ANCHOR (2026-12-05, PR #4951): en.js / zh-TW.js were rewritten in place
    // by the Account-tab copy pass. Pins above still hold; pin one rewritten key
    // per pack so blank or regressed copy is caught here.
    expect(EN).toContain(
      'acc_updates_check_daily_at_230am_installs_: "Checks for updates daily at 2:30am · installs on restart"',
    );
    expect(ZH).toContain('acc_we_sent_a_verification_link_to: "我們已將驗證連結寄到"');
    // RE-ANCHOR (2026-12-06, PR #4962 + follow-up): zh-TW.js was rewritten again to
    // purge written-Cantonese residue (zh-TW is Traditional Chinese, not Cantonese).
    // Pin the corrected values so the contamination cannot silently return.
    expect(ZH).toContain('per_this_overrides_mode_formality_and_all_: "這會覆寫上方的模式、語氣及所有其他設定。"');
    expect(ZH).toContain('any_this_qr_is_shown: "⚠️ 顯示這個 QR code"');
    expect(ZH).toContain('rt_youre_all_set: "一切就緒！"');
  });

  test("the panel is read-only: no writes, no lease, no process control", () => {
    expect(PANEL_SRC).toMatch(/invoke\("list-support-agents"\)/);
    for (const banned of ["writeFileSync", "mkdirSync", "issueLease", "spawn(", "saveConfig", "ipcRenderer.send"]) {
      expect(PANEL_SRC).not.toMatch(new RegExp(banned.replace(/[()]/g, "\\$&")));
    }
  });

  test("polling is visibility-gated and disarmable", () => {
    expect(PANEL_SRC).toMatch(/visibilitychange/);
    expect(PANEL_SRC).toMatch(/document\.visibilityState/);
    expect(PANEL_SRC).toMatch(/clearInterval/); // hidden → STOP polling
    expect(PANEL_SRC).toMatch(/MutationObserver/); // tab opened later still arms
    expect(PANEL_SRC).toMatch(/5000/); // 5s cadence per spec
  });
});

describe("t2bs team-panel behaviour (jsdom)", () => {
  test("empty team renders the empty state, never blank; no throw without i18n apply hook", async () => {
    const { w, root } = await makeDom();
    w.eval(PANEL_SRC);
    await tick(50);
    expect(w.document.getElementById("content-team")).toBe(root);
    expect(root.textContent).toContain("未有支援 agent");
  });

  test("no bridge → unavailable state (not a throw, not a fake empty team)", async () => {
    const { w, root } = await makeDom({ invoke: null });
    w.eval(PANEL_SRC);
    await tick(50);
    expect(root.textContent).toContain("Team status unavailable");
  });

  test("rejected invoke → empty state, no unhandled rejection", async () => {
    const { w, root } = await makeDom({ invoke: () => Promise.reject(new Error("boom")) });
    w.eval(PANEL_SRC);
    await tick(50);
    expect(root.textContent).toContain("Team status unavailable");
  });

  test("collapsed view: one summary line + one row per worker with what/elapsed", async () => {
    const team = {
      agents: [
        {
          id: "w1",
          state: "working",
          openTasks: [
            {
              key: "k1",
              objective: "清債 sweep",
              claimedAt: new Date(Date.now() - 65000).toISOString(),
              readOnly: false,
            },
          ],
          lastResult: {
            key: "r0",
            state: "done",
            summary: "merged 3 PRs",
            at: new Date(Date.now() - 3600000).toISOString(),
          },
        },
      ],
      counts: { total: 1, working: 1, idle: 0, unknown: 0, openTasks: 1 },
    };
    const { w, root } = await makeDom({ invoke: () => Promise.resolve(team) });
    w.eval(PANEL_SRC);
    await tick(50);
    expect(root.textContent).toContain("🤝 1 working now");
    const row = root.querySelector(".tp-row");
    expect(row).toBeTruthy();
    expect(row.className).not.toContain("tp-detail");
    expect(root.textContent).toContain("w1");
    expect(root.textContent).toContain("清債 sweep");
    expect(root.textContent).toContain("1m");
    expect(root.querySelector(".tp-detail")).toBeNull(); // collapsed by default
  });

  test("click a row → expanded: task start, leased paths, last result summary", async () => {
    const team = {
      agents: [
        {
          id: "w2",
          state: "working",
          openTasks: [{ key: "k9", objective: "port panel", claimedAt: new Date().toISOString(), readOnly: true }],
          lastResult: { key: "r1", state: "done", summary: "gate PASS", at: new Date().toISOString() },
        },
      ],
      counts: { total: 1, working: 1, idle: 0, unknown: 0, openTasks: 1 },
    };
    const { w, root } = await makeDom({ invoke: () => Promise.resolve(team) });
    w.eval(PANEL_SRC);
    await tick(50);
    root.querySelector(".tp-row").click();
    const detail = root.querySelector(".tp-detail");
    expect(detail).toBeTruthy();
    expect(detail.textContent).toContain("k9");
    expect(detail.textContent).toContain("read-only");
    expect(detail.textContent).toContain("Last result");
    expect(detail.textContent).toContain("gate PASS");
  });

  test("polling: disarmed while tab inactive, arms when the tab becomes active", async () => {
    let calls = 0;
    const { w, root } = await makeDom({
      invoke: () => {
        calls++;
        return Promise.resolve({
          agents: [],
          counts: { total: 0, working: 0, idle: 0, unknown: 0, openTasks: 0 },
          registry: null,
        });
      },
    });
    w.eval(PANEL_SRC);
    await tick(50);
    expect(calls).toBe(1); // initial refresh only
    expect(w.__intervals()).toBe(0); // tab inactive → NO timer

    root.classList.add("active"); // user opens the Team tab
    await tick(50); // MutationObserver fires async
    expect(w.__intervals()).toBe(1); // timer armed exactly once

    root.classList.remove("active"); // user leaves the tab
    await tick(50);
    expect(w.__intervals()).toBe(1); // no double-arm; clearInterval path exercised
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
