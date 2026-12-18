/**
 * Theme picker UI — the control that was missing (2026-12-01 23:55, Boss order).
 *
 * The defect these pins exist for: applyTheme() shipped five palettes, a theme was persisted to
 * localStorage["YOY-theme"] and restored at boot, all 23 i18n packs carried per_appearance /
 * per_theme / per_appearance_desc — and NOTHING in the UI could reach any of it. One instance
 * (Eric) sat on "sunset" (amber #D97706) against every other agent's default sky blue, with no
 * control anywhere to change it back. A stored setting with no control is a state the user cannot
 * exit, and "why does mine look different and I can't fix it" is exactly the kind of defect that
 * makes a product feel unfinished.
 *
 * These assertions are written against the shipped files, so they fail if the picker is removed,
 * silently unhooked, or drifted away from the palette list it is supposed to control.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel) => readFileSync(join(ROOT, "src", rel), "utf8");

const HTML = read("renderer/index.html");
const PROFILES = read("renderer/js/personality-profiles.js");
// applyTheme() lives in index-tail.js, NOT in personality-profiles.js. Reading the wrong file here
// made the first assertion fail against an empty string — which is exactly the kind of false pin
// that would have shipped a test that proves nothing.
const TAIL = read("renderer/js/index-tail.js");
const CSS = read("renderer/css/main.css");
const PACK_DIR = join(ROOT, "src/renderer/i18n/packs");

describe("theme picker UI — Appearance control in the Personality tab", () => {
  it("renders one swatch per palette that applyTheme() actually implements", () => {
    // The palettes are declared in applyTheme(); the picker must not offer a theme that does not
    // exist (pickTheme falls back to default silently, which reads as "the button does nothing").
    const applyBody = TAIL.slice(TAIL.indexOf("function applyTheme("));
    for (const name of ["default", "dark", "blue", "green", "sunset"]) {
      expect(applyBody).toMatch(new RegExp(`\\b${name}\\s*:\\s*\\{`));
      expect(HTML).toContain(`data-theme="${name}"`);
    }
  });

  it("every swatch is wired to pickTheme with its own theme id", () => {
    const buttons = HTML.match(/<button[^>]*class="theme-btn"[^>]*>/g) || [];
    expect(buttons.length).toBe(5);
    for (const name of ["default", "dark", "blue", "green", "sunset"]) {
      expect(HTML).toContain(`onclick="pickTheme('${name}', this)"`);
    }
    // a swatch without its data-theme cannot be re-marked active after a relaunch
    for (const b of buttons) expect(b).toMatch(/data-theme="[a-z]+"/);
  });

  it("the picker is inside the Personality tab, after the language block, before Custom System Prompt", () => {
    const tabStart = HTML.indexOf('id="content-personality"');
    const pickerAt = HTML.indexOf('id="theme-picker"');
    const langAt = HTML.indexOf('id="p-response-lang-mode"');
    const customAt = HTML.indexOf('id="p-custom-system-prompt"');
    expect(tabStart).toBeGreaterThan(-1);
    expect(pickerAt).toBeGreaterThan(tabStart);
    // [2026-12-05 Boss order] Appearance moved to the TOP of the Personality tab for
    // discoverability — supersedes the 2026-12-01 "language first, appearance low" order.
    expect(pickerAt).toBeLessThan(langAt);
    // ...and above the advanced custom-prompt field rather than after it.
    expect(pickerAt).toBeLessThan(customAt);
  });

  it("restores the active swatch from the same key boot applies, and stays in sync on pick", () => {
    // Same storage key both halves: boot reads it, the picker highlights it.
    expect(PROFILES).toContain('localStorage.getItem("YOY-theme")');
    expect(PROFILES).toContain("function syncThemeUI(");
    expect(PROFILES).toContain("window.syncThemeUI = syncThemeUI;");
    // picking must run the sync too (aria-checked has to follow the click, not only the ring)
    const pick = PROFILES.slice(PROFILES.indexOf("function pickTheme("), PROFILES.indexOf("function toggleChip("));
    expect(pick).toContain("applyTheme(theme)");
    expect(pick).toContain("syncThemeUI()");
    // and the panel is marked correctly on load, not only after a click
    expect(PROFILES).toMatch(/DOMContentLoaded", _syncThemeOnReady|else _syncThemeOnReady\(\);/);
  });

  it("hydrated state is colour-independent (aria-checked + ring, not colour alone)", () => {
    expect(PROFILES).toContain('b.setAttribute("aria-checked"');
    expect(CSS).toContain(".theme-btn.active");
    expect(CSS).toContain(".theme-btn:focus-visible");
    // swatches must render from their own colour token, never a hard-coded global primary
    expect(HTML).toMatch(/--swatch: #[0-9a-f]{6}/i);
    expect(CSS).toContain("var(--swatch");
  });

  it("uses existing i18n keys that resolve in every pack (no new untranslated strings)", () => {
    for (const key of ["per_appearance", "per_theme", "per_appearance_desc"]) {
      expect(HTML).toContain(`data-i18n="${key}"`);
      for (const f of readdirSync(PACK_DIR).filter((f) => f.endsWith(".js"))) {
        const pack = readFileSync(join(PACK_DIR, f), "utf8");
        expect(pack, `${f} is missing ${key}`).toContain(`${key}:`);
      }
    }
  });
});
