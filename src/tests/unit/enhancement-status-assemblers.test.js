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
// @vitest-environment jsdom
// [debt L101] loadEnhancementStatuses complexity split — render-identity test.
// Proof strategy: run the OLD monolith (pinned at the pre-split commit, see
// SPLIT_INTRO below — never a moving ref) and the NEW split
// (assemblers + dispatch host) in two independent jsdom realms with identical
// stubs/fixtures/configs, then require byte-identical DOM snapshots and call
// logs across scenarios covering all five extracted families.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const HOST = "src/renderer/js/channel-tools-integrations-enhancements.js";
const ASM = "src/renderer/js/enhancement-status-assemblers.js";

// [P3-90] Pinned to the commit that INTRODUCED the split, asserting its parent.
// The old shape read `origin/main` — a moving ref — so the moment this split
// merged the proof inverted and reddened main forever. `74cb8a249` is immutable.
const SPLIT_INTRO = "bcc201b8d66ff2faf6f57b0e503488628497b35a";
const oldHost = execFileSync("git", ["show", `${SPLIT_INTRO}^:${HOST}`], { encoding: "utf8" });
const newHost = readFileSync(HOST, "utf8");
const newAsm = readFileSync(ASM, "utf8");

// ── 1. static proof: moved code is byte-verbatim (6-space dedent; the single
//       loop-continue -> function-return conversion is asserted explicitly) ──
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("mechanical slice fidelity", () => {
  const oldLines = oldHost.split("\n");
  const grab = (a, b) =>
    oldLines
      .slice(a - 1, b)
      .map((l) => (l.trim() === "" ? "" : l.slice(6)))
      .join("\n");

  it("auto-skill / webbrowser / weather / generic / default slices appear verbatim in the assemblers file", () => {
    expect(newAsm).toContain(grab(174, 210));
    const b = grab(212, 262);
    expect(b).toContain("if (!statusEl2) continue;");
    expect(newAsm).toContain(b.replace("if (!statusEl2) continue;", "if (!statusEl2) return;"));
    expect(newAsm).toContain(grab(264, 286));
    expect(newAsm).toContain(grab(288, 293));
    expect(newAsm).toContain(grab(295, 295));
  });

  it("host keeps the dispatch only — no inlined status assembly remains", () => {
    expect(newHost).toContain("assembleAutoSkillStatus(statusEl, id, cfg, apiKeys);");
    expect(newHost).toContain("assembleWebbrowserStatus(config);");
    expect(newHost).toContain("assembleWeatherStatus(statusEl, cfg);");
    expect(newHost).toContain("assembleGenericConfiguredStatus(statusEl, id, cfg);");
    expect(newHost).toContain("assembleNotConfiguredStatus(statusEl);");
    expect(newHost).not.toContain('statusEl.innerHTML = "• Not configured";');
  });

  it("index.html loads the assemblers before the host band", () => {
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
    const html = readFileSync("src/renderer/index.html", "utf8");
    const a = html.indexOf("js/enhancement-status-assemblers.js");
    const b = html.indexOf("js/channel-tools-integrations-enhancements.js");
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });
});

// ── 2. runtime proof: A/B realms, identical inputs → identical rendering ────
function makeRealm() {
  const dom = new JSDOM('<!doctype html><html><body><div id="cards"></div></body></html>', {
    runScripts: "outside-only",
    url: "https://localhost/",
  });
  const w = dom.window;
  w.__calls = [];
  w.initSkillAutoUI = (id, isAuto) => w.__calls.push(["initSkillAutoUI", id, isAuto]);
  w.populateSkillModels = (id) => w.__calls.push(["populateSkillModels", id]);
  w.PROVIDER_LABEL = { together: "Together", openai: "OpenAI", groq: "Groq" };
  w.getAutoInfo = () => ({ found: w.__autoFound, label: "AutoLabel" });
  w.__esc = (s) => `esc(${s})`;
  w.showToast = (m) => w.__calls.push(["showToast", m]);
  w.YOY = { loadSecurity: async () => w.__config };
  return { dom, w };
}

const FIXTURE = `
<span id="cap-imagegen-status"></span>
<input id="cap-imagegen-key"><input id="cap-imagegen-provider"><input id="cap-imagegen-model">
<span id="cap-search-status"></span>
<span id="cap-tts-status"></span>
<span id="cap-webbrowser-status"></span><span id="cap-webbrowser-chip"></span>
<div class="skcard" id="wb-card"></div>
<span id="cap-weather-status"></span>
<input id="cap-weather-key"><input id="cap-weather-provider">
<span id="cap-email-status"></span>
<input id="cap-email-key"><input id="cap-email-provider">
<span id="cap-vision-status"></span>
`;

async function runAndSnapshot(which, config, apiKeys, autoFound) {
  const { dom, w } = makeRealm();
  w.__config = config;
  w.__autoFound = autoFound;
  w.apiKeys = apiKeys;
  dom.window.document.getElementById("cards").innerHTML = FIXTURE;
  document; // touch to keep jsdom env honest under vitest node globals
  const ctx = dom.getInternalVMContext();
  if (which === "new") vm.runInContext(newAsm, ctx, { filename: ASM });
  vm.runInContext(which === "old" ? oldHost : newHost, ctx, { filename: HOST });
  await w.loadEnhancementStatuses();
  const d = dom.window.document;
  const snap = { calls: w.__calls.slice() };
  for (const el of d.querySelectorAll("[id]")) {
    snap[el.id] = { html: el.innerHTML, value: el.value ?? null, bg: el.style.background || null };
  }
  const hint = d.getElementById("cap-webbrowser-hint");
  snap.__hint = hint ? { text: hint.textContent, parent: hint.parentElement?.id || null } : null;
  return snap;
}

const CASES = [
  [
    "imagegen manual mode",
    { enhancements: { imagegen: { auto: false, provider: "together", apiKey: "sk-1", model: "flux" } } },
    [],
    false,
  ],
  ["search auto with perplexity key", { enhancements: {} }, [{ key: "k", provider: "perplexity" }], false],
  ["search auto with brave key only", { enhancements: {} }, [{ key: "k", provider: "brave" }], false],
  ["search auto builtin fallback", { enhancements: {} }, [], false],
  ["tts auto without provider key", { enhancements: {} }, [], false],
  ["tts auto with provider key", { enhancements: {} }, [{ key: "k", provider: "groq" }], true],
  ["webbrowser locked mode", { lockedMode: true, browserControl: true, enhancements: {} }, [], false],
  ["webbrowser active", { lockedMode: false, browserControl: true, enhancements: {} }, [], false],
  ["webbrowser not enabled", { lockedMode: false, browserControl: false, enhancements: {} }, [], false],
  ["weather builtin wttr", { enhancements: { weather: {} } }, [], false],
  ["weather open-meteo", { enhancements: { weather: { provider: "open-meteo" } } }, [], false],
  ["weather openweather with key", { enhancements: { weather: { provider: "openweather", apiKey: "wk" } } }, [], false],
  ["weather paid provider no key", { enhancements: { weather: { provider: "weatherapi" } } }, [], false],
  [
    "email configured",
    { enhancements: { email: { enabled: true, email: "a@b.c", provider: "imap", apiKey: "ek" } } },
    [],
    false,
  ],
  ["vision not configured", { enhancements: {} }, [], false],
];

describe("render identity: old monolith vs new split", () => {
  for (const [name, config, apiKeys, autoFound] of CASES) {
    it(`${name} → identical DOM + call log`, async () => {
      const oldSnap = await runAndSnapshot("old", config, apiKeys, autoFound);
      const newSnap = await runAndSnapshot("new", config, apiKeys, autoFound);
      expect(newSnap).toEqual(oldSnap);
    });
  }

  it("webbrowser with missing status element still processes later caps (continue ≡ return)", async () => {
    const config = {
      lockedMode: true,
      browserControl: true,
      enhancements: { email: { enabled: true, email: "x@y.z" } },
    };
    const run = async (which) => {
      const { dom, w } = makeRealm();
      w.__config = config;
      w.__autoFound = false;
      w.apiKeys = [];
      const cards = dom.window.document.getElementById("cards");
      cards.innerHTML = FIXTURE;
      dom.window.document.getElementById("cap-webbrowser-status").remove();
      const ctx = dom.getInternalVMContext();
      if (which === "new") vm.runInContext(newAsm, ctx, { filename: ASM });
      vm.runInContext(which === "old" ? oldHost : newHost, ctx, { filename: HOST });
      await w.loadEnhancementStatuses();
      return dom.window.document.getElementById("cap-email-status").innerHTML;
    };
    expect(await run("new")).toBe(await run("old"));
    expect(await run("new")).toContain("Configured");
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
