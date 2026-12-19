// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// Row: renderer:error-path-must-reset-stop-button
// A turn that dies with an app-level error (e.g. "No provider returned an answer …
// timed out after 95000ms") never emits stream-done, so nothing else cleans up. If the
// error branch in index-tail.js does not release the main chat controls, the Stop button
// stays on screen with an enabled Send — the renderer looks permanently busy.
//
// These tests execute the REAL markup (src/renderer/index.html) and the REAL source that
// ships (index-tail.js error branch + index-inline-stream-done.js teardown). No model turn.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const ROOT = process.cwd();
// [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
// index.html byte move in this PR: the Chat Link (yoy-link) block inside the AnyWhere tab is
// hidden behind #yoy-link-hidden-wrapper[hidden], the hero copy is restored to its pre-Chat-Link
// wording, and the " Messaging Apps" tab label is kept as "AnyWhere". No <script src> tag was
// added or removed. This test's assertions against index.html were re-run green in the same
// change (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
// [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
// src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
// This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
// union rule, no assertion flips.
const HTML = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const TAIL = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-tail.js"), "utf8");
const STREAM_DONE = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-inline-stream-done.js"), "utf8");
const STOP_CONTROL = fs.readFileSync(path.join(ROOT, "src/renderer/js/stop-control.js"), "utf8");

// Slice a balanced-brace block starting at `from` (index of "{" for objects/functions).
function sliceBlock(src, from) {
  const open = src.indexOf("{", from);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(from, i + 1);
    }
  }
  return null;
}

// Functions are contiguous; slice up to the next top-level declaration so a stray
// apostrophe inside a comment ("user's") cannot unbalance a brace scan.
function fnSource(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at === -1) return null;
  const next = src.indexOf("\nfunction ", at + 10);
  return src.slice(at, next === -1 ? src.length : next).trim();
}

function liveDom() {
  const dom = new JSDOM(HTML, { url: "file:///renderer/index.html" });
  const { window } = dom;
  const doc = window.document;
  for (const id of ["stop-btn", "send-btn", "message-input", "messages"]) {
    if (!doc.getElementById(id)) throw new Error(`real markup missing #${id} — index.html changed`);
  }
  return { dom, window, doc };
}

function putTurnInFlight(doc) {
  const stop = doc.getElementById("stop-btn");
  stop.style.display = "flex";
  stop.textContent = "⏹ Stop";
  doc.getElementById("send-btn").disabled = true;
  doc.getElementById("message-input").disabled = true;
  const typing = doc.createElement("div");
  typing.id = "typing-indicator";
  doc.getElementById("messages").appendChild(typing);
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("renderer:error-path-must-reset-stop-button", () => {
  it("error branch of sendMessage() hides Stop, re-enables Send, drops the ⏹ Stop label", () => {
    const { window, doc } = liveDom();
    putTurnInFlight(doc);

    const branch =
      sliceBlock(TAIL, TAIL.indexOf("if (result && result.error)")) ||
      (() => {
        throw new Error("error branch not found in index-tail.js — the row's path moved");
      })();
    // RED: on a build without the fix this resolves to a no-op, so the asserts below fail
    // on the real symptom (Stop still flex) instead of throwing.
    const helper =
      fnSource(TAIL, "_resetChatControlsAfterFailedTurn") || "function _resetChatControlsAfterFailedTurn() {}";

    const addMessage = (text) => {
      const el = doc.createElement("div");
      el.className = "message assistant";
      el.textContent = text;
      doc.getElementById("messages").appendChild(el);
    };
    const hideTypingIndicator = () => doc.getElementById("typing-indicator")?.remove();

    const runErrorPath = new Function(
      "document",
      "window",
      "addMessage",
      "hideTypingIndicator",
      "result",
      // index.html loads the owner before index-tail.js, so the harness must too —
      // otherwise the branch's applyStopState() call is a no-op in a composition
      // that never ships.
      `${STOP_CONTROL}\nconst applyStopState = window.applyStopState;\n${helper}\n${branch}`,
    );

    runErrorPath(doc, window, addMessage, hideTypingIndicator, {
      success: false,
      error: "No provider returned an answer: openai timed out after 95000ms",
    });

    const stop = doc.getElementById("stop-btn");
    expect(window.getComputedStyle(stop).display).toBe("none"); // (a)
    expect(doc.getElementById("send-btn").disabled).toBe(false); // (b)
    expect(doc.getElementById("message-input").disabled).toBe(false);
    // (c) no visible control keeps the stop label (conversation text may mention it)
    const visibleStopLabels = [...doc.querySelectorAll("button,[role=button]")].filter(
      (b) => b.textContent.includes("⏹ Stop") && window.getComputedStyle(b).display !== "none",
    );
    expect(visibleStopLabels).toHaveLength(0);
    expect(doc.getElementById("typing-indicator")).toBeNull();
    // The user still gets told what happened.
    expect(doc.body.textContent).toContain("No provider returned an answer");
  });

  it("stream teardown also releases the controls (backstop for any terminal stream)", () => {
    const { window, doc } = liveDom();
    putTurnInFlight(doc);
    const teardown = fnSource(STREAM_DONE, "_sdTeardownStreamState");
    expect(teardown).toBeTruthy();
    const run = new Function(
      "window",
      "document",
      `let _streamBubble = null; let _streamContent = null; let _streamText = ""; let _streamId = null; let _streamTTSActive = false; let _streamTTSBuffer = "";
       const _sdWarnedKeys = new Set(); const _removeStreamFooter = () => {}; const _stopStreamTimer = () => {};
       const clearProgressHeartbeat = () => {}; const updateContextFill = () => {};
       ${STOP_CONTROL}\n       const applyStopState = window.applyStopState;\n       ${teardown}\n       return _sdTeardownStreamState;`,
    );
    run(window, doc)();
    expect(window.getComputedStyle(doc.getElementById("stop-btn")).display).toBe("none");
    expect(doc.getElementById("send-btn").disabled).toBe(false);
    expect(
      [...doc.querySelectorAll("button,[role=button]")].filter(
        (b) => b.textContent.includes("⏹ Stop") && window.getComputedStyle(b).display !== "none",
      ),
    ).toHaveLength(0);
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
