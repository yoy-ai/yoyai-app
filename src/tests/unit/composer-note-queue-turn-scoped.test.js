// Row 257 CROSS-TURN-MESSAGE-CONTAMINATION — regression pin (2026-11-21)
//
// Live on-disk evidence: topics/home/history.json idx49 persisted verbatim
//   "OFFLINE-PROBE: What is 7 * 8? Reply with only the number.\n\n[Additional
//    note]: Write a 1500 word essay on the history of tea. Do not stop early."
// The appended sentence was the text of a DIFFERENT turn SIGKILLed hours
// earlier; it survived in the in-memory _pendingMergeBuffer (the buffer has
// exactly one push at relay-receivemessage-methods.js:263 and one splice in
// _commitMerge at :338 — NO terminal drain exists), then fused into the next
// unrelated send at the _mergedText join (":430"). The user's question is
// silently rewritten before it ever reaches the model.
//
// Fix under test: a staleness gate wraps _commitMerge — any buffered note
// older than the merge window (_mergeMaxAge, 2 min) is drained BEFORE commit,
// because its owning turn can no longer commit. Fresh notes merge exactly as
// before (SmartMerge UX preserved, P3-67 unaffected).

"use strict";

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const F = path.join(REPO, "src", "chatroom", "relay-receivemessage-methods");
const SRC = fs.readFileSync(F + ".js", "utf8");

function sliceFn(src, signature) {
  const start = src.indexOf(signature);
  if (start === -1) return "";
  let depth = 0;
  let i = src.indexOf("{", start);
  const bodyStart = i;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") depth--;
    if (depth === 0) return src.slice(bodyStart, i + 1);
  }
  return src.slice(bodyStart);
}

function loadRelay() {
  const Module = require("module");
  const fakeElectron = { BrowserWindow: { getAllWindows: () => [] } };
  // runner-agnostic electron stub (this repo is vitest-only)
  const origLoad = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron") return fakeElectron;
    return origLoad.call(this, request, ...rest);
  };
  let applyReceiveMessageMethods;
  try {
    ({ applyReceiveMessageMethods } = require(F));
  } finally {
    Module._load = origLoad;
  }
  const RelayCore = function () {
    this._pendingMergeBuffer = [];
    this._mergeMaxAge = 120000; // 2 min merge window (prod default)
    this._isProcessing = false;
    this._processingStartTime = 0;
    this._currentMessageText = "";
    this._messageQueue = Promise.resolve();
    this._messageQueueDepth = 0;
    this._mergeGeneration = 0;
    this._currentMessageTopic = null;
    this._activeTopicId = "home";
    this._topicQueues = {};
    this._topicDepths = {};
  };
  applyReceiveMessageMethods(RelayCore.prototype);
  // prod _commitMerge hands every processed message (merged or not) to
  // _processMessage — record what actually reaches the pipeline, because
  // _commitMerge clears _currentMessageText in its success path.
  RelayCore.prototype._processMessage = async function (channelName, data) {
    this._lastProcessedText = data.text;
    this._currentMessageText = data.text;
    return "processed";
  };
  return new RelayCore();
}

describe("row257: composer note queue is turn-scoped — orphaned notes never fuse into a later turn", () => {
  const t0 = 1795200000000;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("G1: a staleness gate wraps _commitMerge in the file (structural)", () => {
    const originalAt = SRC.indexOf("proto._commitMerge = async function");
    const wrapper = sliceFn(SRC, "proto._commitMerge = function (");
    expect(originalAt).toBeGreaterThan(-1);
    expect(wrapper).toContain("_mergeMaxAge");
    expect(wrapper).toContain("Orphan-drain");
    expect(wrapper).toContain("timestamp");
    // wrapper assigned AFTER the pinned original (wrapping, not replacing it)
    expect(SRC.indexOf(wrapper)).toBeGreaterThan(originalAt);
  });

  test("G2 (behavioral): note whose turn died 2h ago is DRAINED — user text reaches the model verbatim", async () => {
    const r = loadRelay();
    const typed = "OFFLINE-PROBE: What is 7 * 8? Reply with only the number.";
    r._currentMessageText = typed; // simulate the in-flight run holding the original
    r._pendingMergeBuffer.push({
      text: "Write a 1500 word essay on the history of tea. Do not stop early.",
      channelName: "desktop",
      messageData: { text: "Write a 1500 word essay on the history of tea. Do not stop early.", topicId: "home" },
      timestamp: t0,
    });
    const commit = (channel, data) => new Promise((res) => r._commitMerge(channel, data, res));
    const realNow = Date.now;
    Date.now = () => t0 + 2 * 60 * 60 * 1000; // 2h later — note is orphaned
    try {
      await commit("desktop", { text: typed, topicId: "home" });
    } finally {
      Date.now = realNow;
    }
    // original only — the text handed to the pipeline equals the typed text verbatim, no suffix
    expect(r._lastProcessedText).toBe(typed);
    expect(r._pendingMergeBuffer.length).toBe(0);
  });

  test("G3 (behavioral): a FRESH note (30s old) still merges — SmartMerge UX unchanged", async () => {
    const r = loadRelay();
    const original = "What is 7 * 8? Reply with only the number.";
    r._currentMessageText = original; // simulate the in-flight run holding the original
    r._pendingMergeBuffer.push({
      text: "also add the config file",
      channelName: "desktop",
      messageData: { text: "also add the config file", topicId: "home" },
      timestamp: t0,
    });
    const commit = (channel, data) => new Promise((res) => r._commitMerge(channel, data, res));
    const realNow = Date.now;
    Date.now = () => t0 + 30 * 1000; // 30s later — inside the 2-min window
    try {
      await commit("desktop", { text: original, topicId: "home" });
    } finally {
      Date.now = realNow;
    }
    expect(r._lastProcessedText).toBe(original + "\n\n[Additional note]: also add the config file");
    expect(r._pendingMergeBuffer.length).toBe(0);
  });

  test("G4: empty buffer commit still processes the original — gate is transparent", async () => {
    const r = loadRelay();
    const commit = (channel, data) => new Promise((res) => r._commitMerge(channel, data, res));
    await commit("desktop", { text: "hello", topicId: "home" });
    expect(r._lastProcessedText).toBe("hello");
    expect(r._pendingMergeBuffer.length).toBe(0);
  });
});
