#!/usr/bin/env node
/**
 * T2-BA — Onboarding wizard BEHAVIOURAL test (debt queue: src/renderer/js/onboarding-wizard.js, score 5.0)
 *
 * Why: the #3086 fix shipped with STATIC tests only (element exists, source contains a string)
 * and the dropdown's inline handler was never exported to window — clicking it threw a
 * ReferenceError and the user reported "the link doesn't work". Static assertions cannot
 * catch that class of bug. This file DRIVES the wizard instead:
 *
 *   open → pick language → click a provider card (real inline onclick) → tutorial →
 *   Step 4 → CHANGE the provider dropdown (real inline onchange) → model picker populates →
 *   pick a NON-default model → type key (real inline oninput) → real health-check path →
 *   Save & Finish → assert the USER-CHOSEN model reaches window.YOY.saveApiKeys payload.
 *
 * Acceptance criterion (from the debt row): the suite must FAIL if
 * `window.obwProvSelected = obwProvSelected;` is removed — we prove it by mutating the
 * source in-memory: the dropdown's inline onchange then throws the EXACT #3086-class
 * "obwProvSelected is not defined" ReferenceError, surfaced through the virtualConsole
 * exactly as it surfaces in the real renderer.
 *
 * DOM: contract-faithful subset of src/renderer/index.html#L16356-16480 (same ids,
 * same inline onclick/onchange/oninput wiring, model-sel ships the "Automatic" default
 * option exactly like production, .obw-prov-grid filled by the wizard's own boot IIFE).
 * jsdom runScripts:"dangerously" so INLINE handlers actually execute — outside-only
 * would compile no onclick attributes and the whole drive would be theatre.
 * jsdom 29 — resolved from this repo, falling back to the shared /YOY/source install
 * (same pattern as v7-9-offline-queue.test.js).
 *
 * Run: node scripts/chat-link-rig/onboarding-wizard-behavioural.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const WIZARD = path.join(__dirname, "..", "..", "src", "renderer", "js", "onboarding-wizard.js");

let jsdom;
try {
  jsdom = require(path.join(__dirname, "..", "..", "node_modules", "jsdom"));
} catch (_e) {
  jsdom = require("/Users/macmini1/YOY/source/node_modules/jsdom");
}
const { JSDOM, VirtualConsole } = jsdom;

/* Contract-faithful wizard markup (ids + inline wiring mirror index.html). */
const MARKUP = `
<div id="onboarding-modal">
  <div class="obw-card">
    <button class="obw-close" onclick="obwDismiss()" title="Close">✕</button>
    <div class="obw-step obw-step-lang active" id="obw-s1">
      <div class="obw-lang-row">
        <button class="obw-lang-chip sel" onclick="obwPickLang(this,'en')">English</button>
        <button class="obw-lang-chip" onclick="obwPickLang(this,'zh-HK')">繁體中文</button>
      </div>
      <button class="obw-btn obw-btn-primary" onclick="obwApplyLangAndNext()">Continue</button>
    </div>
    <div class="obw-step" id="obw-s2">
      <div class="obw-prov-grid" id="obw-prov-grid"><!-- built by onboarding-wizard.js boot IIFE --></div>
      <div class="obw-btn-row">
        <button class="obw-btn" onclick="obwGo(1)">Back</button>
        <button class="obw-btn obw-btn-primary" id="obw-prov-next" onclick="obwGo(3)" disabled>Next</button>
      </div>
    </div>
    <div class="obw-step" id="obw-s3">
      <h2 id="obw-tut-title"></h2>
      <div class="obw-tut-steps" id="obw-tut-steps"></div>
      <div class="obw-tut-hint" id="obw-tut-hint"></div>
      <div class="obw-btn-row">
        <button class="obw-btn" onclick="obwGo(2)">Back</button>
        <button class="obw-btn obw-btn-primary" onclick="obwGo(4)">I already have a key →</button>
      </div>
    </div>
    <div class="obw-step" id="obw-s4">
      <div class="obw-key-desc" id="obw-key-desc"></div>
      <select id="obw-prov-sel" onchange="obwProvSelected(this.value)"></select>
      <select id="obw-model-sel"><option value="">Automatic (YOY picks the best model)</option></select>
      <input class="obw-key-input" id="obw-keyin" type="password" placeholder="Paste your key here…" oninput="obwKeyChanged()">
      <div class="obw-test-result" id="obw-testbox"></div>
      <button class="obw-btn" id="obw-testbtn" onclick="obwTestKey()" disabled>⚡ Test key</button>
      <button class="obw-btn obw-btn-primary" id="obw-finish-btn" onclick="obwFinish()" disabled>⚡ Save &amp; Finish</button>
    </div>
    <div class="obw-step" id="obw-s5">
      <div id="obw-done-provider"></div>
    </div>
  </div>
</div>`;

let failures = 0;
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}
const errText = (e) => String((e && e.detail && e.detail.message) || (e && e.message) || e);

function runWizard(removeExport) {
  const src = fs.readFileSync(WIZARD, "utf8");
  const ANCHOR = "window.obwProvSelected = obwProvSelected;";
  let code = src;
  if (removeExport) {
    if (src.indexOf(ANCHOR) === -1) {
      throw new Error("MUTATION ANCHOR NOT FOUND — export line changed; update this test's anchor");
    }
    code = src.replace(ANCHOR, "/* T2-BA mutation: provider-dropdown export removed */");
  }
  const vc = new VirtualConsole();
  const errors = [];
  vc.on("jsdomError", (e) => errors.push(e));
  const dom = new JSDOM(MARKUP, {
    url: "http://localhost/",
    runScripts: "dangerously", // inline onclick/onchange/oninput attributes must actually run
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  const win = dom.window;
  win.__YOY_BRAND__ = { region: "global" };
  win.DEFAULT_MODELS = {
    google: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    ],
  };
  win.YOY = {
    loadApiKeys: async () => [],
    saveApiKeys: async (arr) => {
      win.__saved = arr;
      return true;
    },
    apiHealthCheckNow: async () => ({ ok: true, model: "stub" }),
    openExternal: () => {},
  };
  win.eval(code);
  return { win, doc: win.document, errors };
}

/* ── Test 1: full behavioural drive — click → dropdown → model → key → save payload ── */
async function testFullFlow() {
  const { win, doc, errors } = runWizard(false);
  const $ = (id) => doc.getElementById(id);

  win.obwOpenWizard();
  assert($("obw-s1").classList.contains("active"), "wizard opens at step 1");

  win.obwApplyLangAndNext();
  assert($("obw-s2").classList.contains("active"), "language apply advances to step 2");

  const card = doc.querySelector(".obw-prov-card");
  assert(card, "wizard boot built the provider grid");
  card.dispatchEvent(new win.Event("click", { bubbles: true }));
  assert(!$("obw-prov-next").disabled, "clicking a provider card enables Next");

  $("obw-prov-next").dispatchEvent(new win.Event("click", { bubbles: true }));
  assert($("obw-s3").classList.contains("active"), "Next advances to tutorial (step 3)");
  assert(
    $("obw-tut-title").textContent.indexOf("Google Gemini") !== -1,
    "tutorial rendered for the picked provider"
  );

  win.obwGo(4); // "I already have a key →" (same inline onclick path)
  assert($("obw-s4").classList.contains("active"), "step 4 (key entry) reached");
  assert($("obw-prov-sel").value === "google", "provider dropdown synced from tutorial path");
  assert($("obw-model-sel").options[0].value === "", "model picker starts in Automatic default state");

  // THE BEHAVIOUR THAT MATTERS: the user touches the provider dropdown (inline onchange
  // → obwProvSelected → model picker populates), then picks a NON-default model.
  $("obw-prov-sel").dispatchEvent(new win.Event("change", { bubbles: true }));
  assert($("obw-model-sel").options.length === 2, "model picker populated with real models on dropdown change");
  assert($("obw-model-sel").value === "gemini-2.5-flash", "recommended model preselected by default");

  $("obw-model-sel").value = "gemini-2.5-pro";
  $("obw-model-sel").dispatchEvent(new win.Event("change", { bubbles: true }));
  $("obw-keyin").value = "AIzaSyBehavioural1234567890";
  $("obw-keyin").dispatchEvent(new win.Event("input", { bubbles: true }));
  assert(!$("obw-testbtn").disabled, "Test button enabled after key entry");

  win.obwTestKey();
  await tick(60);
  assert(
    $("obw-testbox").className.indexOf("obw-test-ok") !== -1,
    "health-check path reported success: " + JSON.stringify($("obw-testbox").textContent)
  );
  assert(!$("obw-finish-btn").disabled, "Save & Finish unlocked after successful test");

  await win.obwFinish();
  const saved = win.__saved;
  assert(Array.isArray(saved) && saved.length === 1, "saveApiKeys called exactly once");
  const payload = saved[0];
  assert(payload.model === "gemini-2.5-pro", "USER-CHOSEN model reaches save payload (got: " + payload.model + ")");
  assert(payload.provider === "google", "payload provider correct (got: " + payload.provider + ")");
  assert(payload.key === "AIzaSyBehavioural1234567890", "payload key correct");
  assert(payload.smartRoute === true, "payload keeps smartRoute flag");
  assert(String(payload.label).indexOf("(onboarding)") !== -1, "payload labelled as onboarding entry");
  assert(win.localStorage.getItem("YOY-onboarding-dismissed") === "1", "dismissal flag persisted");
  assert($("obw-s5").classList.contains("active"), "wizard reached the done step");
  assert(errors.length === 0, "no runtime errors during the happy path: " + errors.map(errText).join(" | "));
}

/* ── Test 2: the acceptance criterion — removing the window export MUST fail ── */
function testExportMutationRedLine() {
  const { win, doc, errors } = runWizard(true);
  win.obwOpenWizard();
  win.obwGo(4); // direct jump — the "link doesn't work" #3086 path
  const sel = doc.getElementById("obw-prov-sel");
  sel.value = "deepseek";
  sel.dispatchEvent(new win.Event("change", { bubbles: true }));
  // Inline handler errors surface on the virtualConsole (jsdomError), like the real renderer.
  const refErr = errors.find((e) => /obwProvSelected is not defined/.test(errText(e)));
  assert(
    refErr,
    "MUTATION: removing window.obwProvSelected must break the dropdown (got errors: " +
      errors.map(errText).join(" | ") +
      ")"
  );
  console.log("  mutation failure message → " + errText(refErr));
}

/* ── Test 3: with the export present, the same change event drives provider state ── */
function testExportPresentGreenPath() {
  const { win, doc, errors } = runWizard(false);
  win.obwGo(4);
  const sel = doc.getElementById("obw-prov-sel");
  sel.value = "deepseek";
  sel.dispatchEvent(new win.Event("change", { bubbles: true }));
  assert(
    doc.getElementById("obw-key-desc").textContent.indexOf("DeepSeek") !== -1,
    "dropdown selection drives provider copy/state"
  );
  assert(errors.length === 0, "export present → zero handler errors: " + errors.map(errText).join(" | "));
}

(async function main() {
  const tests = [
    ["full behavioural flow (click → dropdown → model → key → save payload)", testFullFlow],
    ["RED LINE: export removal breaks dropdown (mutation reproduces #3086)", testExportMutationRedLine],
    ["export present: change event drives provider state", testExportPresentGreenPath],
  ];
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log("PASS — " + name);
    } catch (e) {
      failures++;
      console.log("FAIL — " + name + "\n        " + e.message);
    }
  }
  console.log(failures === 0 ? "\nALL BEHAVIOURAL TESTS PASS" : "\n" + failures + " TEST(S) FAILED");
  process.exit(failures === 0 ? 0 : 1);
})();
