import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";

/**
 * ROW: OPS / app:assistant-stream-bubble-never-finalizes  (2026-11-24)
 *
 * Live RED (port 9260, CDP): after a turn completes, #messages still holds
 * `div.message.assistant#stream-msg-<streamId>` nodes — 3 of them, the oldest
 * opened 13:34 and still present at 15:55. The id is a TRANSIENT in-progress
 * handle: created by index-inline-stream-chunk.js:148 (`div.id = "stream-msg-" +
 * data.streamId`) and queried by the chunk-reuse path (chunk.js:289). The
 * finalize owner is `_sdFinalizeStreamBubble` (index-inline-stream-done.js:577):
 * it renders the final markdown, stamps dataset.rawText / dataset.role, wires
 * the context menu — and never releases the id. So every finished turn keeps a
 * permanent `[id^=stream-msg]` node: the UI looks permanently mid-stream.
 *
 * Contract pinned here (DOM-based, owner called for real — the function source
 * is sliced out of the live file, so these assertions cannot pass against a
 * stale copy):
 *   1. after the owner runs, `[id^=stream-msg]` is gone from the document.
 *   2. the stable handle `data-stream-id` on `.message-bubble` SURVIVES — that
 *      is what `_sdResolveActiveBubble` resolves by, so removing it would break
 *      topic switching / dedup.
 *   3. the rendered body + dataset.rawText are untouched by the id release.
 */

const SRC_PATH = join(__dirname, "../../renderer/js/index-inline-stream-done.js");
const START = "function _sdFinalizeStreamBubble(data) {";
const END = "function _sdResolveActiveBubble(_finalText, data) {";

/** Slice the live owner out of the renderer file — no copied body, no drift. */
function loadFinalizeOwner() {
  const src = readFileSync(SRC_PATH, "utf8");
  const i = src.indexOf(START);
  const j = src.indexOf(END);
  expect(i, "finalize owner not found in index-inline-stream-done.js").toBeGreaterThan(-1);
  expect(j, "end anchor not found").toBeGreaterThan(i);
  const body = src.slice(i, j);
  // eslint-disable-next-line no-new-func -- test harness: evaluate the real owner with stubs
  const factory = new Function(
    "_streamBubble",
    "_sdExtractMediaItems",
    "_sdRenderStreamBody",
    "_sdInjectStreamToolImages",
    "_showDeskCtxMenu",
    "localStorage",
    `${body}\nreturn _sdFinalizeStreamBubble;`,
  );
  return factory;
}

function mountDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="messages"></div></body></html>', {
    url: "http://localhost/", // jsdom refuses localStorage on opaque origins
  });
  global.document = dom.window.document;
  global.window = dom.window;
  global.localStorage = dom.window.localStorage;
  return dom;
}

describe("stream bubble finalize releases the transient stream-msg id", () => {
  beforeEach(() => {
    mountDom();
  });

  it("removes [id^=stream-msg] while keeping data-stream-id + rendered body", () => {
    const doc = global.document;
    const messages = doc.getElementById("messages");

    // Live shape from chunk.js:146-158
    const node = doc.createElement("div");
    node.className = "message assistant";
    node.id = "stream-msg-1795487670619";
    const bubble = doc.createElement("div");
    bubble.className = "message-bubble";
    bubble.setAttribute("data-stream-id", "1795487670619");
    bubble.textContent = "streaming…";
    node.appendChild(bubble);
    messages.appendChild(node);

    // Pre-condition (the live RED): the transient id is present while streaming.
    expect(doc.querySelectorAll("[id^=stream-msg]").length).toBe(1);

    const factory = loadFinalizeOwner();
    const finalize = factory(
      bubble, // production: _streamBubble is the inner .message-bubble (chunk.js:161)
      () => ({ cleanText: "hello", streamImages: [] }),
      () => ({ mediaHtml: "", formatted: "<p>hello</p>" }),
      () => {},
      () => {},
      { getItem: () => "16px" },
    );

    finalize({ fullText: "hello", streamId: "1795487670619" });

    // 1. the transient handle is released — a completed turn leaves no stream node
    expect(doc.querySelector("[id^=stream-msg]")).toBeNull();
    // 2. the stable handle survives (resolved by _sdResolveActiveBubble)
    expect(bubble.getAttribute("data-stream-id")).toBe("1795487670619");
    // 3. the finalize itself still did its job (dataset is stamped on .message-bubble)
    expect(bubble.dataset.rawText).toBe("hello");
    expect(bubble.dataset.role).toBe("assistant");
    expect(bubble.innerHTML).toContain("<p>hello</p>");
  });

  it("is idempotent — a node without a stream-msg id is finalised without throwing", () => {
    const doc = global.document;
    const node = doc.createElement("div");
    node.className = "message assistant";
    const bubble = doc.createElement("div");
    bubble.className = "message-bubble";
    bubble.setAttribute("data-stream-id", "42");
    node.appendChild(bubble);
    doc.getElementById("messages").appendChild(node);

    const factory = loadFinalizeOwner();
    const finalize = factory(
      bubble, // production: _streamBubble is the inner .message-bubble (chunk.js:161)
      () => ({ cleanText: "x", streamImages: [] }),
      () => ({ mediaHtml: "", formatted: "<p>x</p>" }),
      () => {},
      () => {},
      { getItem: () => null },
    );

    expect(() => finalize({ fullText: "x", streamId: "42" })).not.toThrow();
    expect(node.hasAttribute("id")).toBe(false);
    expect(bubble.getAttribute("data-stream-id")).toBe("42");
  });
});
