/**
 * [W309-u1] TTS INSTANT MUTE — 講緊嗰句即刻斷
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W309 unit 1
 * Gap closed: phone 🔇 only cancelled the PHONE's speechSynthesis — YOY's
 * desktop voice kept talking. The desktop instant-stop chain (voice-toggle IPC
 * → renderer kills _ttsAudio + speechSynthesis + queue) existed since v1.6.6
 * but was Telegram-only. Now: phone 🔇 → voice_control frame → mixin writes
 * cfg.voice.enabled (same file /voice uses) + broadcasts the IPC → speech
 * cuts mid-utterance → phone gets honest voice_ack / voice_error.
 *
 * A. Desktop mixin pure logic (stub fetch/windows/fs)
 * B. Phone-side source assertions (toggleSpeaker sends, ack/error handlers)
 * C. Regression (W304-W308 markers + wiring order + node --check)
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-voice-methods.js");
const mixinSrc = () => fs.readFileSync(MIXIN, "utf8");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");
const yoyLinkSrc = () => fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link.js"), "utf8");

// ── shared wire helper: applies mixin to a stub class with DI'd deps ──────
function wire(overrides = {}) {
  const { applyYoyLinkVoiceMethods } = require(MIXIN);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w309u1-"));
  const cfgPath = path.join(dir, "config.json");
  if (overrides.initialCfg) fs.writeFileSync(cfgPath, JSON.stringify(overrides.initialCfg));
  const posts = [];
  const ipc = [];
  const wins =
    overrides.windows !== undefined
      ? overrides.windows
      : [
          { webContents: { send: (ch, d) => ipc.push({ ch, d }) } },
          { webContents: { send: (ch, d) => ipc.push({ ch, d }) } },
        ];
  class H {
    constructor() {
      this.dataDir = dir;
    }
  }
  H.prototype._handleDeviceMessage = function () {
    this.origCalled = true;
  };
  applyYoyLinkVoiceMethods(H, {
    getPath: (kind, base) => (kind === "config" ? cfgPath : path.join(base, kind)),
    getWindows: () => wins,
    fetch: async (url, opts) => {
      posts.push({ url, opts });
      return { ok: true };
    },
    now: () => 12345,
  });
  const h = new H();
  return { h, posts, ipc, cfgPath, dir, H };
}
const posted = (posts, type) => {
  const p = posts.map((x) => JSON.parse(x.opts.body)).find((b) => JSON.parse(b.text).type === type);
  return p ? JSON.parse(p.text) : null;
};

// ── A. Desktop mixin pure logic ──────────────────────────────────────────
describe("A. mixin — voice_control → cfg + IPC broadcast + honest ack", () => {
  test("A1 mute: persists cfg.voice.enabled=false, broadcasts voice-toggle to ALL windows, acks", async () => {
    const { h, posts, ipc, cfgPath } = wire();
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "mute" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    expect(cfg.voice.enabled).toBe(false); // same file /voice writes
    expect(ipc.length).toBe(2); // every window notified
    expect(ipc[0].ch).toBe("voice-toggle");
    expect(ipc[0].d.enabled).toBe(false);
    expect(ipc[0].d.source).toBe("chat-link-phone");
    const ack = posted(posts, "voice_ack");
    expect(ack).toBeTruthy();
    expect(ack.action).toBe("mute");
    expect(ack.enabled).toBe(false);
  });

  test("A2 unmute: cfg.voice.enabled=true + IPC enabled:true + ack", async () => {
    const { h, posts, ipc, cfgPath } = wire();
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "unmute" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(JSON.parse(fs.readFileSync(cfgPath, "utf8")).voice.enabled).toBe(true);
    expect(ipc[0].d.enabled).toBe(true);
    expect(posted(posts, "voice_ack").enabled).toBe(true);
  });

  test("A3 config merge never wipes existing config keys", async () => {
    const { h, cfgPath } = wire({
      initialCfg: { models: ["m1"], personality: { name: "David" }, voice: { voice: "af_bella" } },
    });
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "mute" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    expect(cfg.models).toEqual(["m1"]); // untouched siblings
    expect(cfg.personality.name).toBe("David");
    expect(cfg.voice.voice).toBe("af_bella"); // sibling voice key kept
    expect(cfg.voice.enabled).toBe(false); // only the flag flipped
  });

  test("A4 config write failure → honest voice_error, never silent", async () => {
    const { applyYoyLinkVoiceMethods } = require(MIXIN);
    const posts = [];
    class H {
      constructor() {
        this.dataDir = "/nonexistent-w309";
      }
    }
    H.prototype._handleDeviceMessage = function () {};
    applyYoyLinkVoiceMethods(H, {
      getPath: () => "/nonexistent-w309/config.json", // writeFileSync will throw
      getWindows: () => [],
      fetch: async (url, opts) => {
        posts.push({ url, opts });
        return { ok: true };
      },
    });
    const h = new H();
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "mute" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    const err = posted(posts, "voice_error");
    expect(err).toBeTruthy();
    expect(err.stage).toBe("config");
    expect(err.error.length).toBeGreaterThan(0);
  });

  test("A5 unknown action → voice_error, no IPC, no cfg write", async () => {
    const { h, posts, ipc, cfgPath } = wire();
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "louder" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(posted(posts, "voice_error")).toBeTruthy();
    expect(ipc.length).toBe(0);
    expect(fs.existsSync(cfgPath)).toBe(false);
  });

  test("A6 envelope-wrapped frame (message+JSON text) routes too; non-control falls through", async () => {
    const { h, posts } = wire();
    const envelope = {
      type: "message",
      from: "phone",
      text: JSON.stringify({ yoyControl: true, voice_control: { action: "mute" } }),
    };
    h._handleDeviceMessage(envelope, "TOK1");
    await new Promise((r) => setTimeout(r, 20));
    expect(posted(posts, "voice_ack")).toBeTruthy(); // routed, not fallen through
    expect(h.origCalled).toBeUndefined(); // decorator returned early
    // non-control message → falls through to original dispatcher
    h._handleDeviceMessage({ type: "message", from: "phone", text: "hi" }, "TOK1");
    expect(h.origCalled).toBe(true);
  });

  test("A7 no windows (all closed) → cfg still saved, ack still sent, no crash", async () => {
    const { h, posts, ipc, cfgPath } = wire({ windows: [] });
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "phone", voice_control: { action: "mute" } },
      "TOK1",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(JSON.parse(fs.readFileSync(cfgPath, "utf8")).voice.enabled).toBe(false);
    expect(ipc.length).toBe(0);
    expect(posted(posts, "voice_ack")).toBeTruthy();
  });

  test("A8 bare frame with from!==phone or !yoyControl never triggers", async () => {
    const { h, posts } = wire();
    h._handleDeviceMessage(
      { yoyControl: true, type: "voice_control", from: "desktop", voice_control: { action: "mute" } },
      "TOK1",
    );
    h._handleDeviceMessage({ type: "voice_control", from: "phone", voice_control: { action: "mute" } }, "TOK1");
    await new Promise((r) => setTimeout(r, 20));
    expect(posts.length).toBe(0);
    expect(h.origCalled).toBe(true); // both fell through
  });
});

// ── B. Phone-side source assertions ──────────────────────────────────────
describe("B. phone chat.js — 🔇 sends voice_control + handles ack/error", () => {
  test("B1 toggleSpeaker sends voice_control mute/unmute over WS", () => {
    const src = chatJs();
    expect(src).toMatch(/voice_control/);
    expect(src).toMatch(/action: ttsEnabled \? 'unmute' : 'mute'/);
    // still cuts LOCAL speech too (belt and braces)
    expect(src).toMatch(/window\.speechSynthesis\.cancel\(\);\s*\n\s*_ttsQueue = \[\]/);
  });

  test("B2 handleIncoming handles voice_ack with honest desktop-voice copy", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'voice_ack'/);
    expect(src).toMatch(/講緊嗰句已即刻斷/); // the W309-u1 promise, verbatim
  });

  test("B3 handleIncoming handles voice_error (never fake success, W306 rule)", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'voice_error'/);
    expect(src).toMatch(/Desktop 靜音失敗/);
  });
});

// ── C. Regression — wiring order + prior-wave markers + syntax ────────────
describe("C. regression", () => {
  test("C1 mixin wired AFTER W308, BEFORE W297 gate (gate wraps last)", () => {
    const src = yoyLinkSrc();
    const iW308 = src.indexOf("applyYoyLinkEyevueMethods(YOYLinkHandler");
    const iW309 = src.indexOf("applyYoyLinkVoiceMethods(YOYLinkHandler");
    const iGate = src.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler");
    expect(iW308).toBeGreaterThan(-1);
    expect(iW309).toBeGreaterThan(iW308); // after W308
    expect(iGate).toBeGreaterThan(iW309); // gate still LAST
  });

  test("C2 W304-W308 markers intact (prior waves not regressed)", () => {
    const src = yoyLinkSrc();
    for (const m of [
      "applyYoyLinkRemoteControlMethods", // W292
      "applyYoyLinkEyevueMethods", // W308
      "applyYoyLinkRegistrationGate", // W297
    ])
      expect(src.indexOf(m)).toBeGreaterThan(-1);
    const chat = chatJs();
    expect(chat).toMatch(/eyevu_frame/); // W308 phone handler intact
    expect(chat).toMatch(/delivery_failed/); // W306 phone handler intact
  });

  test("C3 node --check passes on mixin + chat.js (syntax valid)", () => {
    const { execFileSync } = require("child_process");
    for (const f of [MIXIN, path.join(ROOT, "deploy", "chat-web", "chat.js")]) {
      execFileSync(process.execPath, ["--check", f], { timeout: 120000, stdio: "pipe" });
    }
  });
});
