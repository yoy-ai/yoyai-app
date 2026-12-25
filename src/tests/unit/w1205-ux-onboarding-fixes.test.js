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
const vm = require("node:vm");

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
  // Behaviour, not source text (P2): RUN the real obwApplyLangAndNext against the real
  // _obwState and prove the pick is PERSISTED through window.setUiLanguage(..., userPicked).
  const start = wiz.indexOf("function obwApplyLangAndNext");
  assert.ok(start > -1, "obwApplyLangAndNext must exist");
  const fnSrc = wiz.slice(start, wiz.indexOf("\n}\n", start) + 3);
  const st = wiz.slice(wiz.indexOf("var _obwState = {"));
  // [P2 Phase 3, 2026-12-23] the legacy window._obw* accessor IIFE — the "})();" terminator this
  // slice used to cut at — is gone. The state block now ends where the provider tutorial data starts.
  const stateSrc = st.slice(0, st.indexOf("var OBW_PROV = {"));
  const calls = [];
  const chip = { getAttribute: () => "obwPickLang(this, 'zh')" };
  const ctx = {
    document: { querySelectorAll: () => [chip], getElementById: () => null },
    window: {},
    console,
    obwGo: () => {},
  };
  ctx.window.setUiLanguage = (lang, opts) => calls.push({ lang, opts });
  vm.createContext(ctx);
  vm.runInContext(stateSrc, ctx);
  vm.runInContext(fnSrc, ctx);
  ctx._obwState.lang = "zh";
  ctx.obwApplyLangAndNext();
  assert.equal(calls.length, 1, "the pick must persist through window.setUiLanguage");
  assert.equal(calls[0].lang, "zh");
  assert.equal(calls[0].opts.userPicked, true, "an explicit pick must be marked userPicked");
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
