// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// Row: renderer:error-path-must-reset-stop-button-string-shape
//
// The legacy path resolves a failed turn as a PLAIN STRING, not an object:
//   src/chatroom/relay-pm-errorhumanize-family.js:11  _pmHumanizeError() assigns a
//     template literal in EVERY branch (e.g. "⏳ I'm being rate limited…").
//   src/chatroom/relay-pm-steps/legacy-fallback.js:136-139  returns that string.
//   src/chatroom/relay-pm-pipeline.js:249  aiResponse = await runLegacyFallback(…)
//
// A string has no `.error`, so the object-shaped release site in index-tail.js
// (`if (result && result.error)`) never fires: no message is rendered AND
// _resetChatControlsAfterFailedTurn() never runs. The user sees a silent failure with
// the Stop button still on screen and Send + input disabled until a reload.
//
// These tests execute the REAL markup (src/renderer/index.html), the REAL release site
// sliced out of src/renderer/js/index-tail.js, and the REAL
// _resetChatControlsAfterFailedTurn() from the same file. No model turn, no network.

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
const STOP_CONTROL = fs.readFileSync(path.join(ROOT, "src/renderer/js/stop-control.js"), "utf8");

// Functions are contiguous; slice up to the next top-level declaration so a stray
// apostrophe inside a comment cannot unbalance a brace scan.
function fnSource(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at === -1) return null;
  const next = src.indexOf("\nfunction ", at + 10);
  return src.slice(at, next === -1 ? src.length : next).trim();
}

// The real turn-completion release site: everything from the error branch up to the
// enclosing try/catch boundary. Executing this slice means the test cannot pass while
// the shipped file still ignores a shape.
function releaseSiteSource(src) {
  const anchor = "if (result && result.error)";
  const at = src.indexOf(anchor);
  if (at === -1) {
    throw new Error(
      "release-site anchor `if (result && result.error)` is gone from index-tail.js — " +
        "the row was re-implemented elsewhere; re-point this test before trusting it",
    );
  }
  const end = src.indexOf("} catch (e) {", at);
  if (end === -1) throw new Error("turn-completion end anchor `} catch (e) {` missing");
  return src.slice(at, end);
}

function liveDom() {
  const dom = new JSDOM(HTML, { url: "file:///renderer/index.html" });
  const { window } = dom;
  const doc = window.document;
  for (const id of ["stop-btn", "send-btn", "message-input", "messages"]) {
    if (!doc.getElementById(id)) throw new Error(`real markup missing #${id} — index.html changed`);
  }
  // Load the REAL single owner of the Stop control into this window.
  // _resetChatControlsAfterFailedTurn() delegates to stop-control.js (row 2026-11-25
  // renderer:stop-control-single-owner) behind a `typeof applyStopState === "function"` guard.
  // A harness that leaves applyStopState undefined therefore skips the hide and yields a
  // FALSE RED — 3 phantom failures that read exactly like a product bug, while the shipped
  // page is fine (index.html loads stop-control.js at :15600, before index-tail.js at :15609).
  // jsdom runs no scripts by default, so install the owner explicitly with the window as its
  // root (stop-control.js does `typeof window !== "undefined" ? window : globalThis`).
  // eslint-disable-next-line no-new-func
  const applyStopState = new Function("window", `${STOP_CONTROL}; return window.applyStopState;`)(window);
  if (typeof applyStopState !== "function") {
    throw new Error("stop-control.js did not expose applyStopState - the single owner is gone");
  }
  return { dom, window, doc, applyStopState };
}

function putTurnInFlight(doc) {
  const stop = doc.getElementById("stop-btn");
  stop.style.display = "flex";
  stop.textContent = "\u23f9 Stop";
  doc.getElementById("send-btn").disabled = true;
  doc.getElementById("message-input").disabled = true;
}

// Build the real release path against the real DOM. addMessage is recorded rather than
// rendered (it is a large DOM writer owned by another row); the assertion that matters
// here is that exactly ONE assistant message is offered for display.
function runTurnCompletion(result) {
  const { doc, applyStopState } = liveDom();
  putTurnInFlight(doc);

  const resetSrc = fnSource(TAIL, "_resetChatControlsAfterFailedTurn");
  if (!resetSrc) throw new Error("_resetChatControlsAfterFailedTurn missing from index-tail.js");

  const added = [];
  const addMessage = (text, role) => added.push({ text, role });
  const hideTypingIndicator = () => doc.getElementById("typing-indicator")?.remove();

  // eslint-disable-next-line no-new-func
  const resetFn = new Function(
    "document",
    "hideTypingIndicator",
    "applyStopState",
    `${resetSrc}; return _resetChatControlsAfterFailedTurn;`,
  )(doc, hideTypingIndicator, applyStopState);

  // eslint-disable-next-line no-new-func
  new Function("result", "addMessage", "_resetChatControlsAfterFailedTurn", releaseSiteSource(TAIL))(
    result,
    addMessage,
    resetFn,
  );

  return { doc, added };
}

function expectReleased(doc) {
  expect(doc.getElementById("stop-btn").style.display).toBe("none");
  expect(doc.getElementById("send-btn").disabled).toBe(false);
  expect(doc.getElementById("message-input").disabled).toBe(false);
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("renderer:error-path string shape", () => {
  it("a PLAIN STRING result (legacy humanize ladder) shows one assistant message and releases the controls", () => {
    const banner = "\u23f3 I'm being rate limited by the AI provider - too many requests. Try again in a minute!";
    const { doc, added } = runTurnCompletion(banner);

    expectReleased(doc);
    expect(added).toHaveLength(1);
    expect(added[0].role).toBe("assistant");
    expect(added[0].text).toBe(banner);
  });

  it("an EMPTY STRING result still releases the controls (no empty bubble)", () => {
    const { doc, added } = runTurnCompletion("   ");

    expectReleased(doc);
    expect(added).toHaveLength(0);
  });

  it("the existing {success:false, error} object shape stays green", () => {
    const { doc, added } = runTurnCompletion({
      success: false,
      response: "",
      error: "No provider returned an answer: Provider call timed out after 95000ms",
    });

    expectReleased(doc);
    expect(added).toHaveLength(1);
    expect(added[0].role).toBe("assistant");
    expect(added[0].text).toContain("No provider returned an answer");
  });

  it("a normal streamed success is NOT re-rendered (no duplicate bubble, controls untouched)", () => {
    const { doc, added } = runTurnCompletion({ success: true, response: "Here is your answer." });

    // The canonical streamed path already drew this message; adding another would
    // duplicate it in desktop chat, so this row must stay a no-op here.
    expect(added).toHaveLength(0);
    expect(doc.getElementById("stop-btn").style.display).toBe("flex");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
