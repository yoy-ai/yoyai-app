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
    // the guard must consult _obwProv, i.e. the provider is part of the enable condition
    expect(WIZ).toMatch(/btn\.disabled\s*=\s*key\.length\s*<\s*10\s*\|\|\s*!_obwProv/);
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
