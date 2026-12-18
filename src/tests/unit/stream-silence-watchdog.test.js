/**
 * stream-silence-watchdog.test.js — regression test for 2026-09-28 patch
 * Symptom: long instruction → empty broadcast dropped → stream-done never arrives
 *          → typing indicator hangs forever → user must manually "please continue".
 * Fix: drop-site arms _streamSilenceWatchdog(responseId); after 120s with no
 *      stream-chunk/stream-done claim, recover via history render → bounded
 *      auto-retry → honest error bubble.
 *
 * Strategy: source-text assertions on the REAL production file (no copies) +
 * jsdom behavioural test with fake timers exercising the extracted watchdog.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.resolve(__dirname, "../../renderer/js/index-inline-1.js");
const src = readFileSync(RENDERER, "utf8")
  // [2026-11-07 seam-7] the drop-site call lives in the onnewchat part after the
  // relay-listener tail split — concat so the source pin survives the layout.
  + readFileSync(path.resolve(__dirname, "../../renderer/js/index-inline-onnewchat.js"), "utf8");
// u243 seam-4 (2026-11-02): watchdog fn moved byte-verbatim into its part file
// (index-inline-stream-watchdog.js); host keeps only the window-guarded call-site.
// Fn-body source guards now read the PART; call-site guard still reads the HOST.
const PART = path.resolve(__dirname, "../../renderer/js/index-inline-stream-watchdog.js");
const part = readFileSync(PART, "utf8");

// Extract the real watchdog function body from the production file so the
// behavioural test runs the SAME code that ships.
const fnStart = part.indexOf("function _streamSilenceWatchdog");
const fnEnd = part.indexOf("// ── End Stream Silence Watchdog");
expect(fnStart, "watchdog fn present in production source").toBeGreaterThan(0);
const fnSrc = part.slice(fnStart, fnEnd);

describe("source-level guards (production file)", () => {
  it("drop-site arms the watchdog before returning", () => {
    expect(src).toContain("_streamSilenceWatchdog(data.responseId);");
    const callIdx = src.indexOf("_streamSilenceWatchdog(data.responseId);");
    const dropIdx = src.indexOf("dropped EMPTY AI broadcast");
    expect(callIdx).toBeGreaterThan(dropIdx);
  });
  it("watchdog exists with 120s window", () => {
    expect(part).toContain("function _streamSilenceWatchdog");
    expect(fnSrc).toContain("120000");
  });
  it("case 1: stream-won is a silent no-op (dedup respected)", () => {
    expect(fnSrc).toContain("_seenResponseIds.has(responseId)");
  });
  it("case 2: pending-hold path not double-claimed", () => {
    expect(fnSrc).toContain("_pendingOnNewChatRenders.has(responseId)");
  });
  it("retry is bounded — shares per-text guard with cold-start retry", () => {
    expect(fnSrc).toContain("_yoyAutoRetriedTexts");
    expect(fnSrc).toContain("sendMessage()");
  });
  it("final fallback is an honest error bubble — never dead silence", () => {
    expect(fnSrc).toContain("_createAssistantBubble(");
    expect(fnSrc).toContain("⚠️");
  });
});

describe("behavioural (jsdom + fake timers, real fn body)", () => {
  let seen, pending, bubbleCalls, sends, retried, ctx;
  beforeEach(() => {
    seen = new Set();
    pending = new Map();
    bubbleCalls = [];
    sends = 0;
    retried = new Set();
    ctx = {
      _seenResponseIds: seen,
      _pendingOnNewChatRenders: pending,
      _createAssistantBubble: (t) => bubbleCalls.push(t),
      sendMessage: () => sends++,
      _lastUserMessageText: "please fix the thing",
      console: { warn: () => {}, error: () => {} },
    };
    ctx.window = { _yoyAutoRetriedTexts: retried, __yoyBridge: { getChatHistory: () => [] } };
    ctx.setTimeout = (fn, ms) => {
      ctx._delay = ms;
      ctx._fn = fn;
      return 1;
    };
    // Build the watchdog in ctx scope using the REAL source text.
    const factory = new Function(
      "_seenResponseIds",
      "_pendingOnNewChatRenders",
      "_createAssistantBubble",
      "sendMessage",
      "_lastUserMessageText",
      "window",
      "setTimeout",
      "console",
      fnSrc + "\nreturn _streamSilenceWatchdog;",
    );
    ctx._wd = factory(
      seen,
      pending,
      ctx._createAssistantBubble,
      ctx.sendMessage,
      ctx._lastUserMessageText,
      ctx.window,
      ctx.setTimeout,
      ctx.console,
    );
  });

  it("arms a 120s timer", () => {
    ctx._wd("resp-1");
    expect(ctx._delay).toBe(120000);
  });

  it("case 1: stream won → no-op, nothing rendered/sent", () => {
    seen.add("resp-1");
    ctx._wd("resp-1");
    ctx._fn();
    expect(bubbleCalls.length).toBe(0);
    expect(sends).toBe(0);
  });

  it("case 2: pending hold → no-op", () => {
    pending.set("resp-2", 123);
    ctx._wd("resp-2");
    ctx._fn();
    expect(bubbleCalls.length).toBe(0);
    expect(sends).toBe(0);
  });

  it("case 4: total silence → exactly one auto-retry, second time error bubble", () => {
    ctx._wd("resp-3");
    ctx._fn();
    expect(sends).toBe(1); // recovered by bounded retry
    expect(bubbleCalls.length).toBe(0);
    // silent-drop again for a DIFFERENT responseId but SAME user text:
    ctx._wd("resp-4");
    ctx._fn();
    expect(sends).toBe(1); // guard blocks a second resend
    expect(bubbleCalls.length).toBe(1); // honest error bubble instead
    expect(bubbleCalls[0]).toContain("⚠️");
  });

  it("case 3: history has final text → renders it and registers dedup", () => {
    ctx.window.__yoyBridge.getChatHistory = () => [
      { isAI: false, text: "user" },
      { isAI: true, responseId: "resp-5", text: "FINAL ANSWER" },
    ];
    ctx._wd("resp-5");
    ctx._fn();
    expect(bubbleCalls).toEqual(["FINAL ANSWER"]);
    expect(seen.has("resp-5")).toBe(true);
    expect(sends).toBe(0); // no duplicate work
  });
});
