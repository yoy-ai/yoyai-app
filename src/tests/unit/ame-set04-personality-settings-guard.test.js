/**
 * AME SET-04 — Personality tab guards (2026-11-03).
 *
 * Each assertion pins a defect that was live in the deployed tree:
 *  1. Boot restore only wrote the hidden `p-comm-style` field, so after a restart
 *     the tab showed "Efficient" highlighted (and hid the "Saves Tokens" badge)
 *     even when the stored style was Balanced/Expressive. The visual sync must go
 *     through syncCommStyleUI(), and that helper must never touch the tone sliders.
 *  2. "Run Test" reset the button label with a hard-coded English string,
 *     discarding the data-i18n="per_run_test" translation.
 *  3. The emoji slider runs 0..5 but the relay fallback prompt only had 5 levels,
 *     so position 5 (Expressive) injected a literal "undefined" line.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, "src", rel), "utf8");

describe("AME SET-04 — personality tab (comm-style restore, test button i18n, emoji levels)", () => {
  it("boot restore syncs the comm-style UI instead of only the hidden field", () => {
    const src = read("renderer/js/settings-loaders.js");
    expect(src).toContain("function syncCommStyleUI(");
    // the loader must call the visual helper for the saved style
    expect(src).toMatch(/syncCommStyleUI\(\s*p\.commStyle\s*\|\|\s*["']efficient["']\s*\)/);
    // and must NOT be back to a hidden-field-only restore
    expect(src).not.toMatch(/set\(\s*["']p-comm-style["']/);
  });

  it("syncCommStyleUI is visual-only — it never applies the slider presets", () => {
    const src = read("renderer/js/settings-loaders.js");
    const start = src.indexOf("function syncCommStyleUI(");
    const end = src.indexOf("function ", start + "function syncCommStyleUI(".length);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body).not.toContain("sliderPresets");
    expect(body).not.toMatch(/getElementById\(['"]p-(length|formality|emoji)['"]\)/);
    expect(body).toContain("style-desc");
    expect(body).toContain("style-efficiency-badge");
    expect(body).toContain("p-comm-style");
  });

  it("setCommStyle still applies the slider presets (user click path)", () => {
    const src = read("renderer/js/personality-settings.js");
    const start = src.indexOf("function setCommStyle(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("function ", start + "function setCommStyle(".length);
    const body = src.slice(start, end > start ? end : start + 4000);
    // setCommStyle moved to personality-settings.js during the renderer split and
    // updates the visual state inline (buttons + desc + badge + hidden field)
    // instead of calling the helper. Same guarantee, different shape.
    expect(body).toContain("sliderPresets");
    expect(body).toContain("p-length");
    expect(body).toContain("style-desc");
    expect(body).toContain("p-comm-style");
  });

  it("profile load also restores the comm-style UI visually", () => {
    const src = read("renderer/js/personality-profiles.js");
    expect(src).toMatch(/syncCommStyleUI\(p\.commStyle\s*\|\|\s*["']efficient["']\)/);
  });

  it('"Run Test" label is restored through the i18n helper, not hard-coded English', () => {
    const src = read("renderer/js/personality-profiles.js");
    const start = src.indexOf("async function testPersonalityLive(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("// Clear chatroom history", start);
    const body = src.slice(start, end > start ? end : start + 4000);
    expect(body).toContain('window.t("per_run_test"');
    expect(body).not.toMatch(/btn\.textContent\s*=\s*["']Run Test["']/);
  });

  it("relay fallback prompt covers every emoji slider position (0..5) without 'undefined'", () => {
    const { buildPersonalityPrompt } = require(path.join(ROOT, "src/chatroom/personality-prompt.js"));
    const seen = new Set();
    for (let emoji = 0; emoji <= 5; emoji++) {
      const prompt = buildPersonalityPrompt({ emoji, mode: "normal", length: 3, formality: 3 });
      expect(prompt).not.toMatch(/\bundefined\b/);
      const line = prompt.split("\n").find((l) => /emoji/i.test(l) && l.trim().length > 4);
      expect(line).toBeTruthy();
      seen.add(line.trim());
    }
    expect(seen.size).toBe(6);
  });
});
