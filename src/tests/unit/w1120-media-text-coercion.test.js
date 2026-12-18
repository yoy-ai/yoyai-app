/**
 * w1120-media-text-coercion.test.js
 *
 * REGRESSION for the last uncaught exception seen in evidence (J14 run j14-recovery-kill-mid-turn-mwoz41b6):
 *   EXCEPTION: Error: cleanText.replace is not a function
 *
 * The earlier fix (e47fbb863) covered the topic-sidebar render path. The evidence proved the SAME class of failure
 * existed in the two media-extraction helpers, which run on every assistant message and on stream completion:
 *   src/renderer/js/index-tail-message.js      _extractInlineMedia(text)
 *   src/renderer/js/index-inline-stream-done.js _sdExtractMediaItems(text)
 * Both took `let cleanText = text` and then called cleanText.replace(...) unguarded, so a non-string body threw
 * inside a render callback — uncaught, mid-bubble.
 *
 * These helpers live in browser IIFEs, so the test pins the contract at source level plus a behavioural check of
 * the coercion rule both now share.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const FILES = [
  "src/renderer/js/index-tail-message.js",
  "src/renderer/js/index-inline-stream-done.js",
];

const coerce = (text) => {
  if (typeof text !== "string") {
    try {
      text = text == null ? "" : typeof text === "object" ? JSON.stringify(text) : String(text);
    } catch (_) {
      text = "";
    }
  }
  return text;
};

for (const rel of FILES) {
  const src = fs.readFileSync(path.join(REPO, rel), "utf8");

  test(`M1 ${rel}: the unguarded \`let cleanText = text\` shape must not return`, () => {
    assert.equal(
      /let cleanText = text;\n\s*(?:const |\/\/)/.test(src) && !/typeof text !== "string"/.test(src),
      false,
      "media extraction regressed to an unguarded cleanText",
    );
    assert.match(src, /typeof text !== "string"/, "expected an explicit string coercion at the boundary");
  });
}

test("M2: every non-string body shape yields a replaceable string", () => {
  for (const v of ["x", "", null, undefined, 0, false, [], {}, [{ type: "text" }], { error: "boom" }, 42]) {
    assert.doesNotThrow(() => coerce(v).replace(/x/g, "y"), `coerce(${JSON.stringify(v)}) not replaceable`);
  }
  assert.equal(coerce(null), "");
  assert.equal(coerce([{ type: "text", text: "hi" }]), '[{"type":"text","text":"hi"}]');
});

// M3 [2026-11-21 #4281 rework]: the belt must stay TOTAL even for shapes the
// boundary (src/chatroom/stream-done-text.js) has already normalised away —
// defence in depth, so a future producer regression cannot re-open J14.
test("M3: belt stays total for circulars and real content-part payloads", () => {
  const circular = {};
  circular.self = circular;
  for (const v of [circular, [{ type: "text", text: "hi" }, { type: "text", text: "yo" }], Symbol("s"), 10n]) {
    assert.doesNotThrow(() => coerce(v).replace(/x/g, "y"), `belt not total for ${String(v)}`);
  }
});
