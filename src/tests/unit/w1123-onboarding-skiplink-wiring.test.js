"use strict";
/**
 * [2026-11-23 Boss field report] Onboarding step-4 bottom link
 * "Set it up later — take a look around first" did NOTHING when clicked.
 * Root cause: it was wired to obwFinish() — the save-key path — which with an
 * empty key bounces the user back to step 4 with an error. The link PROMISES
 * "set it up later", so it must dismiss the wizard and land in the main chat:
 * that is obwDismiss(). This test pins the wiring so it can never flip back.
 */
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const html = fs.readFileSync(path.join(__dirname, "..", "..", "renderer", "index.html"), "utf8");

test('step-4 "Set it up later" skip link dismisses the wizard (not obwFinish)', () => {
  const m = html.match(/<span class="obw-skip" onclick="(\w+)\(\)">Set it up later[^<]*<\/span>/);
  assert.ok(m, 'skip link "Set it up later — take a look around first" must exist in step 4');
  assert.strictEqual(
    m[1],
    "obwDismiss",
    `"Set it up later" must call obwDismiss() (skip everything → main chat), but it calls ${m[1]}()`,
  );
});

test('step-1 "Skip for now — go to YOY" link also dismisses the wizard', () => {
  const m = html.match(/<span class="obw-skip" onclick="(\w+)\(\)"[^>]*>Skip for now — go to YOY[^<]*<\/span>/);
  assert.ok(m, 'skip link "Skip for now — go to YOY" must exist in step 1');
  assert.strictEqual(m[1], "obwDismiss", `"Skip for now" must call obwDismiss(), but it calls ${m[1]}()`);
});
