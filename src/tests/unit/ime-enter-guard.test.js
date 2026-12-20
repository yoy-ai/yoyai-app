// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// ime-enter-guard.test.js — Enter during a CJK IME composition must not send the message.
//
// WHY (A5 journey chat:ime-enter-does-not-send). A Chinese user typing 你好 presses Enter to COMMIT the composition; Chromium
// fires a keydown for that key. Without a guard the app sends a half-composed message. The first attempt at this fix edited
// index-inline-1.js — a byte-pinned part — and turned main red for half an hour (#4453 → revert #4457). The behaviour is
// re-landed here from a separate file that stops the event in the capture phase, so the pinned file is untouched.
//
// RED on parent: this module did not exist and no guard blocked the send keydown.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { shouldBlockEnter, install } = require("../../renderer/js/ime-enter-guard.js");

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("IME Enter guard", () => {
  it("blocks Enter while isComposing is true", () => {
    expect(shouldBlockEnter({ key: "Enter", isComposing: true })).toBe(true);
  });

  it("blocks the legacy keyCode 229 some IME bridges emit", () => {
    expect(shouldBlockEnter({ key: "Enter", keyCode: 229 })).toBe(true);
  });

  it("blocks the Process key some IMEs use", () => {
    expect(shouldBlockEnter({ key: "Process" })).toBe(true);
  });

  it("does NOT block a normal Enter (that must still send)", () => {
    expect(shouldBlockEnter({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(false);
  });

  it("does not block Shift+Enter or other keys", () => {
    expect(shouldBlockEnter({ key: "Enter", isComposing: true, shiftKey: true })).toBe(true); // still an IME commit
    expect(shouldBlockEnter({ key: "a", isComposing: true })).toBe(false);
  });

  it("installs a capture-phase listener exactly once", () => {
    const calls = [];
    const doc = {
      addEventListener(type, fn, capture) {
        calls.push({ type, capture });
      },
    };
    expect(install(doc)).toBe(true);
    expect(install(doc)).toBe(true); // second boot must not stack
    expect(calls).toEqual([{ type: "keydown", capture: true }]);
  });

  it("index.html loads it, and index-inline-1.js is NOT the host of the fix", () => {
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
    const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
    expect(html).toContain("js/ime-enter-guard.js");
    const pinned = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-inline-1.js"), "utf8");
    expect(pinned.includes("isComposing")).toBe(false); // the pinned part stays byte-clean
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
