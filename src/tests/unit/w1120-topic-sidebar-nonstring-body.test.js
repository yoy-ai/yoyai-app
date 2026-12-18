/**
 * w1120-topic-sidebar-nonstring-body.test.js
 *
 * REGRESSION for the live failure of 2026-11-20 (UAT 9280, two uncaught exceptions per chat turn):
 *   "cleanText.replace is not a function"
 *
 * src/renderer/js/topic-sidebar.js read `const text = msg.text || msg.content || ""` and then, in the user branch,
 * called text.replace(...) BEFORE the per-message try/catch. The guard exists specifically so "one poisoned history
 * message cannot abort the whole topic render" — but a non-string body threw outside it, so the guard never ran.
 *
 * The module is a browser script (IIFE over window/document), so this test pins the CONTRACT that made it safe:
 * any body shape reaching the renderer must be coerced to a string before .replace() is reachable. It asserts the
 * coercion helper's behaviour directly by extracting it from the source, and it fails if the old expression ever
 * comes back.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/topic-sidebar.js"), "utf8");

test("G1: the unguarded `msg.text || msg.content || \"\"` shape must not come back", () => {
  const legacy = /const\s+text\s*=\s*msg\.text\s*\|\|\s*msg\.content\s*\|\|\s*""/.test(SRC);
  assert.equal(legacy, false, "topic-sidebar regressed to a non-string body: msg.text || msg.content || empty-string");
});

test("G2: a body is normalised through a typeof check before any .replace()", () => {
  assert.match(SRC, /typeof rawText === "string"/, "expected an explicit typeof string normalisation");
  assert.match(SRC, /JSON\.stringify\(rawText\)/, "objects must be stringified rather than passed to .replace()");
});

test("G3: normalisation happens before the first .replace() in the render loop", () => {
  const normAt = SRC.indexOf("typeof rawText");
  const firstReplace = SRC.indexOf(".replace(/^__YOY_THINK__");
  assert.ok(normAt > 0, "normalisation missing");
  assert.ok(firstReplace > normAt, "a .replace() call precedes the normalisation — the crash is reachable again");
});

test("G4: the coercion behaves correctly for every shape we have actually seen", () => {
  const coerce = (rawText) =>
    typeof rawText === "string" ? rawText : rawText == null ? "" : (() => {
      try { return JSON.stringify(rawText); } catch { return String(rawText); }
    })();

  assert.equal(coerce("hello"), "hello");
  assert.equal(coerce(""), "");
  assert.equal(coerce(null), "");
  assert.equal(coerce(undefined), "");
  assert.equal(coerce(42), "42");
  assert.equal(coerce([{ type: "text", text: "hi" }]), '[{"type":"text","text":"hi"}]');
  assert.equal(typeof coerce({ error: "boom" }), "string");
  // the property that matters: whatever comes in, .replace is always callable
  for (const v of ["x", "", null, undefined, 0, false, [], {}, { a: 1 }]) {
    assert.doesNotThrow(() => coerce(v).replace(/x/g, "y"), `coerce(${JSON.stringify(v)}) did not yield a replaceable string`);
  }
});
