/**
 * ROW 54 — "a reply can render and never persist" (RED test, authoring beat 2026-11-21 09:12)
 *
 * RED CASE (Grace, 2026-11-21, corroborated live):
 *   renderer logs "stream-done: selector matched TYPING INDICATOR bubble — guarded"
 *   then "rescue render — text arrived but no bubble existed (first-msg cold path)",
 *   and getChatHistory() afterwards returns the user message and NO assistant message.
 * GREEN CONTROL (T16, own run):
 *   forced-401 primary -> fallback answer rendered AND persisted to topics/home/history.json.
 *
 * PINNED CONCLUSION (Charles 09:36): persistence only happens on the normal render
 * path — main-side relay pipeline (relay-pm-pipeline.js L273-308 pushes the assistant
 * turn into _requestHistoryRef and calls topicManager.saveTopicHistory()/saveHistory()).
 * The renderer-side RESCUE path in index-inline-stream-done.js (_sdRescueNoBubble,
 * L29-40) only appends DOM via _createAssistantBubble and NEVER writes history —
 * there is no renderer->main persistence call on the rescue path at all.
 *
 * This test drives the registered stream-done callback with a non-empty fullText
 * while the ONLY assistant node is the #typing-indicator bubble (Grace's exact
 * DOM state) and asserts the turn is PERSISTED (a history/topic writer carries the
 * text). It MUST FAIL today: the rescue path renders but never persists.
 *
 * Harness fidelity notes:
 *  - index-inline-stream-done.js is a renderer split file: its stream-state and
 *    helper externals live in index-inline-1.js / index-tail*.js (owners verified
 *    2026-11-21). They are provided here as faithful globals, exactly as load order
 *    supplies them in the app (see file header: index-inline-1 < THIS < index-tail).
 *  - splitIntoBubbles stub keeps the documented single-segment contract for short
 *    replies ("returns 1 segment for short replies (no-op)").
 *  - The persistence contract is expressed through the only renderer->main seam the
 *    renderer can legally use: window.electronAPI.invoke(channel, ...) (preload
 *    allowlist carries the topic:* family). A compliant fix must emit a
 *    history/topic writer call carrying the final text. Today ZERO such calls happen.
 *  - Product files untouched: r99/w1110 pins are code-vs-pinned-commit guards and
 *    need no re-pin for adding this test.
 */

import fs from "fs";
import path from "path";
import vm from "vm";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

const SRC = path.join(process.cwd(), "src", "renderer", "js", "index-inline-stream-done.js");

const TURN_TEXT = "Row54 rescue probe — this assistant turn must land in history.json.";

function buildHarness() {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div id="messages">
         <div class="message user"><div class="message-bubble">hello</div></div>
         <div class="message assistant" id="typing-indicator">
           <div class="message-bubble">…</div>
         </div>
       </div>
     </body></html>`,
    { url: "http://localhost/", pretendToBeVisual: false },
  );

  const persistCalls = [];
  const warns = [];
  const handlers = {};

  const sandbox = {
    console: {
      log: () => {},
      warn: (...a) => warns.push(a.map(String).join(" ")),
      error: (...a) => warns.push(a.map(String).join(" ")),
    },
    setTimeout,
    clearTimeout,
    // stream-state externals — owners: index-inline-1.js L84-92 (let decls)
    _streamBubble: null,
    _streamContent: null,
    _streamText: "",
    _streamId: null,
    _streamTTSActive: false,
    _streamTTSBuffer: "",
    _streamTTSLang: "en",
    _recentMsgDedup: new Set(),
    _seenResponseIds: new Set(),
    _lastStreamedText: "",
    _lastStreamedAt: 0,
    _ttsEnabled: false,
    // helper externals — owners: index-inline-1.js / index-tail-message.js / index-tail.js
    log: () => {},
    clearProgressHeartbeat: () => {},
    _stopStreamTimer: () => {},
    updateContextFill: () => {},
    splitIntoBubbles: (t) => [t || ""],
    _takeQueuedImagesForActiveTopic: () => [],
    _attachTokenBadge: () => {},
    // DOM-only bubble creator — mirrors the real creator's contract (appends an
    // assistant message into #messages, returns the bubble). Persistence is NOT
    // this function's job in the real app either — that is exactly the bug.
    _createAssistantBubble: (text) => {
      const wrap = dom.window.document.createElement("div");
      wrap.className = "message assistant";
      const bub = dom.window.document.createElement("div");
      bub.className = "message-bubble";
      bub.textContent = text || "";
      wrap.appendChild(bub);
      dom.window.document.getElementById("messages").appendChild(wrap);
      return bub;
    },
  };
  sandbox.window = dom.window;
  sandbox.document = dom.window.document;
  sandbox.window.YOY = {
    onStreamDone: (cb) => {
      handlers.onStreamDone = cb;
    },
    loadConfig: async () => ({}),
  };
  // The ONLY legal renderer->main seam (preload allowlist). Persistence contract:
  // at least one history/topic write carrying the final text must happen.
  sandbox.window.electronAPI = {
    invoke: async (channel, ...args) => {
      persistCalls.push({ channel, args });
      return { ok: true };
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), sandbox, { filename: "index-inline-stream-done.js" });
  sandbox._yoyRegisterStreamDone(); // in-file registration seam (L646)
  return { sandbox, dom, persistCalls, warns, handlers };
}

describe("ROW 54 — a turn that only rescue-renders must still persist", () => {
  it("stream-done with non-empty fullText while the only assistant node is #typing-indicator persists the turn", async () => {
    const { dom, persistCalls, warns, handlers } = buildHarness();
    expect(typeof handlers.onStreamDone).toBe("function");

    await handlers.onStreamDone({
      streamId: "row54-red-1",
      topicId: "home",
      fullText: TURN_TEXT,
      latencyMs: 42,
    });

    // ── Scenario fidelity: we must have hit Grace's exact arms ──────────────
    const warnBlob = warns.join("\n");
    expect(warnBlob).toContain("selector matched TYPING INDICATOR bubble — guarded");
    expect(warnBlob).toContain("rescue render — text arrived but no bubble existed");

    // ── GREEN side: the rescue DID render the answer into the DOM ───────────
    const bubble = dom.window.document.querySelector("#messages .message.assistant:not(#typing-indicator) .message-bubble");
    expect(bubble).toBeTruthy();
    expect(bubble.textContent).toBe(TURN_TEXT);

    // ── RED side (THE PIN): the turn must be PERSISTED ─────────────────────
    // Contract: some history/topic writer call must carry the final text
    // (today the main pipeline does this on the normal path via
    // topicManager.saveTopicHistory / relay.saveHistory — the rescue path
    // does neither, and the renderer has no persistence call at all).
    const persisted = persistCalls.some(
      (c) =>
        /(^|:)history|topic:(history|save|append)/i.test(c.channel) &&
        JSON.stringify(c.args).includes(TURN_TEXT),
    );
    expect(persisted, [
      "ROW 54 RED: rendered but never persisted.",
      `renderer persistence calls observed: ${JSON.stringify(persistCalls)}`,
      "rescue path (_sdRescueNoBubble, index-inline-stream-done.js) only appends DOM",
      "via _createAssistantBubble and never writes history — normal-path persistence",
      "lives in relay-pm-pipeline.js (history push + saveTopicHistory/saveHistory),",
      "so a rescue-rendered turn is lost from topics/home/history.json on reload.",
    ].join(" ")).toBe(true);
  });
});
