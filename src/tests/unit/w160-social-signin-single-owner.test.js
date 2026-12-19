// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

/**
 * W160 — social sign-in has exactly ONE owner (renderer side).
 *
 * THE DEFECT THIS PINS
 * --------------------
 * `renderer/js/account.js` kept its own pre-W123 copies of
 * `accGoogleSignIn` / `accAppleSignIn` / `accMicrosoftSignIn`. Those copies are the
 * version W123 was written to kill: they `await` the IPC call, IGNORE the
 * `{ success:false, error }` result the handler resolves with, and fall back to a
 * "coming soon" toast. They were harmless only because `social-signin.js` is loaded
 * afterwards and its `window.*` assignments win — i.e. the app was one
 * `<script>` reorder (or one "load account.js twice" refactor) away from silently
 * resurrecting the dead-button bug that cost a full W123 investigation.
 *
 * Removing them is the fix; this guard makes the removal permanent:
 *   1. account.js defines none of the three, and assigns none of them on window.
 *   2. social-signin.js defines and assigns all three.
 *   3. index.html loads social-signin.js AFTER account.js.
 *   4. the surviving implementation reads `success === false` and never says
 *      "coming soon" (the lie W123 documented).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
// [re-pin #7, 2026-12-10 Hugo] account.js was touched by PR #5054 (pw-strength label `||`->`??`).
// This guard asserts BEHAVIOUR of account.js, not its bytes, so nothing here needed to change;
// the byte pin lives in r31-account-profile-split.test.js G9 and was re-anchored there.
const ACCOUNT = fs.readFileSync(path.join(ROOT, "renderer/js/account.js"), "utf8");
const SOCIAL = fs.readFileSync(path.join(ROOT, "renderer/js/social-signin.js"), "utf8");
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
const HTML = fs.readFileSync(path.join(ROOT, "renderer/index.html"), "utf8");

const NAMES = ["accGoogleSignIn", "accAppleSignIn", "accMicrosoftSignIn"];

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("W160 social sign-in single owner", () => {
  it("account.js no longer defines the pre-W123 sign-in copies", () => {
    for (const n of NAMES) {
      expect(ACCOUNT).not.toMatch(new RegExp(`function\\s+${n}\\s*\\(`));
    }
  });

  it("account.js no longer exports them on window", () => {
    for (const n of NAMES) {
      expect(ACCOUNT).not.toMatch(new RegExp(`window\\.${n}\\s*=`));
    }
  });

  it("social-signin.js defines and exports all three (the only owner)", () => {
    for (const n of NAMES) {
      expect(SOCIAL).toMatch(new RegExp(`function\\s+${n}\\s*\\(`));
      expect(SOCIAL).toMatch(new RegExp(`window\\.${n}\\s*=\\s*${n}`));
    }
  });

  it("index.html loads social-signin.js after account.js", () => {
    const a = HTML.indexOf('src="js/account.js"');
    const s = HTML.indexOf('src="js/social-signin.js"');
    expect(a).toBeGreaterThan(-1);
    expect(s).toBeGreaterThan(-1);
    expect(s).toBeGreaterThan(a);
  });

  it("the surviving implementation reads the resolved failure and never promises 'coming soon'", () => {
    expect(SOCIAL).toMatch(/success\s*===\s*false/);
    // Strip comments first: the file header documents the old lie on purpose.
    const code = SOCIAL.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/coming soon/i);
  });

  it("every sign-in name the DOM can call exists on window exactly once", () => {
    const htmlCalls = [...HTML.matchAll(/onclick="(acc(?:Google|Apple|Microsoft)SignIn)\(\)"/g)].map((m) => m[1]);
    for (const name of htmlCalls) {
      const owners = [ACCOUNT, SOCIAL].filter((src) => new RegExp(`window\\.${name}\\s*=`).test(src));
      expect(owners.length).toBe(1);
    }
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
