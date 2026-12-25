// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23 index.html / PR #5453] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/js/onboarding-wizard.js touched by the P2 Phase 3 single state owner (isConfigured predicate + declared step machine + legacy window._obw* flag removal, PR #5441) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/i18n/packs/*.js touched by the Settings UI-copy i18n gap fix (extensions-tab data-i18n wiring + 5 new ext_* keys in all 23 packs) — this guard re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the UX a11y cleanup (hamburger aria-label/aria-expanded, one-Esc-closes-one-thing, .tab CSS dedupe + focus ring) — this guard was re-run green in the same change (36 files / 377 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the onboarding startup-defaults fix (PR #5303) — the guard's assertions were re-run green in the same change (33 guard files); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html touched by the settings-tab ARIA roles/aria-selected (a11y) + hamburger Cmd shortcut fix (PR #5301) — this guard was re-run green in the same change (33 guard files pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/renderer/index.html + src/renderer/js/onboarding-wizard.js touched by the onboarding step-5 select-all toggle + background component install (PR #5293) — the guard's assertions were re-run green in the same change (34 guard files / 376 tests pass); re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/renderer/index.html touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
/**
 * FR-UNLOCK (2026-12-20) — fresh-install first run was a dead end.
 *
 * WHY: a fresh install has no config.security, so src/main/security-gate.js defaults it to
 * { lockedMode: true } -> isToolAllowed() returns false -> _collectToolsForRequest()
 * (src/main/ai-chat-helpers.js) returns null because
 *   _webSearchEnabled = !sec.lockedMode && ...
 * so ZERO tool definitions reach the model. The onboarding wizard never mentioned the lock
 * (grep for security/lockedMode/unlock in onboarding-wizard.js found only an "unlocks" in an
 * API-key benefits sentence), and the done screen (index.html #obw-s5) told the user
 * "You're all set! Your AI is ready — start using it right now" with the hints
 * "Drop in a file" and "Search the web" — both gated on lockedMode, so both failed silently.
 *
 * WHAT: the done step now carries an unlock row (explicit user click) wired to
 * obwUnlockPcTools(), which turns Safe Mode off, records consent, switches the 5 core
 * capability toggles on, persists through saveSecurity(), refreshes the active banner and
 * hides the row.
 *
 * This suite pins (a) the HTML row lives inside #obw-s5, (b) the function is exported for
 * the inline onclick, (c) the behaviour against a fake DOM, (d) the premise it exists for
 * is still true (security-gate still defaults to lockedMode: true).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const GATE = fs.readFileSync(path.join(ROOT, "src/main/security-gate.js"), "utf8");

const EXPORT_LINE = "window.obwUnlockPcTools = obwUnlockPcTools;";

/** Slice the function + its export line out of the browser-global file and evaluate it for real. */
function loadUnlockFn() {
  const start = WIZ.indexOf("function obwUnlockPcTools(");
  expect(start).toBeGreaterThan(-1);
  const exportIdx = WIZ.indexOf(EXPORT_LINE, start);
  expect(exportIdx).toBeGreaterThan(-1);
  const src = WIZ.slice(start, exportIdx + EXPORT_LINE.length);

  const sandbox = { window: {} };
  const makeEl = (checked = false) => ({ checked, style: {} });
  const els = {
    "security-locked-mode": makeEl(true),
    "agent-mode-consent": makeEl(false),
    "file-access": makeEl(false),
    "shell-commands-enabled": makeEl(false),
    "desktop-automation-enabled": makeEl(false),
    "software-control-apps-enabled": makeEl(false),
    "browser-control-user-toggle": makeEl(false),
    "obw-unlock-row": makeEl(false),
  };
  sandbox.document = { getElementById: (id) => els[id] || null };
  const saves = [];
  sandbox.saveSecurity = (ev, opts) => {
    saves.push(opts);
    return Promise.resolve();
  };
  const noop = () => {};

  const fn = new Function(
    "window",
    "document",
    "console",
    "toggleLockedMode",
    "onAgentModeConsentChange",
    "updateSecurityBanner",
    "showToast",
    "saveSecurity",
    `${src}\nreturn obwUnlockPcTools;`,
  )(sandbox.window, sandbox.document, console, noop, noop, noop, noop, sandbox.saveSecurity);
  return { fn, els, saves, window: sandbox.window };
}

describe("FR-UNLOCK — fresh-install done step can actually turn tools on", () => {
  it("has an unlock row inside the done step (#obw-s5), not elsewhere", () => {
    const s5 = HTML.indexOf('id="obw-s5"');
    expect(s5).toBeGreaterThan(-1);
    const row = HTML.indexOf('id="obw-unlock-row"');
    expect(row).toBeGreaterThan(s5);
    expect(row - s5).toBeLessThan(4000); // same card, not a later screen
    expect(HTML).toContain('onclick="obwUnlockPcTools()"');
    // the misleading promise must be qualified where the user reads it
    expect(HTML.match(/Safe Mode is ON by default/g) || []).toHaveLength(1);
  });

  it("exports obwUnlockPcTools for the inline onclick", () => {
    expect(WIZ).toContain(EXPORT_LINE);
  });

  it("turns Safe Mode off, records consent, enables the 5 core tools and persists", async () => {
    const { fn, els, saves, window } = loadUnlockFn();
    fn();
    expect(els["security-locked-mode"].checked).toBe(false);
    expect(els["agent-mode-consent"].checked).toBe(true);
    for (const id of [
      "file-access",
      "shell-commands-enabled",
      "desktop-automation-enabled",
      "software-control-apps-enabled",
      "browser-control-user-toggle",
    ]) {
      expect(els[id].checked, id).toBe(true);
    }
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual({ silent: true });
    expect(els["obw-unlock-row"].style.display).toBe("none");
    expect(typeof window.obwUnlockPcTools).toBe("function");
  });

  it("premise still holds: a fresh install is locked by default", () => {
    // if this ever flips, the unlock row becomes dead weight and the test should be revisited
    expect(GATE).toContain("config.security || { lockedMode: true }");
    expect(GATE).toContain("if (sec.lockedMode) return false;");
  });
});
