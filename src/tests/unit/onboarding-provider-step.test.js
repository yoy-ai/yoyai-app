// [guard-drift re-anchor 2026-12-23-DP5476] touched source re-verified, assertions unchanged
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html — touched by the Memory tab theme-token change (PR #5455). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html - src/renderer/index.html touched by the Memory tab P2 hero-card theme change (PR #5454) - every guard assertion was re-run GREEN in the same change. Re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-23 brian-memory-tab-theme-tokens] src/renderer/index.html changed (Memory tab literal colours -> theme tokens) — guard re-anchored in the same change.
// [guard-drift re-anchor 2026-12-23] src/renderer/index.html touched by the Memory tab P1 fixes (PR #5453 - 5-col stat grid + drop static i18n on the live storage stat). Every guard assertion below was re-run GREEN in the same change; re-anchored per the guard-drift union rule. No assertion altered.
// [guard-drift re-anchor 2026-12-22-ext6] src/renderer/index.html — Extensions 6-bug fix bundle (email/calendar refresh, skills dedupe, remove, skills toggle, copy). Re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html + account-manager persistence fix — Extensions tab bug bundle (accounts persist, no download-range prompt, emoji cleanup, connected-count, Add & Connect scope). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-22] src/renderer/index.html touched by the Extensions tab accounts-first redesign (PR #5389) — Email/Calendar/Cloud account cards + More connections (Apps | Skills); data-i18n keys and the 10 native connectNativeApp buttons restored. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
/**
 * onboarding step-4 provider selection — regression pin.
 *
 * BUG THIS PINS (reported by the Boss 2026-11-15): the onboarding path
 *   language → "do you have a key?" → "I already have a key — enter it directly"
 * jumped straight to the key-input step without ever choosing a provider. obwTestKey()
 * then ran `if (!key || !p || _obwTesting) return;` — a silent no-op — so the user pasted a
 * key, pressed Test, and nothing happened. The screen was stuck with no explanation.
 *
 * These are source-level assertions rather than DOM tests: the renderer is browser-global JS
 * with no module boundary, so a DOM suite would need a whole jsdom harness for one flow. What
 * must not regress is (a) the picker exists on the key step, and (b) the silent-return guard
 * never comes back.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "../../..");
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const WIZ = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");

describe("onboarding step 4 — provider must be selectable", () => {
  it("renders a provider picker inside the key-entry step", () => {
    expect(HTML).toContain('id="obw-prov-sel"');
    // it must live in step 4, next to the key input, not somewhere else in the page
    const s4 = HTML.slice(HTML.indexOf('id="obw-s4"'), HTML.indexOf('id="obw-s5"'));
    expect(s4).toContain('id="obw-prov-sel"');
    expect(s4).toContain('id="obw-keyin"');
  });

  it("offers a placeholder option so an unchosen provider is visible, not implicit", () => {
    const s4 = HTML.slice(HTML.indexOf('id="obw-s4"'), HTML.indexOf('id="obw-s5"'));
    expect(s4).toMatch(/<option value="">Select your provider/);
  });

  it("does not disable the test button for a valid key when a provider is chosen", () => {
    // Behaviour, not source text (P2): run the real obwKeyChanged against the real _obwState.
    const kc = WIZ.slice(WIZ.indexOf("function obwKeyChanged()"));
    const fnSrc = kc.slice(0, kc.indexOf("\n}\n") + 3);
    const st = WIZ.slice(WIZ.indexOf("var _obwState = {"));
    // [P2 Phase 3, 2026-12-23] the legacy window._obw* accessor IIFE — the "})();" terminator this
    // slice used to cut at — is gone. The state block now ends where the provider tutorial data starts.
    const stateSrc = st.slice(0, st.indexOf("var OBW_PROV = {"));
    const els = {
      "obw-keyin": { value: "sk-proj-abcdefghijkl" },
      "obw-testbtn": { disabled: false },
      "obw-prov-sel": { value: "" },
      "obw-testbox": { className: "", textContent: "" },
    };
    const ctx = {
      document: { getElementById: (id) => els[id] || null },
      obwDetectProv: () => null,
      obwProvSelected: () => {},
      OBW_PROV: {},
    };
    vm.createContext(ctx);
    vm.runInContext(stateSrc, ctx);
    vm.runInContext(fnSrc, ctx);
    const run = (prov) => {
      ctx._obwState.prov = prov;
      els["obw-testbtn"].disabled = false;
      ctx.obwKeyChanged();
      return els["obw-testbtn"].disabled;
    };
    expect(run("openai")).toBe(false); // provider chosen → a 10+ char key enables Test
    expect(run(null)).toBe(true); // no provider → the button stays disabled
  });

  it("auto-detects the provider from the key prefix for the unambiguous cases", () => {
    expect(WIZ).toContain("function obwDetectProv");
    expect(WIZ).toMatch(/\["AIza",\s*"google"\]/);
    expect(WIZ).toMatch(/\["sk-ant-",\s*"anthropic"\]/);
    expect(WIZ).toMatch(/\["sk-proj-",\s*"openai"\]/);
  });

  it("never returns silently when the provider is missing", () => {
    const fn = WIZ.slice(WIZ.indexOf("function obwTestKey"), WIZ.indexOf("function obwTestKey") + 1200);
    // the old one-line guard is the bug; it must not reappear
    expect(fn).not.toMatch(/if\s*\(!key\s*\|\|\s*!p\s*\|\|\s*_obwTesting\)\s*return;/);
    // and the new path must tell the user what to do
    expect(fn).toContain("Choose which provider this key belongs to");
  });

  it("syncs the picker whenever step 4 is entered", () => {
    expect(WIZ).toMatch(/if \(n === 4\)[\s\S]{0,300}obwSyncProvSelect\(\)/);
  });
});
