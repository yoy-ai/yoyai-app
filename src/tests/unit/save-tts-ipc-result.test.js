"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const SRC_ROOT = path.resolve(__dirname, "../..");
const FILE = path.join(SRC_ROOT, "renderer/js/enhancement-stt-settings.js");
const source = fs.readFileSync(FILE, "utf8");
function extractFunction(text, anchor) {
  const start = text.indexOf(anchor);
  assert.ok(start >= 0, `anchor not found: ${anchor}`);
  const open = text.indexOf("{", start);
  assert.ok(open >= 0);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced braces while extracting saveTTS");
}
const saveTTSRaw = extractFunction(source, "async function saveTTS()");
function makeRun(saveResult) {
  const toasts = [];
  const values = { "tts-provider": "webspeech", "tts-apikey": "", "tts-model": "", "tts-voice": "" };
  const document = { getElementById: (id) => ({ value: values[id] || "" }) };
  const window = {
    YOY: {
      async loadConfig() {
        return { enhanced: {} };
      },
      async saveConfig() {
        return saveResult;
      },
      async qaLogEvent() {},
    },
  };
  const showToast = (message, type) => toasts.push({ message, type });
  const assertIpcOk = require("../../renderer/js/ipc-result.js").assertIpcOk;
  // eslint-disable-next-line no-new-func -- execute the shipped function body
  const saveTTS = new Function(
    "document",
    "window",
    "showToast",
    "flashSaveButton",
    "flashKeySaved",
    "restoreChatInput",
    "event",
    "assertIpcOk",
    `${saveTTSRaw}; return saveTTS;`,
  )(
    document,
    window,
    showToast,
    () => {},
    () => {},
    () => {},
    { target: null },
    assertIpcOk,
  );
  return { saveTTS, toasts };
}
describe("saveTTS IPC result honesty", () => {
  it("shows error and never success on {success:false}", async () => {
    const run = makeRun({ success: false, error: "disk full" });
    await run.saveTTS();
    assert.equal(
      run.toasts.some((toast) => toast.type === "success"),
      false,
    );
    assert.equal(
      run.toasts.some((toast) => toast.type === "error"),
      true,
    );
  });
  it("shows success only on a successful saveConfig result", async () => {
    const run = makeRun({ success: true });
    await run.saveTTS();
    assert.equal(run.toasts.filter((toast) => toast.type === "success").length, 1);
  });
});
