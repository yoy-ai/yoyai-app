/**
 * P3-170 — Chat message ordering: AI bubbles must ALWAYS render BELOW the
 * user's message (Boss report 2026-11-01 22:43: thinking/reply bubbles kept
 * appearing ABOVE the message he just sent).
 *
 * Root cause: during boot history staging, #messages splits into two
 * containers. addMessage() appends into the detached stage while live bubble
 * creators (typing indicator / stream bubble / rescue render / autoloop card)
 * appended DIRECTLY into the real container — visual order became
 * first-come-first-served.
 *
 * This suite locks:
 *   1. BEHAVIOUR: mergeStagedIntoReal() puts pre-existing content first,
 *      staged history next, and relocates live arrivals to the bottom —
 *      so the reply can never sit above the user's message.
 *   2. BEHAVIOUR: chatTarget() resolves to the staging container while
 *      staging is active, and to #messages otherwise.
 *   3. PINS: every live bubble creator routes through _yoyChatTarget()
 *      (anti-regression: nobody can silently revert to direct appends).
 */

import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import vm from "vm";

const R = (f) => path.join(process.cwd(), "src", "renderer", "js", f);
const src = fs.readFileSync(R("chat-order.js"), "utf8");

// ── Minimal DOM stub (no jsdom needed — merge only touches appendChild/children) ──
function makeContainer(id) {
  // DOM-faithful stub: appendChild MOVES the node (removes it from any
  // previous parent first) — without this, `while (stage.firstChild)` loops.
  const el = {
    id,
    children: [],
    appendChild(c) {
      const from = c.__parent;
      if (from) {
        const i = from.children.indexOf(c);
        if (i !== -1) from.children.splice(i, 1); // DOM semantics: also for same-parent (move to end)
      }
      c.__parent = this;
      this.children.push(c);
      return c;
    },
  };
  Object.defineProperty(el, "firstChild", { get: () => el.children[0] || null });
  return el;
}

function loadModule(globals) {
  const sandbox = { window: {}, document: { getElementById: () => null }, ...globals };
  sandbox.window = Object.assign(sandbox.window, sandbox.window);
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window;
}

describe("P3-170 — chat message ordering", () => {
  it("mergeStagedIntoReal: history lands first, live arrivals move BELOW it", () => {
    const w = loadModule({});
    const real = makeContainer("messages");
    real.appendChild({ tag: "old-hist" }); // pre-existing content (children.length = 1)

    const typing = { tag: "typing-bubble" }; // bypass: appended DIRECTLY during staging
    real.appendChild(typing);

    const stage = makeContainer("stage");
    const userMsg = { tag: "user-msg" };
    const reply = { tag: "assistant-reply" };
    stage.appendChild(userMsg);
    stage.appendChild(reply); // staged via addMessage

    const r = w._yoyMergeStagedIntoReal(real, stage, 1);
    expect(r.staged).toBe(2);
    expect(r.relocated).toBe(1);
    // THE BUG'S FIX: reply must be BELOW the user message, and the bypass
    // typing bubble must sit at the very bottom (it arrived after history).
    expect(real.children.map((c) => c.tag)).toEqual(["old-hist", "user-msg", "assistant-reply", "typing-bubble"]);
  });

  it("mergeStagedIntoReal: with NO live arrivals the order is unchanged from v1.5.214", () => {
    const w = loadModule({});
    const real = makeContainer("messages");
    const stage = makeContainer("stage");
    for (const t of ["h1", "h2", "h3"]) stage.appendChild({ tag: t });
    const r = w._yoyMergeStagedIntoReal(real, stage, 0);
    expect(r.staged).toBe(3);
    expect(r.relocated).toBe(0);
    expect(real.children.map((c) => c.tag)).toEqual(["h1", "h2", "h3"]);
  });

  it("chatTarget: prefers the staging container while staging is active", () => {
    const realEl = { id: "messages" };
    const stageEl = { id: "stage" };
    // load the module INTO a context that has an active staging container —
    // the closure must resolve _historyStaging from its own global scope
    const wStage = loadModule({ _historyStaging: stageEl, document: { getElementById: () => realEl } });
    expect(typeof wStage._yoyChatTarget).toBe("function");
    expect(wStage._yoyChatTarget()).toBe(stageEl); // staging ON → stage wins
    const wLive = loadModule({ document: { getElementById: () => realEl } });
    expect(wLive._yoyChatTarget()).toBe(realEl); // staging OFF → real container
  });

  // ── PINS: live bubble creators must route through the indirection ──
  it("PIN: showTypingIndicator uses _yoyChatTarget (no direct #messages)", () => {
    const u = fs.readFileSync(R("ui-utilities.js"), "utf8");
    const m = u.match(/function showTypingIndicator\(\) \{[\s\S]{0,400}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("window._yoyChatTarget");
  });

  it("PIN: _createAssistantBubble uses _yoyChatTarget", () => {
    const f = fs.readFileSync(R("index-inline-families.js"), "utf8");
    const m = f.match(/function _createAssistantBubble\(text\) \{[\s\S]{0,400}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("window._yoyChatTarget");
  });

  it("PIN: _renderAutoLoopCard uses _yoyChatTarget", () => {
    const f = fs.readFileSync(R("index-inline-families.js"), "utf8");
    const m = f.match(/function _renderAutoLoopCard\(data\) \{[\s\S]{0,400}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("window._yoyChatTarget");
  });

  it("PIN: onStreamChunk stream-bubble container uses _yoyChatTarget", () => {
    const f = fs.readFileSync(R("index-inline-stream-chunk.js"), "utf8"); // [u243 seam-5]
    const m = f.match(/window\.YOY\.onStreamChunk\(\(data\) => \{[\s\S]{0,300}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("window._yoyChatTarget");
  });

  it("PIN: boot swap goes through _yoyMergeStagedIntoReal with pre-stage count", () => {
    // [2026-12-08 re-anchor, David — Chat Link OFF for launch (#5025), Boss directive 2026-12-07]
    // index-inline-1.js byte move in this PR: the 2-line comment above `initYOYLink();` became 5
    // lines that say where the flag really lives (src/chatroom-init.js, not main.js). Comment-only;
    // no statement, no binding, no call added or removed (non-comment hash unchanged: 88c0100a…).
    // This test's assertions against index-inline-1.js were re-run green in the same change
    // (premerge sweep) — re-anchored per the guard-drift union rule, no assertion flips.
    const f = fs.readFileSync(R("index-inline-1.js"), "utf8"); // boot swap stayed in the core part
    // [silent-catch re-anchor 2026-11-08] index-inline-1.js +4L/-2L (C770
    // history-boot watchdog catches surfaced — after this boot-swap block) —
    // pins re-verified green same-change per C771 刀3 guard-drift union rule.
    expect(f).toContain("_preStageCount = _realContainer.children.length");
    expect(f).toContain("window._yoyMergeStagedIntoReal(_realContainer, _stage, _preStageCount)");
  });

  it("PIN: chat-order.js is loaded before index-inline-1.js", () => {
    const h = fs.readFileSync(path.join(process.cwd(), "src", "renderer", "index.html"), "utf8");
    const a = h.indexOf("js/chat-order.js");
    const b = h.indexOf("js/index-inline-1.js");
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(b);
  });
});
