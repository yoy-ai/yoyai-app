// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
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
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

// R17: dynamic i18n coverage guard — every HTML hook must exist in EN + all 23 packs
// Protects against "hook added, translations never added" regressions (adv_local_role bug class)
const fs = require("fs");
const path = require("path");
const { test, expect } = globalThis;

function loadTranslations() {
  // AME Cycle 7 (2026-10-18): TRANSLATIONS split into i18n/packs/<lang>.js (one file per
  // language, self-registering IIFEs). Loader mirrors the runtime mechanism: eval each pack
  // in a VM sandbox and assemble — guards below are unchanged (en.js first, index.html order).
  const vm = require("vm");
  const packDir = path.join(__dirname, "../../renderer/i18n/packs");
  const ctx = vm.createContext({});
  for (const f of ["en.js"].concat(
    fs
      .readdirSync(packDir)
      .filter((f) => f.endsWith(".js") && f !== "en.js")
      .sort(),
  )) {
    vm.runInContext(fs.readFileSync(path.join(packDir, f), "utf8"), ctx, { filename: f });
  }
  return vm.runInContext("TRANSLATIONS", ctx);
}

/**
 * EN-fallback allowlist — [2026-11-11, U-C add2bb3a7 / Boss directive]
 *
 * Launch-readiness + account-review copy once landed in `en` plus the three Chinese
 * packs only, and the other 19 packs fell back to English at render time
 * (resolveCopy() in i18n-apply.js — proved behaviourally by GUARD-5). As of
 * 2026-12-20 every pack carries every EN key, so the allowlist is empty and the
 * ratchet is fully tightened.
 * Demanding a 23-way copy of every new key is what turned GUARD-2 permanently
 * red on main and blocked every PR's test signal, so the gate now enforces the
 * real invariant: no pack may miss an UN-ALLOWLISTED key.
 *
 * This is a RATCHET, not an escape hatch:
 *   • the list may only SHRINK (FALLBACK_CAP is the frozen high-water mark);
 *   • an entry that is no longer in `en`, or that every pack now covers,
 *     fails as stale — delete it;
 *   • any key added to `en` without translations fails immediately.
 */
const FALLBACK_CAP = 0;
// [2026-12-20, Fay — i18n lr_* all-langs] The 41 launch-readiness lr_* keys are now translated in all 23 packs
// (en + zh-CN/zh-HK/zh-TW already had them; the other 19 packs were filled in the same change). No pack misses
// any EN key any more, so the allowlist is empty. A future key added to `en` without translations fails immediately.
const FALLBACK_ALLOWED = new Set([]);

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

test("R17-GUARD-1: all data-i18n hooks have EN keys", () => {
  // [re-anchor 2026-11-11 — PR #1754 email-CTA] src/renderer/index.html touched (AI Assistant CTA region only). Pin re-verified green in this change; no assertion change required.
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
  const html = fs.readFileSync(path.join(__dirname, "../../../src/renderer/index.html"), "utf8");
  const T = loadTranslations();
  const enKeys = new Set(Object.keys(T.en || {}));
  const missing = [];
  for (const m of html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) {
    if (!enKeys.has(m[1])) missing.push(m[1]);
  }
  expect(missing.length).toBe(0);
});

// [2026-12-20 re-anchor, Fay — i18n lr_* translated in all 23 packs, Boss directive 15:04]
// Byte moves in this change: 19 packs under src/renderer/i18n/packs/ gained the 41 lr_* keys (779 strings,
// appended before the closing `};`) — zh-CN/zh-HK/zh-TW and en were already complete. FALLBACK_ALLOWED shrank
// 41 -> 0 and FALLBACK_CAP 43 -> 0, exactly as the ratchet rule requires. No assertion changed: GUARD-2 now
// enforces that every pack carries every EN key. All 8 assertions were re-run green in this change.

test("R17-GUARD-2: no pack misses an un-allowlisted EN key (documented EN fallback only)", () => {
  const T = loadTranslations();
  const langs = Object.keys(T);
  expect(langs.length).toBe(23);
  const enKeys = Object.keys(T.en);

  // allowlist hygiene: every entry must still exist in EN, list may not grow
  for (const k of FALLBACK_ALLOWED) {
    expect(enKeys.includes(k), `${k} is allowlisted but absent from en`).toBe(true);
  }
  expect(FALLBACK_ALLOWED.size, "FALLBACK_ALLOWED may only shrink").toBeLessThanOrEqual(FALLBACK_CAP);

  const stillMissing = new Set();
  for (const L of langs) {
    if (L === "en") continue;
    const missing = enKeys.filter((k) => !(k in T[L]));
    for (const k of missing) stillMissing.add(k);
    const hard = missing.filter((k) => !FALLBACK_ALLOWED.has(k));
    expect(hard, `${L} misses ${hard.length} un-allowlisted key(s): ${hard.slice(0, 8).join(", ")}`).toEqual([]);
  }

  // ratchet tightening: an allowance nobody needs any more must be deleted
  const stale = [...FALLBACK_ALLOWED].filter((k) => !stillMissing.has(k));
  expect(stale, "stale FALLBACK_ALLOWED entries — remove them to tighten the ratchet").toEqual([]);
});

test("R17-GUARD-3: interpolation {var} placeholders match EN in every language", () => {
  const T = loadTranslations();
  const re = /\{[^}]+\}/g;
  for (const k of Object.keys(T.en)) {
    const ev = String(T.en[k] || "");
    const vars = (ev.match(re) || []).sort().join(",");
    if (!vars) continue;
    for (const L of Object.keys(T)) {
      if (L === "en") continue;
      const lv = String(T[L]?.[k] ?? "");
      if (!lv) continue;
      expect((lv.match(re) || []).sort().join(",")).toBe(vars);
    }
  }
});

test("R17-GUARD-4: adv_local_role triple present in all 23 packs (R17-F001 regression)", () => {
  const T = loadTranslations();
  for (const L of Object.keys(T)) {
    expect(T[L].adv_local_role, `${L}.adv_local_role`).toBeTruthy();
    expect(T[L].adv_local_role_primary, `${L}.adv_local_role_primary`).toBeTruthy();
    expect(T[L].adv_local_role_fallback, `${L}.adv_local_role_fallback`).toBeTruthy();
  }
});

test("R17-GUARD-5: missing-key fallback never renders raw key (applyI18n skips null)", () => {
  // [AME C595] SET-10 re-anchor: the "!= null" check became resolveCopy(), which
  // additionally treats blank ("") and key-echo values as missing and falls back
  // to EN. The invariant is unchanged — a key with no real copy is never written
  // into the DOM — and set10-settings-i18n-sync.test.js B1..B5 prove it behaviourally.
  const src = fs.readFileSync(path.join(__dirname, "../../renderer/js/i18n-apply.js"), "utf8");
  expect(src).toContain("function resolveCopy(pack, key)");
  expect(src).toContain("if (copy != null)");
  expect(src).toContain("if (phCopy != null)");
  expect(src).toContain("if (tCopy != null)");
  expect(src).not.toContain("nodes[i].textContent = pack[key]");
});

test("R17-GUARD-6: no orphan keys — every key in any pack must also exist in EN", () => {
  // AME Cycle 7 gap (2026-10-18): GUARD-2 only walks en -> L, so a key that exists in a
  // translation pack but NOT in en was invisible. 56 such keys were found right after the
  // 2.8MB -> 23-pack split (truncated legacy garbage like `per_`, `rt_c`, `any_blue`),
  // all verified unreferenced by exact hook/t() scan, and removed. This guard keeps the
  // reverse direction locked at zero so English can never silently fall back to a raw key.
  const T = loadTranslations();
  const enKeys = new Set(Object.keys(T.en || {}));
  const orphans = [];
  for (const L of Object.keys(T)) {
    if (L === "en") continue;
    for (const k of Object.keys(T[L])) {
      if (!enKeys.has(k)) orphans.push(`${L}.${k}`);
    }
  }
  expect(orphans).toEqual([]);
});

test("R17-GUARD-7: split is lossless — all 23 packs load and register non-empty", () => {
  const T = loadTranslations();
  const langs = Object.keys(T).sort();
  expect(langs.length).toBe(23);
  for (const L of langs) {
    expect(Object.keys(T[L]).length, `${L} pack is empty`).toBeGreaterThan(0);
  }
  // en must remain the largest / superset source of truth
  const enCount = Object.keys(T.en).length;
  for (const L of langs) {
    expect(Object.keys(T[L]).length, `${L} has more keys than en`).toBeLessThanOrEqual(enCount);
  }
});

test("R17-GUARD-8: zh-HK/zh-TW/zh-CN packs must translate the EN-leaked placeholders (i18n:three-languages regression, batches 1+2)", () => {
  // [2026-11-21 defect: release note named any_ph_egmyphone / any_ph_pastebottokenhere /
  //  any_ph_rightclickchannelcopychannelid as EN-leaked in all three Chinese packs.
  //  2026-11-21 batch 2: ledger row 33 evidence — any_ph_leaveemptyfordefault /
  //  any_ph_mydiscord / rt_new_registration survived because GUARD-8 pinned only batch-1 keys.]
  const T = loadTranslations();
  const en = T.en || {};
  const leaks = [];
  for (const L of ["zh-HK", "zh-TW", "zh-CN"]) {
    for (const k of [
      "any_ph_egmyphone",
      "any_ph_pastebottokenhere",
      "any_ph_rightclickchannelcopychannelid",
      "any_ph_leaveemptyfordefault",
      "any_ph_mydiscord",
      "rt_new_registration",
    ]) {
      if (String(T[L]?.[k]) === String(en[k])) leaks.push(`${L}.${k}`);
    }
  }
  expect(leaks, `EN-leaked values: ${leaks.join(", ")}`).toEqual([]);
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
// [guard-drift re-anchor 2026-12-20f] src/renderer/index.html touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
