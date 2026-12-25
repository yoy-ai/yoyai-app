// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] EmailMemory bridge exposed on preload (memoryBuild/memorySummary/memorySearch/memoryOpenItems added to YOY.emailMemory in src/preload-parts/memory-account.js, PR feat-email-open-items-ui) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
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

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const { AccountManager, SOCIAL_PROVIDERS } = require("../../account/account-manager.js");
const memoryAccountBridge = require("../../preload-parts/memory-account.js");

const ROOT = path.join(__dirname, "../../");
const MANAGER_SRC = fs.readFileSync(path.join(ROOT, "account/account-manager.js"), "utf8");
// [silent-catch sweep re-anchor 2026-11-09] account-manager.js +6/-2 (silent-catch counters +
// warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
// [U-B1 re-anchor 2026-11-10] deliberate guard refresh after account-close IPC/preload changes.
const IPC_SRC = fs.readFileSync(path.join(ROOT, "account/main-ipc-handlers.js"), "utf8");
const PRELOAD_SRC = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
const PINNED_SRC = fs.readFileSync(path.join(ROOT, "preload-parts/memory-account.js"), "utf8");
// [re-anchor 2026-12-12, Brian — pricing page removed, Boss directive 16:07] src/preload-parts/memory-account.js
// touched in this change: 1 line deleted (navigatePricing -> "account-navigate-pricing"; its page and IPC
// handler are gone too). This test's C8 asserts the part carries no facebook shim and still has its
// BYTE-VERBATIM marker — both re-run green in the same change; no assertion changed.
// [re-pin #7, 2026-12-10 Hugo] account.js was touched by PR #5054 (pw-strength label `||`->`??`).
// This guard asserts BEHAVIOUR of account.js, not its bytes, so nothing here needed to change;
// the byte pin lives in r31-account-profile-split.test.js G9 and was re-anchored there.
const ACCOUNT_JS_SRC = fs.readFileSync(path.join(ROOT, "renderer/js/account.js"), "utf8");
const SOCIAL_JS_SRC = fs.readFileSync(path.join(ROOT, "renderer/js/social-signin.js"), "utf8");
// social-signin.js is loaded AFTER account.js and its window.* assignments win, so the
// effective renderer surface is the union of both files — scanning only account.js would
// report a fix as "missing" just because it lives in the override file.
const RENDERER_SRC = ACCOUNT_JS_SRC + "\n" + SOCIAL_JS_SRC;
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
const HTML_SRC = fs.readFileSync(path.join(ROOT, "renderer/index.html"), "utf8");

const EXPECTED = ["google", "apple", "microsoft", "facebook"];

/**
 * W123 — SOCIAL SIGN-IN (Google / Apple / Microsoft / Facebook)
 *
 * THE DEFECTS THIS SUITE PINS
 * ---------------------------
 * 1. SILENT FAILURE (renderer). Every account-*-sign-in IPC handler RESOLVES with
 *    { success:false, error } — it never throws. account.js only wrapped the call in
 *    try/catch, so a failed sign-in produced NO toast at all: the browser opened,
 *    something failed, the panel re-rendered still logged out, and the user was told
 *    nothing. Pressing a dead button is worse than no button.
 *
 * 2. A LIE (main). The Google handler caught EVERY error and answered "Google sign-in
 *    coming soon" — including "provider not enabled in Supabase", a dead network, and
 *    a 3-minute timeout. The one message that could have told the user what to fix was
 *    replaced with a fake roadmap promise.
 *
 * 3. DRIFT (backend). signInWithGoogle carried its own 60-line copy of the OAuth
 *    loopback+PKCE flow while Apple/Microsoft shared _signInWithProvider. Any fix to
 *    one path silently skipped the other — and Google was the copy users hit first.
 *
 * 4. MISSING PROVIDER (Facebook) — no manager method, no channel, no bridge, no button.
 *
 * This suite pins one code path, one provider list, and human words on every failure.
 */

function fakeManager() {
  const m = Object.create(AccountManager.prototype);
  const seen = [];
  m._signInWithProvider = (p) => {
    seen.push(p);
    return Promise.resolve({ success: true, provider: p });
  };
  return { m, seen };
}

// ── A. ONE provider list (the single source of truth) ────────────────────────
// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("A · SOCIAL_PROVIDERS is the single source of truth", () => {
  it("A1 · is exported from account-manager", () => {
    expect(Array.isArray(SOCIAL_PROVIDERS)).toBe(true);
  });

  it("A2 · is frozen so no caller can mutate the offered set at runtime", () => {
    expect(Object.isFrozen(SOCIAL_PROVIDERS)).toBe(true);
  });

  it("A3 · lists exactly google, apple, microsoft, facebook", () => {
    expect([...SOCIAL_PROVIDERS]).toEqual(EXPECTED);
  });

  it("A4 · every listed provider has a signInWith<Provider> method", () => {
    for (const p of SOCIAL_PROVIDERS) {
      const name = "signInWith" + p.charAt(0).toUpperCase() + p.slice(1);
      expect(typeof AccountManager.prototype[name], `missing ${name}`).toBe("function");
    }
  });

  it("A5 · no signInWith<Provider> method exists that the list forgot", () => {
    const found = Object.getOwnPropertyNames(AccountManager.prototype)
      .filter((n) => /^signInWith[A-Z]/.test(n))
      .map((n) => n.replace("signInWith", "").toLowerCase())
      .sort();
    expect(found).toEqual([...EXPECTED].sort());
  });
});

// ── B. ONE OAuth code path (no duplicated loopback flow) ─────────────────────
describe("B · every provider rides the same OAuth implementation", () => {
  for (const p of EXPECTED) {
    it(`B${EXPECTED.indexOf(p) + 1} · signInWith${p} delegates to _signInWithProvider("${p}")`, async () => {
      const { m, seen } = fakeManager();
      const name = "signInWith" + p.charAt(0).toUpperCase() + p.slice(1);
      const res = await m[name]();
      expect(seen).toEqual([p]);
      expect(res).toEqual({ success: true, provider: p });
    });
  }

  it("B5 · the loopback server is created exactly ONCE in the whole file", () => {
    // A second http.createServer means a second copy of the OAuth flow came back.
    const servers = MANAGER_SRC.match(/http\.createServer\(/g) || [];
    expect(servers.length).toBe(1);
  });

  it("B6 · exactly one PKCE authorize call site", () => {
    const flows = MANAGER_SRC.match(/createOAuthFlow\(/g) || [];
    expect(flows.length).toBe(1);
  });

  it("B7 · exactly one exchange call site", () => {
    const ex = MANAGER_SRC.match(/exchangeCodeForSession\(/g) || [];
    expect(ex.length).toBe(1);
  });
});

// ── C. Preload bridge — additive, never destructive ──────────────────────────
describe("C · preload exposes all four providers without losing anything", () => {
  const fakeIpc = { invoke: (ch) => ch };
  const bridge = memoryAccountBridge(fakeIpc);

  it("C1 · bridge still exposes the account namespace", () => {
    expect(bridge.account).toBeTruthy();
    expect(typeof bridge.account).toBe("object");
  });

  it("C2 · bridge still exposes Google, Apple and Microsoft (nothing was wiped)", () => {
    expect(typeof bridge.account.signInWithGoogle).toBe("function");
    expect(typeof bridge.account.signInWithApple).toBe("function");
    expect(typeof bridge.account.signInWithMicrosoft).toBe("function");
  });

  it("C3 · bridge keeps its other account members intact", () => {
    for (const k of ["signIn", "signUpBeta", "getStatus", "hasFeature"]) {
      if (k in bridge.account) expect(typeof bridge.account[k]).toBe("function");
    }
    expect(Object.keys(bridge.account).length).toBeGreaterThan(5);
  });

  it("C4 · bridge keeps its other namespaces (kb / billing / …) intact", () => {
    expect(bridge.kb).toBeTruthy();
    expect(bridge.billing).toBeTruthy();
  });

  it("C5 · preload.js exposes signInWithFacebook", () => {
    expect(PRELOAD_SRC).toContain("signInWithFacebook");
    expect(PRELOAD_SRC).toContain("account-facebook-sign-in");
  });

  it("C6 · the Facebook shim spreads the pinned account namespace (anti-wipe)", () => {
    // Must re-spread `.account` from the bridge, otherwise declaring `account:`
    // a second time would replace the whole namespace with just one method.
    expect(PRELOAD_SRC).toMatch(/account:\s*\{\s*\.\.\.\(memoryAccountBridge\(ipcRenderer\)\.account \|\| \{\}\)/);
  });

  it("C7 · the shim is layered AFTER the pinned spread (late key wins)", () => {
    const spreadAt = PRELOAD_SRC.indexOf("...memoryAccountBridge(ipcRenderer),");
    const shimAt = PRELOAD_SRC.indexOf("signInWithFacebook");
    expect(spreadAt).toBeGreaterThan(-1);
    expect(shimAt).toBeGreaterThan(spreadAt);
  });

  it("C8 · the byte-pinned part was NOT edited", () => {
    // Its sha256 is locked by preload-parts-memory-account.test.js; touching it there
    // would be the easy way out and would break the AME contract.
    expect(PINNED_SRC).not.toContain("facebook");
    expect(PINNED_SRC).toContain("BYTE-VERBATIM");
  });
});

// ── D. IPC — one registration loop, and the truth on failure ─────────────────
describe("D · main-process channels are generated, never hand-copied", () => {
  it("D1 · registers a handler per provider from SOCIAL_PROVIDERS", () => {
    expect(IPC_SRC).toContain("for (const provider of SOCIAL_PROVIDERS)");
  });

  it("D2 · imports SOCIAL_PROVIDERS (no second hardcoded list)", () => {
    expect(IPC_SRC).toMatch(/require\(["']\.\/account-manager(\.js)?["']\)/);
    expect(IPC_SRC).toContain("SOCIAL_PROVIDERS");
  });

  it("D3 · channel name is derived, not typed per provider", () => {
    expect(IPC_SRC).toContain("account-${provider}-sign-in");
  });

  it("D4 · no leftover per-provider sign-in handler survives", () => {
    const hard = IPC_SRC.match(/ipcMain\.handle\(\s*["']account-(google|apple|microsoft|facebook)-sign-in["']/g);
    expect(hard).toBeNull();
  });

  it("D5 · NEVER answers a fake 'coming soon'", () => {
    // Only my explanatory comment may mention it — no returned string may.
    const returned = IPC_SRC.match(/error:\s*["'`][^"'`]*coming soon[^"'`]*["'`]/gi) || [];
    expect(returned.length).toBe(0);
  });

  it("D6 · surfaces the REAL error message to the user", () => {
    expect(IPC_SRC).toMatch(/error:\s*e\.message \|\|/);
  });

  it("D7 · a provider that returns nothing still yields a human error", () => {
    expect(IPC_SRC).toContain("sign-in returned no result");
  });

  it("D8 · derives the manager method name from the provider", () => {
    expect(IPC_SRC).toContain('"signInWith" + provider.charAt(0).toUpperCase() + provider.slice(1)');
  });
});

// ── E. Renderer — read the result, always speak ──────────────────────────────
describe("E · renderer never swallows a failed sign-in again", () => {
  it("E1 · inspects res.success === false (the old try/catch alone missed it)", () => {
    expect(RENDERER_SRC).toContain("res.success === false");
  });

  it("E2 · the check lives in ONE shared runner", () => {
    const runners = RENDERER_SRC.match(/function runSocialSignIn\(/g) || [];
    expect(runners.length).toBe(1);
  });

  it("E3 · all four providers are wired through the shared runner", () => {
    for (const provider of ["google", "apple", "microsoft", "facebook"]) {
      expect(SOCIAL_JS_SRC).toContain(`runSocialSignIn("${provider}")`);
    }
  });

  it("E4 · Facebook handler exists and is exported for the HTML onclick", () => {
    expect(RENDERER_SRC).toContain("function accFacebookSignIn()");
    expect(RENDERER_SRC).toContain("window.accFacebookSignIn = accFacebookSignIn;");
  });

  it("E5 - no 'coming soon' lie left in the renderer", () => {
    // HISTORY: account.js used to be pinned by r31 and could not be edited - its three
    // old handlers held unreachable dead code that discarded { success:false } and
    // answered a fake roadmap promise, so E5 could only prove they were REPLACED.
    // C581 (W160, 2026-11-03) removed the copies outright and re-anchored r31 G8/G9,
    // so the stronger statement holds now: the lie is gone from account.js entirely.
    const lying = ["accGoogleSignIn", "accAppleSignIn", "accMicrosoftSignIn"];
    for (const fn of lying) {
      expect(ACCOUNT_JS_SRC).not.toContain(`function ${fn}`);
      // ...and the single owner still exports it.
      expect(SOCIAL_JS_SRC).toContain(`window.${fn} = ${fn};`);
      expect(SOCIAL_JS_SRC).toContain(`function ${fn}()`);
    }
    const accountCode = ACCOUNT_JS_SRC.replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "")
      .toLowerCase();
    expect(accountCode).not.toContain("coming soon");

    // The override file itself must carry no lie (comments stripped: a comment that
    // names the lie is documentation, not a string a user can ever see).
    const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
    expect(strip(SOCIAL_JS_SRC).toLowerCase()).not.toContain("coming soon");
  });

  it("E6 · a failure always produces a visible error toast", () => {
    // The words must exist AND must be routed to a visible messenger.
    expect(RENDERER_SRC).toContain('label + " sign-in failed: "');
    expect(SOCIAL_JS_SRC).toMatch(/window\.showToast\(msg, kind\)/);
  });

  it("E7 · a missing bridge still explains itself instead of doing nothing", () => {
    expect(RENDERER_SRC).toContain("sign-in is unavailable in this build");
  });
});

// ── F. UI — the buttons actually exist in both stacks ───────────────────────
describe("F · every provider has a real button", () => {
  it("F1 · Facebook appears in both the sign-up and sign-in stacks", () => {
    const n = (HTML_SRC.match(/onclick="accFacebookSignIn\(\)"/g) || []).length;
    expect(n).toBe(2);
  });

  it("F2 · each of the two stacks offers all four providers", () => {
    // Two stacks → each handler appears exactly twice.
    for (const h of ["accGoogleSignIn", "accAppleSignIn", "accMicrosoftSignIn", "accFacebookSignIn"]) {
      const n = (HTML_SRC.match(new RegExp(`onclick="${h}\\(\\)"`, "g")) || []).length;
      expect(n, `${h} should appear in both stacks`).toBe(2);
    }
  });

  it("F3 · the Facebook button is labelled in plain words", () => {
    const labels = (HTML_SRC.match(/Continue with Facebook/g) || []).length;
    expect(labels).toBe(2);
  });

  it("F4 · every button's handler is actually defined in the renderer", () => {
    for (const fn of ["accGoogleSignIn", "accAppleSignIn", "accMicrosoftSignIn", "accFacebookSignIn"]) {
      expect(HTML_SRC).toContain(`onclick="${fn}()"`);
      expect(RENDERER_SRC).toContain(`window.${fn} = ${fn};`);
      // Must be defined in a file that is actually loaded by index.html — a handler
      // that exists in an unloaded file is the same as no handler at all.
      expect(HTML_SRC).toContain("js/social-signin.js");
    }
  });
});

// ── H. The loopback socket and the abandoned promise ────────────────────────
// Three defects found by reading the flow line by line, none of them covered before:
//   1. the port was bound BEFORE the try/finally, so a throw in createOAuthFlow leaked
//      a listening socket on every attempt;
//   2. if shell.openExternal failed, the 3-minute codePromise was never awaited — its
//      rejection then became an UNHANDLED rejection in the main process;
//   3. the button showed nothing for up to 3 minutes, so it looked dead.
describe("H · the loopback socket is always released", () => {
  const body = MANAGER_SRC.slice(
    MANAGER_SRC.indexOf("async _signInWithProvider(provider)"),
    MANAGER_SRC.indexOf("Create a user_profiles row on first OAuth sign-in"),
  );

  it("H1 · the port is bound INSIDE the try, not before it", () => {
    const tryAt = body.indexOf("try {");
    const listenAt = body.indexOf("server.listen(0");
    const finallyAt = body.indexOf("} finally {");
    expect(tryAt).toBeGreaterThan(-1);
    expect(finallyAt).toBeGreaterThan(tryAt);
    // listen must live between the try and the finally — never above the try.
    expect(listenAt).toBeGreaterThan(tryAt);
    expect(listenAt).toBeLessThan(finallyAt);
  });

  it("H2 · every exit path closes the server (guard is null-safe)", () => {
    // [W1110-A25 guard-drift 2026-11-10] The close used to be inline in `finally`; it now
    // lives in the module-scope settle-once helper `_releaseSocialFlow()` so the SAME code
    // path serves success / provider-error / timeout / openExternal-throw / supersede.
    // The invariant is unchanged and now pinned twice: the helper must close the server and
    // `finally` must be the call site that runs it on every exit.
    const releaseFn = MANAGER_SRC.slice(
      MANAGER_SRC.indexOf("function _releaseSocialFlow"),
      MANAGER_SRC.indexOf("class AccountManager"),
    );
    expect(releaseFn).toContain("if (server) {");
    // [debt beat 2026-11-14] Contract, not text pin: the helper must close the server
    // EXACTLY once, and formatting is free to change (the close now routes through the
    // single quiet() owner so a throwing close cannot escape the release path).
    expect(releaseFn).toMatch(/server\.close\(\)/);
    expect(releaseFn.match(/server\.close\(\)/g)).toHaveLength(1);
    const finallyBlock = body.slice(body.indexOf("} finally {"));
    expect(finallyBlock).toContain('_releaseSocialFlow(flow, "settled")');
  });

  it("H3 · an abandoned auth-code promise can never become an unhandled rejection", () => {
    // [debt beat 2026-11-14] Contract, not text pin: handler attached BEFORE first await + bounded trail.
    expect(body).toMatch(/codePromise\.catch\(\(e\) => noteSwallowed\(/);
    expect(body.indexOf("codePromise.catch(")).toBeLessThan(body.indexOf("await codePromise"));
  });

  it("H4 · the 3-minute timer is cleared in finally, not only on success", () => {
    // [W1110-A25 guard-drift 2026-11-10] clearTimeout moved into the settle-once helper
    // (`flow.timer` -> cleared on EVERY settle path, supersede included). Same invariant,
    // delegated implementation: the helper clears it and `finally` always calls the helper.
    const releaseFn = MANAGER_SRC.slice(
      MANAGER_SRC.indexOf("function _releaseSocialFlow"),
      MANAGER_SRC.indexOf("class AccountManager"),
    );
    expect(releaseFn).toContain("clearTimeout(flow.timer)");
    const finallyBlock = body.slice(body.indexOf("} finally {"));
    expect(finallyBlock).toContain('_releaseSocialFlow(flow, "settled")');
  });

  it("H5 · an unknown provider is rejected BEFORE a socket is created", () => {
    const guardAt = body.indexOf("SOCIAL_PROVIDERS.includes(provider)");
    const createAt = body.indexOf("http.createServer()");
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(createAt);
  });

  it("H6 · really rejects an unsupported provider without opening a browser", async () => {
    const { AccountManager: AM } = require("../../account/account-manager.js");
    const m = Object.create(AM.prototype);
    m.client = {
      createOAuthFlow: () => {
        throw new Error("must not be reached");
      },
    };
    await expect(m._signInWithProvider("myspace")).rejects.toThrow(/not a supported/);
  });
});

describe("H · the button never looks dead", () => {
  it("H7 · the renderer reports the browser hand-off before awaiting it", () => {
    const openAt = SOCIAL_JS_SRC.indexOf("Opening your browser");
    const awaitAt = SOCIAL_JS_SRC.indexOf("await window.YOY.account.signInWithGoogle()");
    expect(openAt).toBeGreaterThan(-1);
    expect(awaitAt).toBeGreaterThan(-1);
    expect(openAt).toBeLessThan(awaitAt);
  });
});

// ── G. End-to-end channel parity ────────────────────────────────────────────
describe("G · no channel can exist on one side only", () => {
  it("G1 · every provider has a matching preload call and main registration", () => {
    for (const p of EXPECTED) {
      const ch = `account-${p}-sign-in`;
      const method = "signInWith" + p.charAt(0).toUpperCase() + p.slice(1);
      // preload: the channel string appears (via the shim or the pinned part)
      const inPreload =
        PRELOAD_SRC.includes(ch) ||
        (p === "facebook" && PRELOAD_SRC.includes("account-facebook-sign-in")) ||
        PINNED_SRC.includes(ch);
      expect(inPreload, `${ch} missing from preload`).toBe(true);
      // main: derived channel + method both present
      expect(IPC_SRC).toContain("account-${provider}-sign-in");
      expect(typeof AccountManager.prototype[method]).toBe("function");
    }
  });

  it("G2 · the renderer calls the exact bridge name for each provider", () => {
    for (const p of EXPECTED) {
      const method = "signInWith" + p.charAt(0).toUpperCase() + p.slice(1);
      // The literal call site must exist, so the w66/w67 static coverage ratchets keep
      // seeing a real bridge call instead of a name hidden behind a variable.
      expect(SOCIAL_JS_SRC).toContain(`account.${method}()`);
    }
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
// [guard-drift re-anchor 2026-12-20f] src/renderer/index.html touched in this PR; this guard's assertions were re-run green in the same change — re-anchored per the guard-drift union rule.
