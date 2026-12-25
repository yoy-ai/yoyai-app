// [guard-drift re-anchor 2026-12-21] CTX-V3 BUG-E — src/renderer/js/index-tail.js touched (send-path contextProfile now reads the Settings source of truth: window._getContextProfileEntry() / localStorage "yoy-context-profile", instead of the removed #context-profile-btn dataset). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [re-anchor 2026-12-20 — David, autoloop dead-code removal] src/renderer/js/index-tail.js touched (Z1 autoloop rich-card family deleted — 0 autoloop refs left in the file; no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * R02-F003 regression: every channel that feeds the chatroom relay must carry an
 * EVENT IDENTITY, and history dedup must never collapse by text alone.
 *
 * Contract (R02 acceptance):
 *   - A legitimate re-send of identical text (distinct identity) survives.
 *   - A true duplicate write (same identity, parallel path) collapses to one.
 *   - No channel may reach relay.receiveMessage() without an identity field,
 *     otherwise it silently falls back to the 90s same-text collapse.
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;

const os = require("os");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.join(__dirname, "..", "..", "..");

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

// ---------------------------------------------------------------- behaviour
describe("R02-F003 identity-aware dedup (desktop + all channels)", () => {
  let dir;
  let h;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "r02-f003-"));
    fs.mkdirSync(path.join(dir, "profile"), { recursive: true });
    h = makeHarness(dir);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const chatHistoryFile = (d) => path.join(d, "profile", "chat_history.json");

  async function readSaved(f) {
    for (let i = 0; i < 40; i++) {
      try {
        const raw = fs.readFileSync(f, "utf8");
        if (raw && raw.trim()) return JSON.parse(raw);
      } catch (_) {
        /* not ready */
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("history file never became readable: " + f);
  }

  test("desktop re-send of identical text (distinct event ids) ΓÇö BOTH survive", async () => {
    const t = Date.now();
    h.history = [
      { role: "user", channel: "desktop", text: "go", timestamp: t, _eventId: "desktop:1" },
      { role: "user", channel: "desktop", text: "go", timestamp: t + 4000, _eventId: "desktop:2" },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "go").length).toBe(2);
  });

  test("desktop true duplicate (same event id, parallel path) ΓÇö collapsed to ONE", async () => {
    const t = Date.now();
    h.history = [
      { role: "user", channel: "desktop", text: "go", timestamp: t, _eventId: "desktop:9" },
      { role: "user", channel: "desktop", text: "go", timestamp: t + 500, _eventId: "desktop:9" },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "go").length).toBe(1);
  });

  test("legacy no-identity double write still collapses (old behaviour preserved)", async () => {
    const t = Date.now();
    h.history = [
      { role: "assistant", text: "thinking", timestamp: t },
      { role: "assistant", text: "thinking", timestamp: t + 800 },
    ];
    h.saveHistory();
    const saved = await readSaved(chatHistoryFile(dir));
    expect(saved.messages.filter((m) => m.text === "thinking").length).toBe(1);
  });
});

// ------------------------------------------------------------ source guards
describe("R02-F003 source contract ΓÇö no channel may skip identity", () => {
  const CHANNEL_FILES = [
    "src/main.js",
    "src/ipc/qa-nerve-zone-registration.js", // AME C207: desktop receiveMessage + IPC dedup moved here
    "src/chatroom/telegram.js",
    "src/chatroom/telegram-media-methods.js", // AME C31: media+send family moved here
    "src/chatroom/telegram-send-safety-family.js", // AME C632: P2-15 send-safety family moved here
    "src/chatroom/telegram-download-methods.js", // AME C639: downloadFile family moved here
    "src/chatroom/telegram-media-group-family.js", // AME C643: media-group batching family moved here
    "src/chatroom/discord.js",
    "src/chatroom/yoy-link.js",
    "src/chatroom/yoy-link-device-methods.js", // AME C32: device family moved here (receiveMessage site migrated)
    "src/chatroom/slack.js",
    "src/chatroom/whatsapp.js",
    "src/chatroom/lark.js",
    "src/chatroom/line.js",
    "src/chatroom/matrix.js",
    "src/chatroom/zalo.js",
    "src/chatroom/qq.js",
    "src/chatroom/dingtalk.js",
    "src/chatroom/wecom.js",
    "src/chatroom/messenger.js",
  ];

  function callSites(src) {
    const out = [];
    const re = /receiveMessage\(\s*["']([a-z\-]+)["']\s*,\s*\{/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      let i = m.index + m[0].length - 1;
      let depth = 0;
      let j = i;
      while (j < src.length) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}") {
          depth--;
          if (depth === 0) break;
        }
        j++;
      }
      out.push({ channel: m[1], body: src.slice(i, j + 1) });
    }
    return out;
  }

  test("every relay.receiveMessage call site carries an identity field", () => {
    const offenders = [];
    for (const rel of CHANNEL_FILES) {
      const abs = path.join(REPO, rel);
      if (!fs.existsSync(abs)) continue;
      const src = fs.readFileSync(abs, "utf8");
      for (const site of callSites(src)) {
        if (!/messageId|clientEventId|_eventId/.test(site.body)) {
          offenders.push(`${rel} -> channel "${site.channel}"`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("desktop path forwards messageId into the relay call", () => {
    const src = fs.readFileSync(path.join(REPO, "src/ipc/qa-nerve-zone-registration.js"), "utf8"); // AME C207: zone moved out of main.js
    const desktop = callSites(src).filter((s) => s.channel === "desktop");
    expect(desktop.length).toBeGreaterThan(0);
    expect(desktop.every((s) => /messageId:\s*_eventId/.test(s.body))).toBe(true);
  });

  test("desktop IPC dedup key prefers clientEventId (never text alone when supplied)", () => {
    const src = fs.readFileSync(path.join(REPO, "src/ipc/qa-nerve-zone-registration.js"), "utf8"); // AME C207: zone moved out of main.js
    expect(src).toMatch(/clientEventId/);
    expect(src).toMatch(/\$\{sessionId\}::\$\{clientEventId \|\| message\}/);
  });

  test("renderer stamps a clientEventId before sending", () => {
    // AME Cycle 16: sendMessage family now lives in index-tail.js (verbatim
    // split from index-inline-1.js); read both so the guard survives either layout.
    const src =
      // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
      // index-inline-1.js byte move in this PR: the 2-line comment above `initYOYLink();` became 5
      // lines that say where the flag really lives (src/chatroom-init.js, not main.js). Comment-only;
      // no statement, no binding, no call added or removed (non-comment hash unchanged: 88c0100a…).
      // This test's assertions against index-inline-1.js were re-run green in the same change
      // (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
      fs.readFileSync(path.join(REPO, "src/renderer/js/index-inline-1.js"), "utf8") +
      fs.readFileSync(path.join(REPO, "src/renderer/js/index-tail.js"), "utf8");
    // [silent-catch re-anchor 2026-11-08] index-inline-1.js +4L/-2L (C770
    // history-boot watchdog catches surfaced) — union pin re-verified green
    // same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    const stamp = src.indexOf("sendData.clientEventId =");
    const send = src.indexOf("await window.YOY.sendMessage(sendData)");
    expect(stamp).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(-1);
    expect(stamp).toBeLessThan(send); // must be stamped BEFORE the send
  });

  test("discord slash command carries interaction.id as identity", () => {
    const src = fs.readFileSync(path.join(REPO, "src/chatroom/discord.js"), "utf8");
    expect(src).toMatch(/messageId:\s*interaction\.id/);
  });
});
