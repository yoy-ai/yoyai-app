/**
 * w1121-obw-key-verdict.test.js  (launch-backlog row 121)
 *
 * DEFECT: the first-run wizard told users "✅ Key works!" for keys that never authenticated.
 * Live evidence (Brian, 2026-11-21): a garbage key produced "Key works!" on the wizard's own test button.
 *
 * ROOT CAUSE: the success test was
 *     if (res && (res.ok === true || res.healthy === true || res.keyId || res.model))
 * The last two operands are IDENTITY fields, not verdicts: a health record echoes keyId/model whether the probe
 * succeeded or not. So any key that produced a health record at all — i.e. any key, valid or garbage — satisfied the
 * condition. A boolean outcome must never be inferred from the presence of metadata.
 *
 * CONTRACT PINNED: success requires an explicit positive verdict. Anything else is not success, and the UI must say so.
 *
 * Run: node src/tests/unit/w1121-obw-key-verdict.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/renderer/js/onboarding-wizard.js");
const file = fs.readFileSync(SRC, "utf8");

function extractFn(name) {
  const start = file.indexOf("function " + name);
  assert.ok(start > -1, `${name} must exist in onboarding-wizard.js`);
  const brace = file.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < file.length; i++) {
    if (file[i] === "{") depth++;
    else if (file[i] === "}") {
      depth--;
      if (depth === 0) return file.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced function body for " + name);
}

const ctx = vm.createContext({});
vm.runInContext(extractFn("obwKeyVerdict") + "\nthis.obwKeyVerdict = obwKeyVerdict;", ctx);
const verdict = ctx.obwKeyVerdict;

test("V1: metadata alone is NOT a pass (the actual bug)", () => {
  // This is the exact shape that produced the false green: identity fields present, no positive verdict.
  assert.equal(verdict({ keyId: "abc123", model: "deepseek-chat" }), false);
  assert.equal(verdict({ keyId: "abc123", model: "deepseek-chat", ok: false }), false);
  assert.equal(verdict({ keyId: "abc123", model: "deepseek-chat", healthy: false }), false);
});

test("V2: an explicit positive verdict is a pass", () => {
  assert.equal(verdict({ ok: true }), true);
  assert.equal(verdict({ healthy: true }), true);
});

test("V3: truthy-but-not-true does not count as a verdict", () => {
  // "ok": "false" (string) and 1 must not be read as success — a verdict is a boolean.
  assert.equal(verdict({ ok: "true" }), false);
  assert.equal(verdict({ ok: 1 }), false);
  assert.equal(verdict({ healthy: "yes" }), false);
});

test("V4: unknown/degraded/empty answers are not passes", () => {
  assert.equal(verdict({ status: "unknown" }), false);
  assert.equal(verdict({ status: "degraded" }), false);
  assert.equal(verdict({}), false);
  assert.equal(verdict(null), false);
  assert.equal(verdict(undefined), false);
});

test("V5: the wizard uses the predicate, not an inline OR-chain of identity fields", () => {
  assert.ok(
    file.includes("obwKeyVerdict("),
    "the wizard must route its success decision through obwKeyVerdict",
  );
  assert.equal(
    /if \(res && \(res\.ok === true \|\| res\.healthy === true \|\| res\.keyId \|\| res\.model\)\)/.test(file),
    false,
    "the old identity-field OR-chain must be gone",
  );
});
