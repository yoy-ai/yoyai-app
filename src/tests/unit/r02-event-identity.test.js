/**
 * R02-F001 regression: identity-aware history dedup.
 * Contract (R02 acceptance):
 *   - Legitimate re-sent text (same text, DIFFERENT messageId) within 90s
 *     MUST survive saveHistory() — no swallowing.
 *   - True duplicate writes (SAME eventId from a parallel path) MUST be
 *     collapsed exactly once.
 *   - Merge-on-save must keep both same-text events with distinct identities.
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;

const os = require("os");
const fs = require("fs");
const path = require("path");

// Load the mixin and apply to a minimal harness — same pattern as
// relay-helpers tests (no Electron window needed: saveHistory writes via
// fs.writeFile and browserless paths).

const vm = require("vm");

function loadModule(rel) {
  const modPath = path.join(__dirname, rel);
  const source = fs.readFileSync(modPath, "utf8");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (request) => {
      if (request === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
      if (request.startsWith(".")) return require(path.join(path.dirname(modPath), request));
      return require(request);
    },
    __dirname: path.dirname(modPath),
    __filename: modPath,
    console,
    process,
    Buffer,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortSignal,
  };
  vm.runInNewContext(source, sandbox, { filename: modPath });
  return sandbox.module.exports;
}

const { applyChannelMethods } = loadModule("../../chatroom/relay-channel-methods.js");

function makeHarness(dataDir) {
  function H() {
    this.dataDir = dataDir;
    this.topicManager = null;
    this._activeTopicId = "home";
    this.history = [];
  }
  applyChannelMethods(H.prototype);
  return new H();
}

describe("R02-F001 identity-aware history dedup", () => {
  let dir;
  let h;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "r02-f001-"));
    fs.mkdirSync(path.join(dir, "profile"), { recursive: true }); // saveHistory writes profile/chat_history.json without mkdir
    h = makeHarness(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // saveHistory() with no topicManager writes to getPath("chatHistory", dir)
  // which resolves to <dir>/profile/chat_history.json (async fs.writeFile)
  function chatHistoryFile(d) {
    return path.join(d, "profile", "chat_history.json");
  }

  // saveHistory writes asynchronously — poll until the JSON is readable.
  async function readSaved(f) {
    // 2026-10-17 (pass8-deep): 40 x 25ms = 1s was too tight for the async
    // fs.writeFile in saveHistory() once the whole suite runs in parallel
    // (flaky 'never became readable'). Poll against a real 10s deadline.
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      try {
        const raw = fs.readFileSync(f, "utf8");
        if (raw && raw.trim()) return JSON.parse(raw);
      } catch (_) {
        /* not ready yet */
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("history file never became readable: " + f);
  }

  test("same text, different eventIds, within 90s — BOTH survive", async () => {
    const t = Date.now();
    h.history = [
      { role: "user", text: "please continue", timestamp: t, _eventId: "telegram:1001" },
      { role: "user", text: "please continue", timestamp: t + 5000, _eventId: "telegram:1002" },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    const dupes = saved.messages.filter((m) => m.text === "please continue");
    expect(dupes.length).toBe(2); // legitimate re-send — not swallowed
  });

  test("same eventId written twice (parallel path) — collapsed to ONE", async () => {
    const t = Date.now();
    h.history = [
      { role: "user", text: "hello", timestamp: t, _eventId: "telegram:2001" },
      { role: "user", text: "hello", timestamp: t + 2000, _eventId: "telegram:2001" },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "hello").length).toBe(1);
  });

  test("legacy no-identity double-write still collapsed (old behaviour kept)", async () => {
    const t = Date.now();
    h.history = [
      { role: "assistant", text: "working on it", timestamp: t },
      { role: "assistant", text: "working on it", timestamp: t + 1000 },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "working on it").length).toBe(1);
  });

  test("merge-on-save keeps on-disk + incoming same-text events with distinct ids", async () => {
    const t = Date.now();
    // seed disk
    h.history = [{ role: "user", text: "go", timestamp: t, _eventId: "telegram:3001" }];
    h.saveHistory();
    // simulate in-memory reload (only last 40) + a NEW same-text event
    h.history = [
      { role: "user", text: "go", timestamp: t, _eventId: "telegram:3001" },
      { role: "user", text: "go", timestamp: t + 30000, _eventId: "telegram:3002" },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "go").length).toBe(2); // distinct events
    expect(saved.messages.every((m) => m._eventId)).toBe(true); // identity persisted
  });
});
