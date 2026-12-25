/**
 * communication-behaviour-lock.test.js
 *
 * P2 from the cold-subsystem audit (2026-12-23): src/communication/ (1,364 lines,
 * 8 files) is the backbone of the channel layer (router / history / settings /
 * adapters) and had ZERO dedicated unit tests.
 *
 * These tests LOCK CURRENT BEHAVIOUR ONLY — no production code changes.
 * If a behaviour below is intentionally changed, update THIS FILE FIRST.
 *
 * Isolation rules (IMPORTANT — never touch the user's real files):
 *   - UnifiedHistory.HISTORY_FILE / UnifiedSettings.CONFIG_FILE are module-load
 *     constants pointing at ~/YOY/... — tests stub save() or use setConfigPath()
 *     with a temp file, and never call init() against the real path.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require_ = createRequire(import.meta.url);
const { MessageRouter } = require_("../../communication/router.js");
const { UnifiedHistory } = require_("../../communication/history.js");
const { UnifiedSettings } = require_("../../communication/settings.js");
const { ChannelAdapter } = require_("../../communication/adapters/base.js");
const { AdapterRegistry } = require_("../../communication/adapters/index.js");

// ── helpers ────────────────────────────────────────────────────────────────

/** A router whose disk-touching collaborators are neutralised. */
function makeRouter() {
  const router = new MessageRouter();
  router.history.save = () => {}; // never write ~/YOY/conversations.json
  router.history.store = vi.fn((message, response, channel, metadata = {}) => ({
    message,
    response,
    channel,
    metadata,
  }));
  router.settings.save = vi.fn(() => ({ success: true }));
  return router;
}

function makeHistory() {
  const h = new UnifiedHistory();
  h.save = () => {}; // never write ~/YOY/conversations.json
  return h;
}

afterEach(() => {
  delete global.chatroomRelay;
  delete global.yoyRelay;
});

// ══════════════════════════════════════════════════════════════════════════
// 1. MessageRouter — topic isolation helpers
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — topic binding helpers", () => {
  it("bindChannelToTopic stores a binding and getChannelTopicBinding returns it", () => {
    const r = makeRouter();
    r.bindChannelToTopic("telegram", "work");
    expect(r.getChannelTopicBinding("telegram")).toBe("work");
  });

  it("bindChannelToTopic(null/undefined) clears the binding", () => {
    const r = makeRouter();
    r.bindChannelToTopic("telegram", "work");
    r.bindChannelToTopic("telegram", null);
    expect(r.getChannelTopicBinding("telegram")).toBeNull();
    r.bindChannelToTopic("telegram", "work");
    r.bindChannelToTopic("telegram", undefined);
    expect(r.getChannelTopicBinding("telegram")).toBeNull();
  });

  it("getChannelTopicBinding returns null for an unbound channel", () => {
    const r = makeRouter();
    expect(r.getChannelTopicBinding("telegram")).toBeNull();
  });

  it("getActiveTopicId returns null when no relay is present", () => {
    const r = makeRouter();
    expect(r.getActiveTopicId()).toBeNull();
  });

  it("getActiveTopicId reads _activeTopicId from global.chatroomRelay (then yoyRelay)", () => {
    const r = makeRouter();
    global.chatroomRelay = { _activeTopicId: "reno" };
    expect(r.getActiveTopicId()).toBe("reno");
    delete global.chatroomRelay;
    global.yoyRelay = { _activeTopicId: "holiday" };
    expect(r.getActiveTopicId()).toBe("holiday");
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 2. MessageRouter — normalizeMessage
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — normalizeMessage", () => {
  it("delegates to adapter.normalize when the adapter provides one", async () => {
    const r = makeRouter();
    r.adapters.telegram = { normalize: (m) => ({ text: "from-adapter:" + m.raw }) };
    const out = await r.normalizeMessage({ raw: "x" }, "telegram");
    expect(out).toEqual({ text: "from-adapter:x" });
  });

  it("default normalization maps raw fields into the standard shape", async () => {
    const r = makeRouter();
    const out = await r.normalizeMessage(
      { message_id: 7, content: "hi", from: { id: 5 }, chat: { id: 9 }, date: 1000 },
      "telegram",
    );
    expect(out.id).toBe(7);
    expect(out.text).toBe("hi");
    expect(out.userId).toBe(5);
    expect(out.chatId).toBe(9);
    expect(out.channel).toBe("telegram");
    expect(out.timestamp).toBe(1000000); // date * 1000
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 3. MessageRouter — buildContext topic precedence
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — buildContext topic precedence", () => {
  it("explicit message.topicId wins over everything", async () => {
    const r = makeRouter();
    global.chatroomRelay = { _activeTopicId: "relay-topic" };
    r.bindChannelToTopic("telegram", "bound-topic");
    const ctx = await r.buildContext({ channel: "telegram", topicId: "explicit" });
    expect(ctx.topicId).toBe("explicit");
  });

  it("_boundTopicId is used when topicId is absent", async () => {
    const r = makeRouter();
    const ctx = await r.buildContext({ channel: "telegram", _boundTopicId: "bound-msg" });
    expect(ctx.topicId).toBe("bound-msg");
  });

  it("channel binding is used when the message carries no topic", async () => {
    const r = makeRouter();
    global.chatroomRelay = { _activeTopicId: "relay-topic" };
    r.bindChannelToTopic("telegram", "bound-topic");
    const ctx = await r.buildContext({ channel: "telegram" });
    expect(ctx.topicId).toBe("bound-topic");
  });

  it("active relay topic is used when nothing else is set", async () => {
    const r = makeRouter();
    global.chatroomRelay = { _activeTopicId: "relay-topic" };
    const ctx = await r.buildContext({ channel: "telegram" });
    expect(ctx.topicId).toBe("relay-topic");
  });

  it("falls back to 'home' when no topic can be resolved", async () => {
    const r = makeRouter();
    const ctx = await r.buildContext({ channel: "telegram" });
    expect(ctx.topicId).toBe("home");
  });

  it("context carries personality/ai/security/channel from settings + message", async () => {
    const r = makeRouter();
    const ctx = await r.buildContext({ channel: "telegram" });
    expect(ctx.channel).toBe("telegram");
    expect(ctx.personality).toBeTruthy();
    expect(ctx.ai).toBeTruthy();
    expect(typeof ctx.historyContext).toBe("string");
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 4. MessageRouter — processWithAI
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — processWithAI result handling", () => {
  const ctx = { historyContext: "", ai: { provider: null, model: null } };

  it("returns the documented fallback string when no AI processor is set", async () => {
    const r = makeRouter();
    expect(await r.processWithAI("hi", ctx)).toBe("AI not configured. Please set up your API key in Settings.");
  });

  it("returns a plain string result as-is", async () => {
    const r = makeRouter();
    r.setAIProcessor(async () => "pong");
    expect(await r.processWithAI("hi", ctx)).toBe("pong");
  });

  it("unwraps {response} then {error} then {message}, else JSON-stringifies", async () => {
    const r = makeRouter();
    r.setAIProcessor(async () => ({ response: "R" }));
    expect(await r.processWithAI("hi", ctx)).toBe("R");
    r.setAIProcessor(async () => ({ error: "E" }));
    expect(await r.processWithAI("hi", ctx)).toBe("E");
    r.setAIProcessor(async () => ({ message: "M" }));
    expect(await r.processWithAI("hi", ctx)).toBe("M");
    r.setAIProcessor(async () => ({ other: 1 }));
    expect(await r.processWithAI("hi", ctx)).toBe('{"other":1}');
  });

  it("returns the friendly error string when the AI processor throws", async () => {
    const r = makeRouter();
    r.setAIProcessor(async () => {
      throw new Error("boom");
    });
    expect(await r.processWithAI("hi", ctx)).toBe("Sorry, I encountered an error processing your request.");
  });

  it("prefers memorySystem.generateSystemPrompt() over settings fallback", async () => {
    const r = makeRouter();
    let seenSystemPrompt = null;
    r.setMemorySystem({ generateSystemPrompt: () => "SOUL PROMPT" });
    r.setAIProcessor(async (_text, sys) => {
      seenSystemPrompt = sys;
      return "ok";
    });
    await r.processWithAI("hi", ctx);
    expect(seenSystemPrompt).toBe("SOUL PROMPT");
  });

  it("falls back to settings.getSystemPrompt() when no memorySystem is set", async () => {
    const r = makeRouter();
    let seenSystemPrompt = null;
    r.settings.config = { aiName: "Grace" };
    r.setAIProcessor(async (_text, sys) => {
      seenSystemPrompt = sys;
      return "ok";
    });
    await r.processWithAI("hi", ctx);
    expect(seenSystemPrompt).toBe("You are Grace.");
  });

  it("appends context.historyContext to the system prompt", async () => {
    const r = makeRouter();
    let seenSystemPrompt = null;
    r.setMemorySystem({ generateSystemPrompt: () => "SOUL" });
    r.setAIProcessor(async (_text, sys) => {
      seenSystemPrompt = sys;
      return "ok";
    });
    await r.processWithAI("hi", { historyContext: "\nCTX", ai: {} });
    expect(seenSystemPrompt).toBe("SOUL\nCTX");
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 5. MessageRouter — sendToChannel / broadcast
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — sendToChannel / broadcast", () => {
  it("sendToChannel returns an error for an unknown channel", async () => {
    const r = makeRouter();
    expect(await r.sendToChannel("nope", "hi")).toEqual({
      success: false,
      error: "Channel not found",
    });
  });

  it("sendToChannel reports success and returns adapter errors", async () => {
    const r = makeRouter();
    r.adapters.telegram = { send: async () => {} };
    expect(await r.sendToChannel("telegram", "hi")).toEqual({ success: true });

    r.adapters.telegram = {
      send: async () => {
        throw new Error("net down");
      },
    };
    expect(await r.sendToChannel("telegram", "hi")).toEqual({
      success: false,
      error: "net down",
    });
  });

  it("broadcast skips channels disabled by settings", async () => {
    const r = makeRouter();
    r.settings.config = { channels: { telegram: { enabled: false } } };
    const send = vi.fn();
    r.adapters.telegram = { send };
    r.adapters.desktop = { send: async () => {} };
    const res = await r.broadcast("hello");
    expect(send).not.toHaveBeenCalled();
    expect(res.telegram).toBeUndefined();
    expect(res.desktop).toEqual({ success: true });
  });

  it("broadcast records per-channel errors without aborting the loop", async () => {
    const r = makeRouter();
    r.adapters.telegram = {
      send: async () => {
        throw new Error("tg fail");
      },
    };
    r.adapters.desktop = { send: async () => {} };
    const res = await r.broadcast("hello");
    expect(res.telegram).toEqual({ success: false, error: "tg fail" });
    expect(res.desktop).toEqual({ success: true });
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 6. MessageRouter — receiveMessage
// ══════════════════════════════════════════════════════════════════════════

describe("MessageRouter — receiveMessage", () => {
  it("processes a message, broadcasts to other channels, and stores history", async () => {
    const r = makeRouter();
    const tgSend = vi.fn();
    const deskSend = vi.fn();
    r.adapters.telegram = { send: tgSend };
    r.adapters.desktop = { send: deskSend };
    r.setAIProcessor(async () => "pong");

    const out = await r.receiveMessage("telegram", { text: "ping" });

    expect(out).toEqual({ success: true, response: "pong" });
    expect(r.history.store).toHaveBeenCalledTimes(1);
    const [msg, resp, ch] = r.history.store.mock.calls[0];
    expect(msg).toBe("ping");
    expect(resp).toBe("pong");
    expect(ch).toBe("telegram");
    // desktop receives the user echo + the AI response
    expect(deskSend).toHaveBeenCalledWith("[User (telegram)]: ping", {});
    expect(deskSend).toHaveBeenCalledWith("pong", expect.any(Object));
  });

  it("desktop-origin messages are NOT broadcast to external channels", async () => {
    const r = makeRouter();
    const tgSend = vi.fn();
    const deskSend = vi.fn();
    r.adapters.telegram = { send: tgSend };
    r.adapters.desktop = { send: deskSend };
    r.setAIProcessor(async () => "pong");

    await r.receiveMessage("desktop", { text: "ping" });

    expect(tgSend).not.toHaveBeenCalled();
    expect(deskSend).toHaveBeenCalledWith("pong", expect.any(Object));
  });

  it("returns {success:false, error} when normalization throws", async () => {
    const r = makeRouter();
    r.adapters.telegram = {
      normalize: () => {
        throw new Error("bad payload");
      },
    };
    const out = await r.receiveMessage("telegram", {});
    expect(out).toEqual({ success: false, error: "bad payload" });
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 7. UnifiedHistory
// ══════════════════════════════════════════════════════════════════════════

describe("UnifiedHistory — store()", () => {
  it("stores an entry with the locked shape", () => {
    const h = makeHistory();
    const e = h.store("hello", "world", "telegram", { topicId: "home", messageId: 3 });
    expect(e.id).toMatch(/^conv_\d+_[a-z0-9]+$/);
    expect(typeof e.timestamp).toBe("number");
    expect(e.userMessage).toBe("hello");
    expect(e.aiMessage).toBe("world");
    expect(e.channel).toBe("telegram");
    expect(e.topicId).toBe("home");
    expect(e.channelMessageId).toBe(3);
    expect(e.tags).toEqual([]);
    expect(e.processingTime).toBe(0);
    expect(Array.isArray(e.topics)).toBe(true);
    expect(typeof e.importance).toBe("number");
  });

  it("topicId defaults to null when metadata omits it", () => {
    const h = makeHistory();
    expect(h.store("a", "b", "telegram").topicId).toBeNull();
  });

  it("importance: base 0.3, 'remember' bumps to 0.8, long message adds 0.2 (capped 0.9)", () => {
    const h = makeHistory();
    expect(h.store("hello", "hi", "telegram").importance).toBe(0.3);
    expect(h.store("please remember this", "ok", "telegram").importance).toBe(0.8);
    expect(h.store("x".repeat(201), "ok", "telegram").importance).toBe(0.5);
    expect(h.store("remember " + "x".repeat(201), "ok", "telegram").importance).toBe(0.9);
  });

  it("extractTopics detects keyword families (stonework / coding)", () => {
    const h = makeHistory();
    expect(h.extractTopics("the marble kitchen benchtop")).toContain("stonework");
    expect(h.extractTopics("debug this javascript function")).toContain("coding");
    expect(h.extractTopics("zzz")).toEqual([]);
  });

  it("caps the store at 10,000 conversations (drops oldest)", () => {
    const h = makeHistory();
    h.conversations = Array.from({ length: 10000 }, (_, i) => ({ timestamp: i }));
    h.store("new", "entry", "telegram");
    expect(h.conversations.length).toBe(10000);
    expect(h.conversations[9999].userMessage).toBe("new");
  });
});

describe("UnifiedHistory — queries", () => {
  function seeded() {
    const h = makeHistory();
    h.store("marble kitchen", "sure", "telegram", { topicId: "work" });
    h.store("holiday plan", "ok", "desktop", { topicId: "home" });
    h.store("legacy entry", "ok", "telegram"); // topicId null
    return h;
  }

  it("getByChannel filters by channel", () => {
    const h = seeded();
    expect(h.getByChannel("desktop")).toHaveLength(1);
    expect(h.getByChannel("telegram")).toHaveLength(2);
  });

  it("search is case-insensitive across user and AI messages", () => {
    const h = seeded();
    expect(h.search("MARBLE")).toHaveLength(1);
    expect(h.search("SUR sure")).toHaveLength(0);
    expect(h.search("sure")).toHaveLength(1);
  });

  it("getStats counts conversations per channel", () => {
    const h = seeded();
    expect(h.getStats()).toEqual({ telegram: 2, desktop: 1 });
  });

  it("getContextForAI is topic-scoped (never mixes topics)", () => {
    const h = seeded();
    const ctx = h.getContextForAI(5, "work");
    expect(ctx).toContain("marble kitchen");
    expect(ctx).not.toContain("holiday plan");
    expect(ctx).toContain("Recent conversation context:");
  });

  it("getContextForAI falls back to legacy (unscoped) entries when a topic has none", () => {
    const h = seeded();
    const ctx = h.getContextForAI(5, "brand-new-topic");
    expect(ctx).toContain("legacy entry");
    expect(ctx).not.toContain("marble kitchen");
  });

  it("getContextForAI returns an empty string when there is nothing to say", () => {
    const h = makeHistory();
    expect(h.getContextForAI(5, "work")).toBe("");
    expect(h.getContextForAI(5)).toBe("");
  });

  it("clear() empties the store", () => {
    const h = seeded();
    h.clear();
    expect(h.export()).toEqual([]);
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 8. UnifiedSettings
// ══════════════════════════════════════════════════════════════════════════

describe("UnifiedSettings — defaults and get()", () => {
  it("get() returns the documented default shape", () => {
    const s = new UnifiedSettings();
    const c = s.get();
    expect(c.ai.provider).toBeNull();
    expect(c.ai.temperature).toBe(0.7);
    expect(c.ai.maxTokens).toBe(4096);
    expect(c.personality.aiName).toBe("YOY AI");
    expect(c.personality.masterName).toBe("User");
    expect(c.personality.gender).toBe("neutral");
    expect(c.security.powerMode).toBe("standard");
    expect(c.memory).toEqual({ enabled: true, contextWindow: 10 });
    expect(c.channels).toEqual({});
  });

  it("ai.provider/model fall back to the first usable apiKeys entry", () => {
    const s = new UnifiedSettings();
    s.config = { apiKeys: [{ key: "k", provider: "openai", model: "gpt-x" }] };
    expect(s.get().ai.provider).toBe("openai");
    expect(s.get().ai.model).toBe("gpt-x");
  });

  it("load(existingConfig) adopts the passed object as config", () => {
    const s = new UnifiedSettings();
    s.load({ aiName: "Grace" });
    expect(s.get().personality.aiName).toBe("Grace");
  });
});

describe("UnifiedSettings — getSystemPrompt", () => {
  it("default prompt is 'You are <aiName>.'", () => {
    const s = new UnifiedSettings();
    expect(s.getSystemPrompt()).toBe("You are YOY AI.");
  });

  it("appends customInstructions and length/humor/emoji modifiers", () => {
    const s = new UnifiedSettings();
    s.config = {
      aiName: "Grace",
      customInstructions: "Be direct.",
      responseLength: "short",
      humor: "none",
      emoji: "off",
    };
    expect(s.getSystemPrompt()).toBe(
      "You are Grace. Be direct. Give brief, to-the-point answers. Do not use humor. Do not use emojis.",
    );
  });

  it("long responseLength uses the comprehensive wording", () => {
    const s = new UnifiedSettings();
    s.config = { responseLength: "long" };
    expect(s.getSystemPrompt()).toContain("Provide comprehensive, detailed responses.");
  });
});

describe("UnifiedSettings — channel enablement + listeners", () => {
  it("channels are enabled by default; explicit enabled:false disables", () => {
    const s = new UnifiedSettings();
    expect(s.isChannelEnabled("telegram")).toBe(true);
    s.config = { channels: { telegram: { enabled: false } } };
    expect(s.isChannelEnabled("telegram")).toBe(false);
  });

  it("legacy single-channel config (config.channel) is honoured", () => {
    const s = new UnifiedSettings();
    s.config = { channel: { enabled: false } };
    expect(s.isChannelEnabled("telegram")).toBe(false);
  });

  it("onChange listeners are notified with the resolved settings", () => {
    const s = new UnifiedSettings();
    const seen = [];
    s.onChange((cfg) => seen.push(cfg.personality.aiName));
    s.config = { aiName: "Grace" };
    s.notifyListeners();
    expect(seen).toEqual(["Grace"]);
  });

  it("a throwing listener does not break the others", () => {
    const s = new UnifiedSettings();
    const ok = vi.fn();
    s.onChange(() => {
      throw new Error("listener blew up");
    });
    s.onChange(ok);
    expect(() => s.notifyListeners()).not.toThrow();
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it("save() merges new settings into the existing config and writes to the set path", () => {
    const tmp = path.join(os.tmpdir(), `yoy-comm-test-${Date.now()}.json`);
    try {
      const s = new UnifiedSettings();
      s.setConfigPath(tmp);
      s.config = { aiName: "YOY AI", masterName: "Boss" };
      const res = s.save({ aiName: "Grace" });
      expect(res).toEqual({ success: true });
      expect(s.config.aiName).toBe("Grace");
      expect(s.config.masterName).toBe("Boss"); // merge, not replace
      expect(fs.existsSync(tmp)).toBe(true);
      expect(JSON.parse(fs.readFileSync(tmp, "utf8")).aiName).toBe("Grace");
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch (_) {
        /* ignore */
      }
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════
// 9. ChannelAdapter base + AdapterRegistry
// ══════════════════════════════════════════════════════════════════════════

describe("ChannelAdapter — base contract", () => {
  it("starts disabled, init() enables unless enabled:false, getName works", async () => {
    const a = new ChannelAdapter("demo");
    expect(a.isEnabled()).toBe(false);
    await a.init({});
    expect(a.isEnabled()).toBe(true);
    await a.init({ enabled: false });
    expect(a.isEnabled()).toBe(false);
    expect(a.getName()).toBe("demo");
  });

  it("send() and receive() throw the documented not-implemented errors", async () => {
    const a = new ChannelAdapter("demo");
    await expect(a.send("hi", {})).rejects.toThrow("demo adapter: send() not implemented");
    await expect(a.receive({})).rejects.toThrow("demo adapter: receive() not implemented");
  });

  it("normalize() maps raw fields and stamps the adapter name as channel", () => {
    const a = new ChannelAdapter("telegram");
    const n = a.normalize({ message_id: 1, text: "hi", from: { id: 2 }, chat: { id: 3 } });
    expect(n.channel).toBe("telegram");
    expect(n.id).toBe(1);
    expect(n.text).toBe("hi");
    expect(n.userId).toBe(2);
    expect(n.chatId).toBe(3);
  });
});

describe("AdapterRegistry — adapter wiring", () => {
  it("init() registers the desktop adapter and NOT telegram (409-conflict guard)", async () => {
    const reg = new AdapterRegistry();
    await reg.init({});
    expect(Object.keys(reg.getAll())).toEqual(["desktop"]);
    expect(reg.getAll().telegram).toBeUndefined();
  });

  it("get / register / getStatus / getEnabled behave as documented", async () => {
    const reg = new AdapterRegistry();
    await reg.init({});
    expect(reg.get("desktop").getName()).toBe("desktop");
    expect(reg.getStatus()).toEqual({ desktop: { enabled: true, name: "desktop" } });
    expect(Object.keys(reg.getEnabled())).toEqual(["desktop"]);

    const stub = { isEnabled: () => true, getName: () => "stub", send: async () => {} };
    reg.register("stub", stub);
    expect(reg.get("stub")).toBe(stub);
  });

  it("updateConfig() re-inits the named adapter", async () => {
    const reg = new AdapterRegistry();
    const init = vi.fn(async () => {});
    reg.register("x", { init, isEnabled: () => true, getName: () => "x" });
    await reg.updateConfig("x", { enabled: false });
    expect(init).toHaveBeenCalledWith({ enabled: false });
  });

  it("startAllPolling wires the handler and stopAllPolling stops polling", async () => {
    const reg = new AdapterRegistry();
    const stopPolling = vi.fn();
    let handler = null;
    reg.register("x", {
      isEnabled: () => true,
      getName: () => "x",
      startPolling: (cb) => {
        handler = cb;
      },
      stopPolling,
    });
    const received = [];
    reg.startAllPolling(async (name, msg) => received.push([name, msg]));
    await handler({ text: "hi" });
    expect(received).toEqual([["x", { text: "hi" }]]);
    reg.stopAllPolling();
    expect(stopPolling).toHaveBeenCalledTimes(1);
  });
});
