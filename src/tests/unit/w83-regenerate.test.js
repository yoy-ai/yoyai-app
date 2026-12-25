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
// w83-regenerate.test.js — Regenerate affordance (row 83, Charles 2026-11-22).
//
// BEFORE this feature the app had NO way to ask for a different answer: the
// chat DOM carries zero regenerate controls (source grep + live DOM sweep,
// 2026-11-22 20:27 — regenerateLike = 0 buttons) and the only escape hatch
// was a slash command. These tests FAIL-then-PASS by construction:
//
//   1. EXISTENCE   — chat-regenerate.js must exist and export its API
//                    (fails now: the file does not exist).
//   2. BEHAVIOUR   — the module's pure core (findPrecedingUserMessage /
//                    markSuperseded / shouldOffer) is exercised on a minimal
//                    DOM stub. No jsdom in repo (message-time.test.js idiom).
//   3. WIRING      — index.html must load the new script AFTER
//                    index-tail-message.js (regenerate needs addMessage's
//                    DOM shape to observe).
//
// The implementation is a MutationObserver-based attach (new file only): the
// addMessage zone in index-tail-message.js is byte-pinned by r102 and MUST
// NOT be touched — that is the whole reason this lives in its own module.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const _req = createRequire(import.meta.url);
const MODULE_PATH = path.resolve(__dirname, "../../renderer/js/chat-regenerate.js");

// ── minimal DOM stub (message-time.test.js idiom, extended for this shape) ──
function _el(tag) {
  return {
    tagName: tag,
    className: "",
    textContent: "",
    title: "",
    style: { cssText: "" },
    dataset: {},
    children: [],
    _cls: new Set(),
    get classList() {
      const s = this._cls;
      return {
        add: (c) => s.add(c),
        remove: (c) => s.delete(c),
        contains: (c) => s.has(c),
      };
    },
    appendChild(c) {
      c.parentNode = this; // real DOM contract: appended nodes carry parentNode
      this.children.push(c);
      return c;
    },
    insertBefore(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    remove() {
      /* stub */
    },
    querySelector(sel) {
      return this.children.find((c) => c.className === sel.replace(/^\./, "")) || null;
    },
    querySelectorAll(sel) {
      return this.children.filter((c) => c.className === sel.replace(/^\./, ""));
    },
  };
}

function _chat(seed) {
  // seed: [{role, rawText}] -> #messages with .message.{role} > .message-bubble
  const root = _el("div");
  root.id = "messages";
  for (const m of seed) {
    const wrap = _el("div");
    wrap.className = "message " + m.role;
    const bubble = _el("div");
    bubble.className = "message-bubble";
    bubble.dataset.rawText = m.rawText;
    wrap.appendChild(bubble);
    root.appendChild(wrap);
  }
  return root;
}

// ── 1. EXISTENCE — fails today: module not built yet ─────────────────────────
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("w83 Regenerate affordance — module exists", () => {
  it("chat-regenerate.js exists in renderer/js and exports its API", () => {
    expect(fs.existsSync(MODULE_PATH)).toBe(true);
    const mod = _req(MODULE_PATH);
    expect(typeof mod.findPrecedingUserMessage).toBe("function");
    expect(typeof mod.markSuperseded).toBe("function");
    expect(typeof mod.shouldOffer).toBe("function");
    expect(typeof mod.attachRegenerateButton).toBe("function");
  });
});

// ── 2. BEHAVIOUR — the pure core of the regenerate contract ─────────────────
describe("w83 Regenerate behaviour contract", () => {
  const mod = fs.existsSync(MODULE_PATH) ? _req(MODULE_PATH) : null;

  it("findPrecedingUserMessage walks back to the nearest user bubble", () => {
    const root = _chat([
      { role: "user", rawText: "first question" },
      { role: "assistant", rawText: "first answer" },
      { role: "user", rawText: "second question" },
      { role: "assistant", rawText: "the answer being regenerated" },
    ]);
    const bubbles = root.children;
    const preceding = mod.findPrecedingUserMessage(bubbles[3]);
    expect(preceding).toBe(bubbles[2].children[0]); // nearest user bubble
  });

  it("findPrecedingUserMessage returns null when no user message precedes", () => {
    const root = _chat([{ role: "assistant", rawText: "cold answer" }]);
    const preceding = mod.findPrecedingUserMessage(root.children[0]);
    expect(preceding).toBe(null);
  });

  it("markSuperseded flags the old answer without deleting it from history", () => {
    const root = _chat([
      { role: "user", rawText: "q" },
      { role: "assistant", rawText: "old answer" },
    ]);
    const oldAnswer = root.children[1];
    mod.markSuperseded(oldAnswer);
    expect(oldAnswer.classList.contains("superseded")).toBe(true);
    // still in the DOM — history is never rewritten, only flagged
    expect(root.children.length).toBe(2);
  });

  it("markSuperseded is idempotent — a second call does not throw or double-flag", () => {
    const root = _chat([
      { role: "user", rawText: "q" },
      { role: "assistant", rawText: "old answer" },
    ]);
    const oldAnswer = root.children[1];
    mod.markSuperseded(oldAnswer);
    expect(() => mod.markSuperseded(oldAnswer)).not.toThrow();
    expect(oldAnswer.classList.contains("superseded")).toBe(true);
  });

  it("shouldOffer is false while a stream is in flight (typing indicator present)", () => {
    const root = _chat([
      { role: "user", rawText: "q" },
      { role: "assistant", rawText: "a" },
    ]);
    // typing-indicator present => in flight
    global.document = Object.assign(global.document || {}, {
      getElementById: (id) => (id === "typing-indicator" ? {} : null),
    });
    expect(mod.shouldOffer(root)).toBe(false);
  });

  it("shouldOffer is false when there is nothing to regenerate (no preceding user msg)", () => {
    const root = _chat([{ role: "assistant", rawText: "cold answer" }]);
    global.document = Object.assign(global.document || {}, {
      getElementById: () => null,
    });
    expect(mod.shouldOffer(root)).toBe(false);
  });

  it("shouldOffer is true when a complete assistant answer has a preceding user msg", () => {
    const root = _chat([
      { role: "user", rawText: "q" },
      { role: "assistant", rawText: "a complete answer" },
    ]);
    global.document = Object.assign(global.document || {}, {
      getElementById: () => null, // no typing indicator => not in flight
    });
    expect(mod.shouldOffer(root)).toBe(true);
  });
});

// ── 3. WIRING — index.html must load the script after the message renderer ──
describe("w83 wiring", () => {
  it("index.html loads chat-regenerate.js after index-tail-message.js", () => {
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
    const html = fs.readFileSync(path.resolve(__dirname, "../../renderer/index.html"), "utf8");
    const at = (name) => html.indexOf(`js/${name}`);
    expect(at("chat-regenerate.js")).toBeGreaterThan(-1); // referenced at all (fails now)
    expect(at("chat-regenerate.js")).toBeGreaterThan(at("index-tail-message.js")); // AFTER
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
