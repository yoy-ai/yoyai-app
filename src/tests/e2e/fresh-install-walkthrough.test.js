#!/usr/bin/env node
/**
 * LAUNCH READINESS — FIRST-RUN WALKTHROUGH  (debt queue row 13.0)
 * ===============================================================
 * The first run is the only experience a brand-new user has, and until now it was
 * verified by hand: boot the app, click five steps, squint at step 5, close it.
 * Nothing proved that an EMPTY data dir reaches the done state, or that the
 * c409cdcf1 honesty fix (step 5 may claim only what a real test measured) still
 * holds once the wizard is driven through its real click path instead of a pure
 * function pulled out of the file by regex.
 *
 * WHAT IS REAL HERE (this is the point — not a reimplementation):
 *   - src/renderer/index.html           parsed by jsdom, byte-for-byte
 *   - onboarding-wizard.js              the real module, real obw* functions
 *   (the legacy 4-page welcome card was deleted on 2026-12-12 — the wizard is the only first-run surface)
 *   - the data root                      a real EMPTY temp dir on disk; keys are
 *                                        read/written to disk through the stub,
 *                                        so "empty → done" is proven on the fs
 *
 * WHAT IS STUBBED (the host boundary only, exactly what preload would expose):
 *   window.YOY.loadApiKeys / saveApiKeys   → keys.json inside the temp data root
 *   window.YOY.apiHealthCheckNow           → a real provider 401 for the bogus key
 *   window.YOY.openExternal, window.yoyBridge.getEntitlementMeter
 * No wizard behaviour is stubbed, faked or copied.
 *
 * DONE (queue definition): runs from an empty dir to the done state with zero
 * console errors, TWICE.
 *
 * Run: node --test src/tests/e2e/fresh-install-walkthrough.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const HTML_PATH = path.join(ROOT, "src/renderer/index.html");
const WIZ_PATH = path.join(ROOT, "src/renderer/js/onboarding-wizard.js");

/** The key the "provider says 401" path is driven with. Never a real credential. */
const BOGUS_KEY = "sk-bogus-0000000000000000";

/** A data root that is provably empty when the walkthrough begins. */
function makeEmptyDataRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-firstrun-"));
  const entries = fs.readdirSync(dir);
  assert.deepEqual(entries, [], `fresh data root must be empty, found: ${entries.join(", ")}`);
  return dir;
}

/** Let queued promise callbacks (the health-check round trip) settle. */
async function flush(times = 6) {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}

/**
 * Boot the real renderer against a real empty data root.
 * Everything the wizard touches is production code; only IPC is a stub.
 */
function bootRenderer(dataRoot) {
  const consoleErrors = [];
  const html = fs.readFileSync(HTML_PATH, "utf8");

  const dom = new JSDOM(html, {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const doc = w.document;

  // Capture every console.error / uncaught error the real code emits.
  w.console.error = (...args) => consoleErrors.push(args.map((a) => String(a)).join(" "));
  w.addEventListener("error", (e) => consoleErrors.push(`uncaught: ${e.message}`));
  const unhandled = [];
  w.addEventListener("unhandledrejection", (e) => unhandled.push(String(e.reason)));

  // ---- host boundary: the preload surface, nothing more -------------------
  const keysFile = path.join(dataRoot, "keys.json");
  const diskWrites = [];
  const readKeys = () => {
    try {
      return JSON.parse(fs.readFileSync(keysFile, "utf8"));
    } catch (_) {
      return []; // no file yet — exactly what a first run sees
    }
  };

  w.YOY = {
    loadApiKeys: async () => readKeys(),
    saveApiKeys: async (arr) => {
      fs.writeFileSync(keysFile, JSON.stringify(arr, null, 2));
      diskWrites.push(arr.length);
      return { ok: true };
    },
    // Real health-check shape: a bad key is rejected by the provider, not by us.
    apiHealthCheckNow: ({ keyEntry }) => {
      const key = String((keyEntry && keyEntry.key) || "");
      if (key.startsWith("sk-bogus")) {
        return Promise.reject(new Error("401 Unauthorized — the provider rejected this key"));
      }
      return Promise.resolve({ ok: true, healthy: true, model: "gemini-2.5-flash" });
    },
    openExternal: () => {},
  };
  // Empty gate payload: a brand-new install with nothing configured.
  w.yoyBridge = { getEntitlementMeter: () => ({}) };

  // ---- real production modules, evaluated in the real document ------------
  // NOTE: onboarding-wizard.js opens with "use strict", so its function
  // declarations stay scoped to the eval that defined them (only the explicit
  // `window.obwX = ...` lines escape). Any internal the suite must reach is
  // therefore handed out by an epilogue INSIDE the same eval — the harness
  // bends to the module, the module is not edited for the test.
  const evalFile = (rel, exportExpr) => {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const epilogue = exportExpr ? `\nwindow.__obwTestHooks = { ${exportExpr} };\n` : "";
    w.eval(`${src}${epilogue}\n//# sourceURL=${rel}`);
  };

  evalFile(
    "src/renderer/js/onboarding-wizard.js",
    "renderDone: obwRenderDone, doneCopy: obwDoneCopy, stepIds: _OBW_STEP_IDS",
  );
  // The wizard owns the step list; the test reads it instead of hardcoding a count.
  STEP_IDS = w.__obwTestHooks.stepIds;
  assert.ok(Array.isArray(STEP_IDS) && STEP_IDS.length > 0, "wizard must expose its step-id list");

  return { dom, w, doc, dataRoot, keysFile, diskWrites, consoleErrors, unhandled };
}

/** Step-id list of the wizard under test (set by bootRenderer from _OBW_STEP_IDS). */
let STEP_IDS = [];

/** Step text the wizard currently shows ("Step N of <total>"). */
function stepText(doc) {
  const el = doc.getElementById("obw-ptext");
  assert.ok(el, "progress label #obw-ptext must exist");
  return el.textContent.trim();
}

function activeStep(doc) {
  for (let i = 0; i < STEP_IDS.length; i++) {
    const el = doc.getElementById(STEP_IDS[i]);
    if (el && el.classList.contains("active")) return i + 1;
  }
  return 0;
}

/**
 * Drive the wizard exactly as a user does: language → provider → tutorial →
 * key → test → finish. Returns the step trail so the caller can assert the
 * count actually advanced rather than assuming it did.
 */
async function driveWizard(env, { key }) {
  const { w, doc } = env;
  const trail = [activeStep(doc)];

  // Step 1 — language (English default).
  w.obwApplyLangAndNext();
  await flush(1);
  trail.push(activeStep(doc));

  // Step 2 — pick a provider, then continue.
  const card = doc.querySelector("#onboarding-modal .obw-prov-card");
  assert.ok(card, "provider grid must render at least one card");
  w.obwPickProv(card, "google");
  w.obwGo(3);
  await flush(1);
  trail.push(activeStep(doc));

  // Step 3 — tutorial is rendered from the chosen provider.
  assert.match(
    doc.getElementById("obw-tut-pname").textContent,
    /Google/i,
    "tutorial must name the provider the user picked",
  );

  // Step 4 — enter the key and run the real test path.
  w.obwGo(4);
  await flush(1);
  trail.push(activeStep(doc));

  if (key) {
    const input = doc.getElementById("obw-keyin");
    input.value = key;
    w.obwKeyChanged(); // real handler: resets verification, enables Test
    w.obwTestKey();
    await flush();
  }

  return trail;
}

/** Assert the whole run was clean: no console.error, no unhandled rejection. */
function assertClean(env, label) {
  assert.deepEqual(env.consoleErrors, [], `${label}: renderer console.error was called`);
  assert.deepEqual(env.unhandled, [], `${label}: an unhandled rejection escaped`);
}

/**
 * One full empty-dir → done-state pass. Called twice by the suite: the queue's
 * definition of done is that this holds from a fresh dir, twice.
 */
async function fullWalkthrough(pass) {
  const dataRoot = makeEmptyDataRoot();
  const env = bootRenderer(dataRoot);
  const { w, doc } = env;

  try {
    // (a) FIRST-RUN WELCOME RENDERS — from an empty dir, nothing dismissed yet.
    assert.equal(
      w.localStorage.getItem("YOY-onboarding-dismissed"),
      null,
      `pass ${pass}: a fresh install must not be pre-dismissed`,
    );
    // [2026-12-12, Brian] The legacy 4-page welcome card was deleted. The wizard is the only first-run
    // surface, so a fresh install must expose NEITHER its window global NOR its node.
    assert.equal(w.YOYFirstRunWelcome, undefined, `pass ${pass}: the deleted legacy welcome card must not exist`);
    assert.equal(
      doc.getElementById("yoy-first-run-welcome"),
      null,
      `pass ${pass}: no legacy welcome card in the document`,
    );

    // The wizard's first screen is step 1, not a half-open overlay.
    assert.equal(activeStep(doc), 1, `pass ${pass}: wizard must open on step 1`);

    // (b) THE STEP COUNT ADVANCES TO THE FINAL STEP.
    const trail = await driveWizard(env, { key: BOGUS_KEY });
    assert.deepEqual(trail, [1, 2, 3, 4], `pass ${pass}: step trail must walk 1→4, got ${trail}`);
    assert.equal(
      stepText(doc),
      `Step 4 of ${STEP_IDS.length}`,
      `pass ${pass}: progress label must read step 4 of ${STEP_IDS.length}`,
    );

    // (c) A FAILED TEST MUST NOT LEAVE A DEAD PRIMARY ACTION.
    const finishBtn = doc.getElementById("obw-finish-btn");
    assert.equal(
      finishBtn.disabled,
      false,
      `pass ${pass}: a failed key test left the finish button permanently disabled (c409cdcf1 regression)`,
    );
    assert.match(
      finishBtn.textContent,
      /not verified yet/i,
      `pass ${pass}: the failure path must label the button with its uncertainty`,
    );
    // The user is told the test failed, in words, rather than a spinner forever.
    assert.match(
      doc.getElementById("obw-testbox").textContent,
      /401|failed|didn't pass/i,
      `pass ${pass}: the failed test must report the real reason`,
    );

    // Finish through the real save path.
    // obwFinish() saves the key and lands on the optional-components consent step
    // (inserted 2026-11-30); the done screen is one real click away via obwCompSkip().
    await w.obwFinish();
    await flush();

    const compStep = STEP_IDS.indexOf("obw-comp-step") + 1;
    assert.ok(compStep > 0, "wizard step list must contain the obw-comp-step consent card");
    assert.equal(
      activeStep(doc),
      compStep,
      `pass ${pass}: finish must land on the optional-components step (${compStep})`,
    );
    assert.equal(
      stepText(doc),
      `Step ${compStep} of ${STEP_IDS.length}`,
      `pass ${pass}: progress label must read the consent step (${compStep} of ${STEP_IDS.length})`,
    );

    // One real click on "Skip for now" (the wizard\u2019s own exit, no download depends on it).
    w.obwCompSkip();
    await flush();

    assert.equal(
      activeStep(doc),
      STEP_IDS.length,
      `pass ${pass}: skipping components must land on the done step (${STEP_IDS.length})`,
    );
    assert.equal(
      stepText(doc),
      `Step ${STEP_IDS.length} of ${STEP_IDS.length}`,
      `pass ${pass}: progress label must read the final step`,
    );

    // (d) NOT-VERIFIED, NOT "READY".
    const title = doc.getElementById("obw-done-title").textContent;
    const sub = doc.getElementById("obw-done-sub").textContent;
    const prov = doc.getElementById("obw-done-provider").textContent;
    const blob = ` ${title} ${sub} ${prov} `;

    assert.match(title, /not verified/i, `pass ${pass}: the done screen must say the key is unverified`);
    assert.match(prov, /Google Gemini/i, `pass ${pass}: the done screen must name the provider the user chose`);
    assert.doesNotMatch(blob, /is now powering/i, `pass ${pass}: unverified save claimed a working provider`);
    assert.doesNotMatch(blob, /your ai is ready/i, `pass ${pass}: unverified save claimed readiness`);
    assert.doesNotMatch(blob, /you're all set/i, `pass ${pass}: unverified save claimed success`);

    // The empty dir is empty no longer: the walkthrough really persisted the key.
    assert.ok(env.diskWrites.length >= 1, `pass ${pass}: finish must save through saveApiKeys`);
    const persisted = JSON.parse(fs.readFileSync(env.keysFile, "utf8"));
    assert.equal(persisted.length, 1, `pass ${pass}: exactly one key must be persisted`);
    assert.equal(persisted[0].provider, "google", `pass ${pass}: persisted key must keep its provider`);
    assert.equal(persisted[0].key, BOGUS_KEY, `pass ${pass}: persisted key must be the one entered`);

    // The wizard cannot re-open into a false "ready" on the next launch.
    assert.equal(
      w.localStorage.getItem("YOY-onboarding-dismissed"),
      "1",
      `pass ${pass}: completion must record dismissal so the wizard is not re-shown as fresh`,
    );

    assertClean(env, `pass ${pass}`);
    return { dataRoot, trail, title, prov };
  } finally {
    try {
      env.dom.window.close();
    } catch (_) {
      /* jsdom teardown is best-effort */
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
}

test("fresh install, pass 1: empty data dir reaches the done state with zero console errors", async () => {
  const r = await fullWalkthrough(1);
  assert.match(r.title, /not verified/i);
});

test("fresh install, pass 2: the same walkthrough is deterministic from a second empty dir", async () => {
  const r = await fullWalkthrough(2);
  assert.match(r.title, /not verified/i);
});

test("a brand-new user with NO key is never shown a screen that pretends a provider exists", async (t) => {
  const dataRoot = makeEmptyDataRoot();
  const env = bootRenderer(dataRoot);
  const { w, doc } = env;
  try {
    // Render the real step-5 writer with an empty key box: the `none` end-state.
    doc.getElementById("obw-keyin").value = "";
    w.__obwTestHooks.renderDone({ n: "Google Gemini" });

    const title = doc.getElementById("obw-done-title").textContent;
    const prov = doc.getElementById("obw-done-provider").textContent;
    const sub = doc.getElementById("obw-done-sub").textContent;

    assert.match(title, /No key yet/i, "the no-key state must say there is no key");
    assert.match(prov, /No provider configured/i, "the no-key state must not invent a provider");
    assert.match(sub, /can't answer/i, "the no-key state must state the plain consequence");
    assert.doesNotMatch(`${title} ${prov}`, /is now powering/i, "no-key state must not claim a live provider");

    // And the no-key exit is a working exit, not a ghost link.
    const modal = doc.getElementById("onboarding-modal");
    modal.classList.add("obw-show"); // as if open; dismiss must close it
    w.obwDismiss();
    assert.equal(
      w.localStorage.getItem("YOY-onboarding-dismissed"),
      "1",
      "dismiss must record the exit so the wizard does not trap the user",
    );
    assert.equal(
      doc.getElementById("onboarding-modal").classList.contains("obw-show"),
      false,
      "dismiss must actually hide the modal",
    );
    assertClean(env, "no-key path");
  } finally {
    try {
      env.dom.window.close();
    } catch (_) {
      /* noop */
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
