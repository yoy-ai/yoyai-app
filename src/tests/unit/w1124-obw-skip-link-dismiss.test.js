// Regression: the step-4 escape hatch ("take a look around first") was wired to
// obwFinish() — the SAVE path — so with no key it only painted a red "enter your
// API key first" box and bounced back to step 4. Measured in the field by Boss
// (2026-11-23): clicking that link did nothing, no way out of onboarding.
// Contract: every skip affordance dismisses the wizard and lands in the main
// chatroom; obwFinish() may only ever be the save path.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const html = readFileSync(path.join(root, "src", "renderer", "index.html"), "utf8");
const wizard = readFileSync(path.join(root, "src", "renderer", "js", "onboarding-wizard.js"), "utf8");

test("no skip affordance is wired to the save path (obwFinish)", () => {
  const spans = html.match(/<span[^>]*class="obw-skip"[^>]*>[\s\S]*?<\/span>/g) || [];
  assert.ok(spans.length > 0, "at least one obw-skip affordance must exist");
  for (const el of spans) {
    assert.ok(!/onclick="obwFinish\(\)"/.test(el), `a skip link must never call obwFinish() (save path): ${el}`);
    // every affordance labelled "Skip" is an EXIT and must dismiss; other
    // obw-skip spans are in-wizard navigation (e.g. "I already have a key")
    if (/Skip/.test(el)) {
      assert.match(el, /onclick="obwDismiss\(\)"/, `skip link must dismiss the wizard: ${el}`);
    }
  }
});

test("obwDismiss actually leaves onboarding and focuses the chat input", () => {
  const fn = wizard.match(/function obwDismiss\(\)[\s\S]*?\n\}/);
  assert.ok(fn, "obwDismiss found");
  assert.match(fn[0], /obw-show/, "must hide the modal overlay");
  assert.match(fn[0], /YOY-onboarding-dismissed/, "must persist the dismissal flag");
  assert.match(fn[0], /message-input/, "must hand focus to the main chat input");
});

test("obwFinish keeps the empty-key guard (it is the save path, not a skip)", () => {
  const fn = wizard.match(/async function obwFinish\(\)[\s\S]*?\n\}/);
  assert.ok(fn, "obwFinish found");
  assert.match(fn[0], /Skip for now/, "empty-key feedback must still point at the skip escape hatch");
});
