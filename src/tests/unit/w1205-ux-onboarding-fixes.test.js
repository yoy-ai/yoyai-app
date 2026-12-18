"use strict";
/**
 * [2026-12-05 Boss field report 17:35] Onboarding UX — three fixes pinned.
 *
 * 1. (A) The legacy lang-picker modal is GONE from index.html. It was root
 *    cause #1 of "language selection asked twice": the old modal auto-showed
 *    (lpAutoShow, 400ms after DOMContentLoaded), then wizard Step 1 asked
 *    again. The wizard owns language selection now — one prompt, ever.
 * 2. (A2) obwApplyLangAndNext PERSISTS the pick via window.setUiLanguage
 *    (userPicked: true) instead of paint-only applyI18n — root cause #2:
 *    a restart landed on English and re-triggered the ask.
 * 3. (B) Step 2 "More providers" chips render the registry option label
 *    (the same string the API tab ships) instead of raw unreadable ids.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "..", "renderer", "index.html"), "utf8");
const wiz = fs.readFileSync(path.join(__dirname, "..", "..", "renderer", "js", "onboarding-wizard.js"), "utf8");

test("A: legacy lang-picker modal is fully removed from index.html", () => {
  assert.ok(!html.includes("lang-picker-modal"), "lang-picker-modal must not exist");
  assert.ok(!html.includes("lpAutoShow"), "lpAutoShow auto-show trigger must not exist");
  assert.ok(!html.includes("lpConfirm"), "lpConfirm handler must not exist");
  assert.ok(!html.includes('id="lpApply"'), "lpApply element must not exist");
  assert.ok(!html.includes("YOY-lang-picked"), "modal localStorage gate must not exist (wizard owns persistence)");
});

test("A2: wizard language pick persists through the real pipeline", () => {
  assert.ok(
    /setUiLanguage\(\s*_obwLang\s*,\s*\{[^}]*userPicked:\s*true/.test(wiz),
    "obwApplyLangAndNext must persist via setUiLanguage(_obwLang, { userPicked: true })",
  );
  assert.ok(
    !/applyI18n\(_obwLang\);\s*\n\s*\}\s*catch/.test(wiz),
    "paint-only applyI18n(_obwLang) must not be the primary persistence path",
  );
});

test("B: provider chips read the registry option label, not raw ids", () => {
  assert.ok(
    /var label = \(reg\.options\[r\]\.textContent \|\| rid\)/.test(wiz),
    "extras chips must read the registry option label",
  );
  assert.ok(wiz.includes("(label || rid)"), "chips fall back to id only when the label is empty");
});

test("guard rail: wizard Step 1 (language) still exists and is functional", () => {
  assert.ok(/Step order \(1-based\): 1 language/.test(wiz), "wizard Step 1 must still be the language step");
  assert.ok(wiz.includes("function obwPickLang"), "obwPickLang must still be defined");
});
