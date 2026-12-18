// Regression: chart/rich-card history must survive restart (Boss directive 2026-11-08)
// Boss case: every restart wiped chart cards from GraceRoy HOME. Root causes:
//  H1 delivery wiring recorded rich cards ONLY when a BrowserWindow existed
//     (overnight/headless SEO shifts → no window → never recorded);
//  H2 workspace-output-watcher never watched workspace/generated (charts zone);
//  H3 autoloop persisted assistant text but never flushed pending rich cards
//     into the owning topic's history.
const fs = require("fs");
const path = require("path");
const REPO = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");

test("H1a: tool-file record fires BEFORE/OUTSIDE the window guard", () => {
  const src = read("src/chatroom/relay-yar-delivery-wiring.js");
  // re-pinned 2026-11-18: PR #3630 (6a235ecf0) split wireYarDelivery CC142 into single-owner
  // steps and moved the tool-file record into top-level _yarPushDesktopIpc (6-space indent).
  // Marker now matches src/chatroom/relay-yar-delivery-wiring.js:99 (record) -> :106 (guard);
  // semantics unchanged: record still fires BEFORE/OUTSIDE the window guard.
  const recordIdx = src.indexOf("this._recordRichCardForHistory?.({\n      kind: isImage");
  expect(recordIdx).toBeGreaterThan(-1);
  const guardIdx = src.indexOf("if (wins.length > 0) {", recordIdx);
  expect(guardIdx).toBeGreaterThan(recordIdx);
});

test("H1b: document rich-card record also outside window guard", () => {
  const src = read("src/chatroom/relay-yar-delivery-wiring.js");
  // record must appear AFTER the closing of the _wins2.length guard block
  const m = src.match(/\/\/ v1\.6\.1 FIX \(H1b\)[\s\S]*?this\._recordRichCardForHistory\?\.\(\{ kind: "document"/);
  expect(m).not.toBeNull();
});

test("H2: watcher includes the generated zone (charts landing zone)", () => {
  const src = read("src/runtime/workspace-output-watcher.js");
  expect(src).toMatch(/zoneNames = \[\s*"media",\s*"generated",/);
});

test("H3: autoloop flushes pending cards into owning topic history", () => {
  const src = read("src/chatroom/relay-autoloop-methods.js");
  expect(src).toContain("this._flushRichCardsIntoLastAssistant?.(this.history)");
  expect(src).toContain("saveTopicHistory(this._requestTopicId, this.history)");
});

test("rich-card persistence mixin untouched (trio still present)", () => {
  const src = read("src/chatroom/relay-richcard-persistence.js");
  expect(src).toContain("_recordRichCardForHistory = function");
  expect(src).toContain("_flushRichCardsIntoLastAssistant = function");
});
