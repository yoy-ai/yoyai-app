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
