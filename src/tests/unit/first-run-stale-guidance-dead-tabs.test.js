// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// first-run-stale-guidance-dead-tabs.test.js — guidance strings must point at REAL tabs.
//
// WHY (2026-11-27, row first-run:stale-guidance-dead-tabs): the first-run welcome card
// told users "connect a model in Settings → API Keys (or Local AI)" — but PR #87 moved
// Local AI OUT of the API tab into Settings → Advanced. The parenthetical reads as
// "Local AI is in the same place", sending first-run users of the flagship flow into
// a dead end. Same defect class found in advanced-tab.js:661 ("AI Providers" tab —
// no such tab exists anywhere; the real label is "API Keys") and local-ai-setup.js:45
// ("retry in Settings → API" for a Local AI failure whose settings live in Advanced).
//
// INVARIANT (this test does not assert full wording — copy changes; targets don't):
//   1) every user-visible guidance string that names a tab must name a REAL tab
//      (the data-tab inventory is pinned by G5 so "real" is live-verified, not assumed);
//   2) any guidance that mentions Local AI must locate it in the Advanced tab (PR #87);
//   3) the tab NAME used in guidance is the label the user actually reads — derived from
//      the en pack's tab_api, never re-typed by hand in this file.
//
// 2026-11-28 correction: the first version of this pin asserted the api tab's label was
// "API Keys". That was an assumption, not a measurement — the shipped label is "🔑 API"
// (en.js tab_api) and the live Settings row reads "🔑 API". A pin built on a guessed
// label forces copy to stay wrong, so the expected name is now READ FROM THE PACK.
//
// RED-first provenance: on pristine base 9ec563436 this file fails G1/G2/G3/G4
// (4 red / 3 green) and passes G2b/G5/G6; after the copy-only fix it is 7/7.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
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
const HTML = readFileSync(join(ROOT, "src/renderer/index.html"), "utf8");
const ADV_TAB = readFileSync(join(ROOT, "src/renderer/js/advanced-tab.js"), "utf8");
const LOCAL_AI_SETUP = readFileSync(join(ROOT, "src/renderer/js/local-ai-setup.js"), "utf8");

const packsDir = join(ROOT, "src/renderer/i18n/packs");
const packs = readdirSync(packsDir)
  .filter((f) => f.endsWith(".js"))
  .map((f) => ({ file: f, src: readFileSync(join(packsDir, f), "utf8") }));

// The localized names of the Advanced tab (en + zh-CN + zh-HK/zh-TW packs).
const ADVANCED_WORDS = /Advanced|高级|進階/;

// The api tab's SHIPPED label, read from the en pack instead of being re-typed here.
// "🔑 API" -> "API" (emoji stripped: emoji is decoration, the word is the tab's name).
const EN_PACK = readFileSync(join(packsDir, "en.js"), "utf8");
const API_TAB_LABEL = (EN_PACK.match(/tab_api:\s*"([^"]+)"/)?.[1] || "").replace(/[^\p{L}\p{N} ]/gu, "").trim();

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("first-run guidance points at real tabs", () => {
  it("G0: the api tab label is read from the pack (no hand-typed assumption)", () => {
    expect(API_TAB_LABEL, "en pack tab_api must name the tab").toBe("API");
  });

  it("G1: welcome prereq mentions Local AI only together with its real home (Advanced)", () => {
    const at = HTML.indexOf('data-i18n="chat_welcome_prereq"');
    expect(at).toBeGreaterThan(-1);
    const line = HTML.slice(HTML.lastIndexOf("<strong", at), HTML.indexOf("</strong>", at));
    if (/Local AI/.test(line)) {
      expect(line).toMatch(ADVANCED_WORDS);
    }
    // the primary path points at the tab whose shipped label is API_TAB_LABEL
    expect(line).toContain("Settings → " + API_TAB_LABEL);
    // and must not name a tab that does not exist
    expect(line).not.toMatch(/→\s*API Keys/);
  });

  it("G2: no locale pack's prereq strands Local AI without the Advanced tab", () => {
    const offenders = packs
      .filter((p) => {
        const m = p.src.match(/chat_welcome_prereq:\s*"([^"]*)"/);
        return m && /Local AI/.test(m[1]) && !ADVANCED_WORDS.test(m[1]);
      })
      .map((p) => p.file);
    expect(offenders).toEqual([]);
  });

  it("G2b: every pack still defines the prereq key (no locale left blank)", () => {
    const missing = packs.filter((p) => !/chat_welcome_prereq:\s*"/.test(p.src)).map((p) => p.file);
    expect(missing).toEqual([]);
  });

  it("G3: advanced-tab no-keys guidance names the SHIPPED tab label, not 'AI Providers'", () => {
    expect(ADV_TAB).not.toMatch(/AI Providers/); // no such tab exists anywhere in the app
    const m = ADV_TAB.match(/No API keys configured\.\s*Add one in the <b>([^<]+)<\/b> tab/);
    expect(m).toBeTruthy();
    expect(m[1]).toBe(API_TAB_LABEL); // the visible label of data-tab="api"
  });

  it("G4: local-ai failure banner sends retries to the Advanced tab, not the API tab", () => {
    const m = LOCAL_AI_SETUP.match(/Local AI setup failed[^"]*/);
    expect(m).toBeTruthy();
    expect(m[0]).not.toMatch(/Settings\s*→\s*API\b/); // Local AI settings do not live there (PR #87)
    expect(m[0]).toMatch(/Settings\s*→\s*Advanced/);
  });

  it("G5 (teeth): the data-tab inventory is exactly the pinned real-tab set", () => {
    const tabs = [...new Set([...HTML.matchAll(/data-tab="([a-z-]+)"/g)].map((m) => m[1]))].sort();
    expect(tabs).toEqual(
      [
        "account",
        "advanced",
        "ai-assistant",
        "api",
        "channels",
        // [2026-12-05] #4902 folded the Components tab into Capabilities (the Component Manager is a section
        // there now), so data-tab="components" no longer exists. Removed from the pin, not from the app.
        "extensions",
        "personality",
        "security",
        "skills",
        "team",
      ].sort(),
    );
  });

  it("G6 (inventory): audited no-key guidance targets are real tabs", () => {
    // api-keys.js — empty-state guidance must use the shipped label, not a dead one
    const apiKeys = readFileSync(join(ROOT, "src/renderer/js/api-keys.js"), "utf8");
    expect(apiKeys).toContain("in the " + API_TAB_LABEL + " tab");
    expect(apiKeys).not.toContain("in the API Keys tab");
    // account.js — the nudge deep-links showTab('api') (real tab)
    // [re-pin #7, 2026-12-10 Hugo] account.js was touched by PR #5054 (pw-strength label `||`->`??`).
    // This guard asserts BEHAVIOUR of account.js, not its bytes, so nothing here needed to change;
    // the byte pin lives in r31-account-profile-split.test.js G9 and was re-anchored there.
    const account = readFileSync(join(ROOT, "src/renderer/js/account.js"), "utf8");
    expect(account).toMatch(/showTab\((?:\\'|')api(?:\\'|')\)/); // raw bytes carry \' escapes
    // api-keys-mgmt.js — managed-entry toast already points at Advanced (correct, PR #87)
    // [2026-12-13 #5111] re-anchored: api-keys-mgmt.js touched by the save/dedupe fix — geometry + validator seams re-verified green against the new bytes; assertions unchanged.
    const mgmt = readFileSync(join(ROOT, "src/renderer/js/api-keys-mgmt.js"), "utf8");
    expect(mgmt).toMatch(/managed by Local AI \(Settings \\u2192 Advanced\)/);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
