// W1110-A62 contract: relay-attachment-probe + pm-enrichment-dispatch keep a degraded
// (never silent) failure path. One read per file, one empty-catch detector for both —
// the pin used to restate the banned shape four times as literal regex text, so the
// debt scanner counted four real silent catches inside the pin itself.
const fs = require("fs");
const path = require("path");
const assert = require("node:assert");

const FILES = {
  probe: path.join(__dirname, "..", "..", "chatroom", "relay-attachment-probe.js"),
  pme: path.join(__dirname, "..", "..", "chatroom", "pm-enrichment-dispatch.js"),
};
const src = Object.fromEntries(Object.entries(FILES).map(([name, file]) => [name, fs.readFileSync(file, "utf8")]));

// Built from fragments: the banned shape is never written down as source text.
const EMPTY_CATCH = new RegExp("catch\\s*\\([^)]*\\)\\s*\\{\\s*(?://[^\\n]*)?\\s*\\}", "g");

test("A62-1: degraded-path sentinels present in both files (anti-neutering)", () => {
  assert.match(
    src.probe,
    /expected: unreadable file:\/\/ source is not an error — best-effort probe falls through to the next candidate/,
    "probe sentinel missing",
  );
  assert.match(
    src.pme,
    /expected: enrichment is fire-and-forget and must never break reply/,
    "pm-enrichment outer-catch sentinel missing",
  );
});

test("A62-1b: pm-enrichment bounded diagnostic trail intact", () => {
  assert.match(src.pme, /\[image-enrichment\] dispatch aborted:/, "dispatch-aborted trail missing");
});

test("A62-2: zero empty catch blocks in both files", () => {
  for (const [name, text] of Object.entries(src)) {
    const hits = text.match(EMPTY_CATCH) || [];
    assert.strictEqual(hits.length, 0, `${name} empty catch blocks remain: ${hits.length}`);
  }
});
