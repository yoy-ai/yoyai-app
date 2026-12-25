/**
 * w-richcard-one-per-path.test.js — 2026-12-24 (Boss report)
 *
 * Boss: in Brian's chat history the first bubble already carried the diagram,
 * then several "report" bubbles / the same diagram popped out again — "duplicate".
 * Same on Hugo (diagram twice).
 *
 * Two real mechanisms, both fixed here:
 *  1. WorkspaceOutputWatcher: fs.watch fires on METADATA events too (file opened
 *     in Word, attributes, Spotlight). Once SAME_PATH_TTL_MS (30 min) had passed,
 *     the same UNCHANGED file was pushed again (new rich card + new Telegram
 *     upload). Observed: Brian 12:19 docx + 12:26 diagram re-push, mtime 11:23.
 *     Fix: fingerprint (mtime:size) of last DELIVERED content per path; identical
 *     content is never re-delivered — the TTL only governs CHANGED content.
 *  2. One deliverable = ONE card. A re-delivery for the same path (re-save or
 *     watcher re-push) used to append another card:
 *       - history: richCards entries for the same filePath stacked across messages
 *         (Brian's USAP doc: 4 cards over 4 turns) → prune older entries on flush.
 *       - renderer: addRichCard appended another .message bubble → replace the
 *         existing card for that data-file-path.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");

const { WorkspaceOutputWatcher } = require(path.join(REPO, "src/runtime/workspace-output-watcher.js"));
const { applyRichCardPersistence } = require(path.join(REPO, "src/chatroom/relay-richcard-persistence.js"));

const tick = () => new Promise((r) => setTimeout(r, 150));

function makeWatcher() {
  const calls = [];
  const w = new WorkspaceOutputWatcher({
    getExecutor: () => null,
    onFile: async (p) => {
      calls.push(p);
    },
  });
  return { w, calls };
}

test("W1 — unchanged content (metadata event) is NEVER re-pushed, even after the same-path window", async () => {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "yoy-w1-"));
  const file = path.join(dir, "diagram_1.png");
  const { w, calls } = makeWatcher();
  fs.writeFileSync(file, "img-v1-".repeat(500));
  w._onEvent(dir, "diagram_1.png");
  await tick();
  await w._flush();
  expect(calls.length).toBe(1);

  // 31 minutes later the file is opened (no write): metadata event → same mtime:size
  for (const [k] of w._lastPushByPath) w._lastPushByPath.set(k, Date.now() - 31 * 60 * 1000);
  for (const [k] of w._recentPushes) w._recentPushes.set(k, Date.now() - 31 * 60 * 1000);
  w._onEvent(dir, "diagram_1.png");
  await tick();
  await w._flush();
  expect(calls.length).toBe(1); // ← the duplicate Boss saw

  // real rewrite (new size) is still delivered after the window
  fs.writeFileSync(file, "img-v2-".repeat(900));
  w._onEvent(dir, "diagram_1.png");
  await tick();
  await w._flush();
  expect(calls.length).toBe(2);

  w.stop();
});

test("H1 — history: re-delivery of the same filePath moves the card, never duplicates it", () => {
  class FakeRelay {}
  applyRichCardPersistence(FakeRelay);
  const r = new FakeRelay();
  r.history = [
    { role: "user", text: "q1" },
    { role: "assistant", text: "a1", richCards: [{ filePath: "/out/report.docx", fileName: "report.docx" }] },
    { role: "user", text: "q2" },
    { role: "assistant", text: "a2" },
  ];
  r._recordRichCardForHistory({ filePath: "/out/report.docx", fileName: "report.docx" });
  r._flushRichCardsIntoLastAssistant(r.history);
  const shown = r.history.flatMap((m) => m.richCards || []).filter((c) => c.filePath === "/out/report.docx");
  expect(shown.length).toBe(1);
  expect(r.history[3].richCards.length).toBe(1);
  expect(r.history[1].richCards.length).toBe(0);
});

test("H2 — two different files keep two cards", () => {
  class FakeRelay {}
  applyRichCardPersistence(FakeRelay);
  const r = new FakeRelay();
  r.history = [
    { role: "assistant", text: "a1", richCards: [{ filePath: "/out/a.docx" }] },
    { role: "assistant", text: "a2" },
  ];
  r._recordRichCardForHistory({ filePath: "/out/b.docx" });
  r._flushRichCardsIntoLastAssistant(r.history);
  expect(r.history[0].richCards.length).toBe(1);
  expect(r.history[1].richCards.length).toBe(1);
});

test("R1 — renderer addRichCard replaces an existing card for the same filePath", () => {
  const src = read("src/renderer/js/rich-card-add-family.js");
  expect(src).toContain("ONE CARD PER FILE PATH");
  expect(src).toMatch(/document\.querySelectorAll\('\.rich-card\[data-file-path="/);
  expect(src).toContain('el.closest(".message")');
});
