/**
 * r225-fenced-code-finalize.test.js — launch-backlog row #225
 *
 * Live evidence (Charles, keyed instance @ main 160aa783a): a prompt asking for ONE
 * fenced ```js block came back as
 *   <div class="message-bubble" data-stream-id="…" style="white-space: pre-wrap;" data-raw-text="```js\nif (a < b && c > d) …">
 * — data-raw-text present, pre-wrap, NO <pre> and NO <code> anywhere in the bubble.
 *
 * Contract pinned here (row #225): a completed streamed turn MUST leave the assistant
 * bubble rendered — fenced code becomes <pre><code>, the code text is byte-exact
 * (HTML entities decoded back to the original characters, no synthetic trailing newline),
 * and data-raw-text is kept.
 *
 * Harness: the REAL `_sdRenderStreamBody` (with its math helpers), the REAL
 * `_sdFinalizeStreamBubble`, `_liveBubble` and `_sdResolveActiveBubble` are sliced out of
 * the live renderer file (house style: assistant-stream-bubble-finalize-releases-id), and
 * the REAL vendored marked v15 renders — no copied body, so these assertions cannot pass
 * against a stale copy.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it } from "vitest";

const SRC_PATH = join(__dirname, "../../renderer/js/index-inline-stream-done.js");
const MARKED_PATH = join(__dirname, "../../renderer/marked.min.js");

// Slice anchors — every owner is cut out of the LIVE file, never copied.
const A_RENDER_START = "function _sdKatex(tex, displayMode) {";
const A_RENDER_END = "async function _sdPaintLiveProviderStatus(";
const A_LIVE_START = "function _liveBubble(el) {";
const A_LIVE_END = "// Retry budget: max 1 per send";

const CODE = 'if (a < b && c > d) {\n  console.log("hi & bye");\n}';
const FENCE = "```js\n" + CODE + "\n```";

/** The real vendored marked, evaluated in a bare context so the UMD build exports itself. */
function loadRealMarked() {
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(readFileSync(MARKED_PATH, "utf8"), ctx);
  const m = sandbox.marked;
  if (!m || typeof m.parse !== "function") throw new Error("vendored marked did not export .parse");
  return m;
}

function sliceBetween(src, startAnchor, endAnchor, label) {
  const i = src.indexOf(startAnchor);
  const j = src.indexOf(endAnchor);
  if (i < 0 || j < i) throw new Error(label + ": anchors not found in index-inline-stream-done.js");
  return src.slice(i, j);
}

/**
 * Build the real owners around the production module state.
 * `handle` stands in for the module-scope `let _streamBubble` (nulled by
 * index-tail.js:79/377/606 while the DOM bubble survives); `streamText` stands in for the
 * module-scope `let _streamText` the chunk handler accumulates.
 */
function buildOwners(marked, handle, streamText) {
  const src = readFileSync(SRC_PATH, "utf8");
  const renderBody = sliceBetween(src, A_RENDER_START, A_RENDER_END, "render");
  const liveBody = sliceBetween(src, A_LIVE_START, A_LIVE_END, "finalize+resolve");
  // eslint-disable-next-line no-new-func -- test harness: evaluate the REAL owners with stubs
  const factory = new Function(
    "marked",
    "__handle",
    "__streamText",
    "_sdExtractMediaItems",
    "_sdInjectStreamToolImages",
    "_showDeskCtxMenu",
    "localStorage",
    `const _sdWarnedKeys = new Set();
     const _streamBubble = __handle;
     const _streamText = __streamText;
     ${renderBody}
     ${liveBody}
     return { _sdRenderStreamBody, _sdFinalizeStreamBubble, _sdResolveActiveBubble };`,
  );
  return factory(
    marked, // production: global `marked` (index.html:15729)
    handle, // production: module-scope `let _streamBubble`
    streamText, // production: module-scope `let _streamText`
    (t) => ({ cleanText: t, streamImages: [] }), // _sdExtractMediaItems (no media in this fixture)
    () => {}, // _sdInjectStreamToolImages
    () => {}, // _showDeskCtxMenu
    { getItem: () => "16px" }, // localStorage
  );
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

/** The live chunk.js shape: outer .message.assistant#stream-msg-<id>, inner .message-bubble. */
function mountStreamBubble(doc, streamId, chunkText) {
  const messages = doc.getElementById("messages");
  const node = doc.createElement("div");
  node.className = "message assistant";
  node.id = "stream-msg-" + streamId;
  const bubble = doc.createElement("div");
  bubble.className = "message-bubble";
  bubble.style.whiteSpace = "pre-wrap";
  bubble.setAttribute("data-stream-id", streamId);
  // chunk.js _appendChunkFastPath writes plain text nodes + <br>
  chunkText.split("\n").forEach((line, idx, arr) => {
    if (line.length > 0) bubble.appendChild(doc.createTextNode(line));
    if (idx < arr.length - 1) bubble.appendChild(doc.createElement("br"));
  });
  node.appendChild(bubble);
  messages.appendChild(node);
  return bubble;
}

function probe(doc) {
  const bubble = doc.querySelector("#messages .message-bubble");
  if (!bubble) return null;
  const code = bubble.querySelector("pre > code");
  return {
    hasPre: !!bubble.querySelector("pre"),
    hasCode: !!code,
    codeText: code ? code.textContent : null,
    rawText: bubble.getAttribute("data-raw-text"),
    preWrap: bubble.style.whiteSpace === "pre-wrap",
  };
}

describe("r225 — fenced code must finalize into <pre><code>", () => {
  beforeEach(() => {
    mountDom();
  });

  it("harness sanity: the real vendored marked renders a fence to <pre><code>", () => {
    const marked = loadRealMarked();
    const html = marked.parse(FENCE, { gfm: true, breaks: true });
    expect(html).toContain("<pre><code");
    expect(html).toContain("&lt;");
  });

  it("H1 (happy path): fullText present + handle live → <pre><code>, byte-exact, data-raw-text kept", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const bubble = mountStreamBubble(doc, "s1", CODE);
    const owners = buildOwners(marked, bubble, FENCE);
    owners._sdFinalizeStreamBubble({ fullText: FENCE, streamId: "s1" });
    const p = probe(doc);
    expect(p.hasPre).toBe(true);
    expect(p.hasCode).toBe(true);
    expect(p.codeText).toBe(CODE);
    expect(p.rawText).toBe(FENCE);
  });

  it("R1: the in-progress handle is gone but the DOM bubble is still there → still <pre><code>", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    mountStreamBubble(doc, "s2", CODE);
    // production: _streamBubble === null at stream-done time (index-tail.js:79/377/606)
    const owners = buildOwners(marked, null, FENCE);
    owners._sdFinalizeStreamBubble({ fullText: FENCE, streamId: "s2" });
    // the callback's very next owner, verbatim order: _sdResolveActiveBubble(_finalText, data)
    owners._sdResolveActiveBubble(FENCE, { streamId: "s2" });
    const p = probe(doc);
    // THE BUG SHAPE (Charles's measurement): rawText + pre-wrap + no <pre>
    expect(p.hasPre).toBe(true);
    expect(p.hasCode).toBe(true);
    expect(p.codeText).toBe(CODE);
    expect(p.rawText).toBe(FENCE);
  });

  it("R2: fullText is null (producer's documented 'nothing to render' signal) but chunks already painted text → still <pre><code>", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const bubble = mountStreamBubble(doc, "s3", FENCE);
    const owners = buildOwners(marked, bubble, FENCE);
    owners._sdFinalizeStreamBubble({ fullText: null, streamId: "s3" });
    // callback order verbatim: _finalText = data.fullText || _streamText → falls back to the chunk text
    owners._sdResolveActiveBubble(FENCE, { streamId: "s3" });
    const p = probe(doc);
    expect(p.hasPre).toBe(true);
    expect(p.hasCode).toBe(true);
    expect(p.codeText).toBe(CODE);
    expect(p.rawText).toBe(FENCE);
  });

  it("R2b: nothing to render anywhere (fullText null AND no chunk text) → no render, no throw", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const bubble = mountStreamBubble(doc, "s6", "");
    const owners = buildOwners(marked, bubble, "");
    expect(() => owners._sdFinalizeStreamBubble({ fullText: null, streamId: "s6" })).not.toThrow();
    expect(bubble.querySelector("pre")).toBeNull();
  });

  it("R3: a fenced block with a blank line inside keeps every byte (double newline survives)", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const code = "const a = 1;\n\nconst b = 2;";
    const text = "```js\n" + code + "\n```";
    const bubble = mountStreamBubble(doc, "s4", code);
    const owners = buildOwners(marked, bubble, text);
    owners._sdFinalizeStreamBubble({ fullText: text, streamId: "s4" });
    const p = probe(doc);
    expect(p.codeText).toBe(code);
    expect(p.rawText).toBe(text);
  });

  it("R4: language tag must not leak into the code text", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const bubble = mountStreamBubble(doc, "s5", CODE);
    const owners = buildOwners(marked, bubble, FENCE);
    owners._sdFinalizeStreamBubble({ fullText: FENCE, streamId: "s5" });
    const p = probe(doc);
    expect(p.codeText).not.toContain("```");
    expect(p.codeText).not.toMatch(/^\s*js\b/);
  });

  it("R5: HTML special characters inside the fence come back as the original bytes", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const code = "if (a < b && c > d) { x = \"<tag>\" & 'q'; }";
    const text = "```js\n" + code + "\n```";
    const bubble = mountStreamBubble(doc, "s7", code);
    const owners = buildOwners(marked, bubble, text);
    owners._sdFinalizeStreamBubble({ fullText: text, streamId: "s7" });
    const p = probe(doc);
    expect(p.codeText).toBe(code);
    // ESCAPED, never injected: angle brackets live in the HTML as entities, not elements
    const codeEl = bubble.querySelector("pre > code");
    expect(bubble.querySelector("pre tag")).toBeNull();
    expect(codeEl.innerHTML).toContain("&lt;tag&gt;");
    expect(codeEl.innerHTML).toContain("&amp;");
  });

  it("R6: a code block whose model source ends in a blank line → marked collapses it, result is the one line, byte-exact", () => {
    // Observed with the real marked v15: a closing fence on its own line AFTER a blank
    // line yields codeText "const a = 1;\n" — the blank line is marked's own fence
    // terminator, not content. After the trim the block is exactly the model's line.
    const marked = loadRealMarked();
    const doc = global.document;
    const code = "const a = 1;";
    const text = "```js\nconst a = 1;\n\n```";
    const bubble = mountStreamBubble(doc, "s8", code);
    const owners = buildOwners(marked, bubble, text);
    owners._sdFinalizeStreamBubble({ fullText: text, streamId: "s8" });
    const p = probe(doc);
    expect(p.codeText).toBe(code);
  });

  it("R6b: a one-line block gains NO trailing newline (marked's synthetic one is removed)", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const code = "const a = 1;";
    const text = "```js\n" + code + "\n```";
    const bubble = mountStreamBubble(doc, "s10", code);
    const owners = buildOwners(marked, bubble, text);
    owners._sdFinalizeStreamBubble({ fullText: text, streamId: "s10" });
    const p = probe(doc);
    expect(p.codeText).toBe(code);
  });

  it("R7: two fenced blocks in one reply are both exact", () => {
    const marked = loadRealMarked();
    const doc = global.document;
    const a = "const a = 1;";
    const b = "const b = 2;\nreturn b;";
    const text = "```js\n" + a + "\n```\n\nsome prose\n\n```js\n" + b + "\n```";
    const bubble = mountStreamBubble(doc, "s9", a);
    const owners = buildOwners(marked, bubble, text);
    owners._sdFinalizeStreamBubble({ fullText: text, streamId: "s9" });
    const codes = Array.from(bubble.querySelectorAll("pre > code")).map((c) => c.textContent);
    expect(codes).toEqual([a, b]);
    // the prose between the blocks still renders as a paragraph
    expect(bubble.querySelector("p")).not.toBeNull();
  });
});
