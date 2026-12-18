#!/usr/bin/env node
/**
 * DEBT QUEUE ROW 45 — welcome CTA inert while the onboarding wizard is open.
 * ========================================================================
 * Measured defect (queue row 45, P2): #welcome-cta-api-key renders (offsetWidth
 * 528) while the wizard overlay covers it — document.elementFromPoint(centre)
 * returns .obw-lang-grid — and it is simultaneously focusable from the keyboard
 * (row 40 tab-ring evidence): visually blocked but keyboard-live. The worst
 * combination: an action the user cannot see, that still fires.
 *
 * Acceptance (queue wording): either the CTA is surfaced on the wizard's own
 * step, or it is fully inert until onboarding closes — never one without the
 * other. The wizard's own step 2 already surfaces the key path ("I already have
 * a key — enter it directly"), so the chosen half is FULLY INERT.
 *
 * Mechanism (single owner): a CSS rule keyed on .obw-show — the only wizard-open
 * state, the exact class every writer (obwOpenWizard / obwDismiss /
 * connect-tab.js dismissOnboarding / connect-oauth-test.js openOnboarding)
 * toggles. visibility:hidden removes the control from BOTH the tab ring and
 * pointer hit-testing in one declaration, so "never one without the other" is
 * enforced by construction, not by a second JS mechanism.
 *
 * jsdom cannot cascade :has() (no layout engine), so this suite pins the
 * mechanism structurally — same doctrine as the r23 index-tail split pin. If
 * anyone re-adds a JS writer for this control, deletes the rule, or splits the
 * inert mechanism into visibility-here + tabindex-somewhere-else, this goes red.
 *
 * Run: npx vitest run src/tests/unit/d45-welcome-cta-wizard-inert.test.js
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const CSS_PATH = path.join(ROOT, "src/renderer/css/onboarding-wizard.css");
const JS_DIR = path.join(ROOT, "src/renderer/js");
const HTML_PATH = path.join(ROOT, "src/renderer/index.html");

/** The one mechanism, verbatim. A wording change must be a deliberate re-pin. */
const PINNED_RULE =
  "body:has(#onboarding-modal.obw-show) #welcome-banner #welcome-cta-api-key {\n  visibility: hidden;\n}";

function listJsFiles(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".js")) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) continue;
    out.push(p);
  }
  return out;
}

test("row 45: the inert rule exists in onboarding-wizard.css, verbatim", () => {
  const css = fs.readFileSync(CSS_PATH, "utf8");
  assert.ok(
    css.includes(PINNED_RULE),
    "the pinned :has() visibility rule is gone or was edited — re-pin deliberately, " +
      "do not weaken 'fully inert' back to half-inert (opacity or pointer-events alone)",
  );
});

test("row 45: no JS file references the CTA id — the CSS rule is the single owner", () => {
  const offenders = listJsFiles(JS_DIR).filter((p) =>
    fs.readFileSync(p, "utf8").includes("welcome-cta-api-key"),
  );
  assert.deepEqual(
    offenders,
    [],
    "a JS writer touched #welcome-cta-api-key — the whole point of the fix is ONE mechanism; " +
      `offenders: ${offenders.map((p) => path.basename(p)).join(", ")}`,
  );
});

test("row 45: the CTA still exists exactly once in index.html (inert, not deleted)", () => {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const count = (html.match(/welcome-cta-api-key/g) || []).length;
  assert.equal(count, 1, `expected exactly one #welcome-cta-api-key, found ${count}`);
});

test("row 45: .obw-show remains the only wizard-open state key (the rule's trigger)", () => {
  const css = fs.readFileSync(CSS_PATH, "utf8");
  const inertBlock = css.slice(css.indexOf("Debt row 45"));
  assert.ok(
    inertBlock.includes("#onboarding-modal.obw-show"),
    "the inert rule is no longer keyed on the .obw-show state class — it must track the " +
      "same single state every wizard writer toggles",
  );
});
