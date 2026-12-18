/**
 * obw-empty-save-feedback.test.js — pins launch-backlog row 82.
 *
 * DEFECT (field report): pressing "Save & Finish" on the first-run wizard with an EMPTY key did nothing visible. The
 * handler navigated back to step 4 (obwGo(4)) and returned — no message, no focus, no reason. Users read that as a dead
 * button, which on the first screen of the product is indistinguishable from a broken app.
 *
 * CONTRACT: a precondition failure on a primary action must SAY what is wrong, SAY what to do, and put the cursor where
 * the fix happens. It must also keep the legitimate escape visible — a user may want to explore without AI.
 *
 * Run: node src/tests/unit/obw-empty-save-feedback.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const FILE = path.resolve(__dirname, "../../../src/renderer/js/onboarding-wizard.js");
const src = fs.readFileSync(FILE, "utf8");

function fnSource(name) {
  const start = src.indexOf("function " + name);
  if (start < 0) {
    // async functions are declared as `async function name(`
    const alt = src.indexOf("async function " + name);
    assert.ok(alt > -1, `${name} must exist`);
  }
  const from = src.indexOf("{", src.indexOf(name));
  let depth = 0;
  for (let i = from; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(from, i + 1);
    }
  }
  throw new Error("unbalanced " + name);
}

const finish = fnSource("obwFinish");

test("E1: an empty key produces a spoken reason, not a silent jump", () => {
  assert.match(finish, /obw-testbox/, "the wizard must write the reason into the test box the user is already looking at");
  assert.match(finish, /Enter your API key first/, "the message must name the missing thing");
});

test("E2: the message keeps the escape hatch visible", () => {
  assert.match(finish, /Skip for now/i, "a user who cannot get a key must still be told they can continue without AI");
});

test("E3: the cursor is placed where the fix happens", () => {
  assert.match(finish, /kEl\.focus\(\)|obw-keyin.*focus/, "focus must land on the key input");
});

test("E4: a missing provider gets its own reason, not the key message", () => {
  assert.match(finish, /Choose which provider/i, "key-present-but-provider-missing is a different problem and needs its own words");
});

test("E5: the silent form is gone", () => {
  const silent = /\n\s*if \(!key \|\| !p\) \{\s*\n\s*obwGo\(4\);\s*\n\s*return;\s*\n\s*\}/.test(src);
  assert.equal(silent, false, "the bare obwGo(4);return block must not come back");
});
