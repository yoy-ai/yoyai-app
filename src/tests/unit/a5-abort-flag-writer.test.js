// A5 — chat:abort-mid-stream-then-send
// Failing-first guard: window._lastAbortWasUserStop was READ in the stream-done handler
// (empty-response auto-retry suppression) but had NO WRITER anywhere in src/, so the guard
// was dead: pressing Stop on a turn that had not yet streamed text could auto-re-send the
// user's prompt. This test fails on the pre-fix tree and passes once the writer exists.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../../");
const JS_DIR = path.join(ROOT, "src/renderer/js");

function allRendererJs() {
  return fs
    .readdirSync(JS_DIR)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ file: f, src: fs.readFileSync(path.join(JS_DIR, f), "utf8") }));
}

const FLAG = "_lastAbortWasUserStop";

test("every read of the abort flag is backed by a writer in the renderer", () => {
  const files = allRendererJs();
  const readers = files.filter((f) => f.src.includes(FLAG) && !f.src.includes(FLAG + " = true"));
  assert.ok(readers.length > 0, "flag should still be read by the stream-done handler");

  const writers = files.filter((f) => new RegExp("window\\." + FLAG + "\\s*=\\s*true").test(f.src));
  assert.ok(
    writers.length > 0,
    "no writer for window." +
      FLAG +
      " — the auto-retry suppression guard is dead code " +
      "(a user Stop would silently re-send the prompt)",
  );
});

test("the suppression flag is set before the abort IPC is awaited", () => {
  const src = fs.readFileSync(path.join(JS_DIR, "index-tail.js"), "utf8");
  const fnStart = src.indexOf("async function abortCurrentMission");
  assert.ok(fnStart >= 0, "abortCurrentMission not found");
  const body = src.slice(fnStart, fnStart + 1200);
  const flagAt = body.indexOf("window." + FLAG + " = true");
  const ipcAt = body.indexOf("abortMission?.()");
  assert.ok(flagAt >= 0, "abortCurrentMission must set the abort flag");
  assert.ok(ipcAt > flagAt, "flag must be set before awaiting the abort IPC (no race with stream-done)");
});

test("the flag is consumed once so a later cold-start retry still works", () => {
  const src = fs.readFileSync(path.join(JS_DIR, "index-inline-stream-done.js"), "utf8");
  const readAt = src.indexOf("const _wasJustAborted = !!window." + FLAG);
  assert.ok(readAt >= 0, "stream-done reader not found");
  const window = src.slice(readAt, readAt + 500);
  assert.ok(
    /if \(_wasJustAborted\) \{[\s\S]*window\._lastAbortWasUserStop = false/.test(window),
    "reader must clear the flag (consume-once) or one Stop disables empty-retry forever",
  );
});
