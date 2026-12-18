/**
 * obw-first-impression.test.js — pins Boss's onboarding field report (2026-11-22 23:13).
 *
 * FIELD REPORT (Boss, first-impression directive): four defects on the very first screen of
 * the product —
 *   F1  language step: only 12 of 23 i18n packs offered, and Chinese variants were labelled
 *       by REGION (香港/台灣 flags) instead of by SCRIPT (繁體/简体/廣東話).
 *   F2  "I already have a key" picker offered only the curated six providers while the API
 *       tab registry offers 32 — a user with any other key had no way to pick it.
 *   F3  the wizard brand mark was plain text "YOY", not the official logo asset.
 *   F4  "Skip for now" could be immediately undone: the async first-run boot hook that was
 *       already in flight re-showed the modal after dismissal, so Skip read as broken.
 *
 * CONTRACT: the onboarding wizard must offer every language the app can actually speak,
 * name Chinese variants by script, sync its provider picker to the API-tab registry,
 * display the official logo, and never re-show a modal the user dismissed.
 *
 * Run: node src/tests/unit/obw-first-impression.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../../");
const html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const obw = fs.readFileSync(path.join(ROOT, "src/renderer/js/onboarding-wizard.js"), "utf8");
const ct = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-tab.js"), "utf8");

/* F1 — every shipped i18n pack must be choosable in step 1 */
const PACKS_DIR = path.join(ROOT, "src/renderer/i18n/packs");
const packs = fs.readdirSync(PACKS_DIR).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
test(`F1: step-1 offers all ${packs.length} shipped languages`, () => {
  for (const lang of packs) {
    assert.ok(
      html.includes(`obwPickLang(this,'${lang}')`),
      `language chip for ${lang} must exist (pack ships but was not offered)`,
    );
  }
});
test("F1: exactly one chip per pack — no duplicates, no strays", () => {
  const picks = html.match(/obwPickLang\(this,'[^']+'\)/g) || [];
  assert.strictEqual(picks.length, packs.length, `expected ${packs.length} chips, saw ${picks.length}`);
});
test("F1: Chinese variants are named by SCRIPT, not by region", () => {
  assert.ok(html.includes("繁體中文"), "traditional must be named 繁體中文");
  assert.ok(html.includes("简体中文"), "simplified must be named 简体中文");
  assert.ok(html.includes("廣東話"), "cantonese must be named 廣東話");
  const zhBlock = html.slice(html.indexOf("obwPickLang(this,'zh-HK')"), html.indexOf("obwPickLang(this,'ja')"));
  assert.ok(!zhBlock.includes("🇭🇰") && !zhBlock.includes("🇨🇳") && !zhBlock.includes("🇹🇼"),
    "Chinese script choices must not carry region flags");
});

/* F2 — step-4 provider picker mirrors the API tab registry */
test("F2: picker syncs from the API-tab registry, not a hardcoded six", () => {
  const fn = obw.slice(obw.indexOf("function obwPopulateProvSelect"), obw.indexOf("function obwProvSelected"));
  assert.ok(fn.includes('"new-key-provider"'), "picker must read the API-tab registry select");
});
test("F2: registry providers beyond the curated six must not dead-end", () => {
  assert.ok(!/return OBW_PROV\[OBW_KEY_PREFIX\[i\]\[1\]\] \? OBW_KEY_PREFIX\[i\]\[1\] : null;/.test(obw),
    "prefix detection must keep registry-only providers (openrouter/groq), not null them");
  const selFn = obw.slice(obw.indexOf("function obwProvSelected"));
  assert.ok(selFn.includes("|| { ph:"), "unknown provider must fall back to generic copy, not crash");
});

/* F3 — official logo, not plain text */
test("F3: wizard brand mark uses the official logo asset", () => {
  const brand = html.slice(html.indexOf('class="obw-brand-logo"'), html.indexOf("obw-progress-wrap"));
  assert.ok(brand.includes("yoy-logo-icon.png"), "brand logo must render the official icon asset");
  assert.ok(!/<div class="obw-brand-logo">YOY<\/div>/.test(html), "plain-text YOY mark is non-compliant");
});

/* F4 — skip must stick */
test("F4: first-run boot hook never re-shows a modal the user dismissed", () => {
  const fn = ct.slice(ct.indexOf("async function checkFirstRunOnboarding"), ct.indexOf("showOnboardingModal();"));
  assert.ok(fn.includes('classList.contains("obw-show")'),
    "boot hook must bail when the modal is already shown (skip race)");
});
