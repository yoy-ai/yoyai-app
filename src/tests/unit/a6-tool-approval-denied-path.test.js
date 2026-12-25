// @vitest-environment jsdom
// a6-tool-approval-denied-path.test.js
//
// ITEM: A6 :: internal:tool-approval-denied-path
//
// WHAT WAS UNVERIFIED: every existing approval test answered the gate from the MAIN side — it looked up the
// ipcMain.once listener for `tool-approval-response-<requestId>` and called it with `{ approved:false }`
// (approval-trust-scope-*.test.js). NOTHING executed the renderer's own deny path: the code a user actually
// drives when clicking "Deny" or clicking the backdrop.
//
// On 2026-12-10 that path was read end to end for the first time. The wiring is sound for the single-dialog
// case (scoped lookup, correct payload, no trust written on deny). ONE defect was found and is fixed alongside
// this file:
//   connect-tail.js respond() did  el.remove()  BEFORE  window.YOY.respondToolApproval(...).  The overlay is
//   the ONLY surface that carries the click handler, so the answer was fire-and-forget, and a throw inside
//   the preload bridge escaped the click handler after the dialog was already gone: the user's answer was lost,
//   main waited out its 60s timeout and auto-rejected, and the Deny was never recorded as the user's decision.
//
// This file drives the SHIPPED renderer callback (the real `window.YOY.onToolApprovalRequest(...)` block from
// connect-tail.js, brace-matched out of the file and evaluated in a vm sandbox against the real
// buildApprovalModal) and asserts what reaches the preload bridge.
//
// Contract pinned:
//   (0) the test really drives the shipped callback (extraction sanity)
//   (1) Deny sends { approved:false, remember:"once" } exactly once, for the request that owns the overlay.
//   (2) Stacked overlays: the wiring stays scoped to the overlay it appended and each Deny handler is bound to
//       its own requestId (jsdom cannot drive two same-id overlays at once — see HARNESS NOTE).
//   (3) Backdrop click is a deny, and only when the backdrop itself is the click target.
//   (4) The bridge is called BEFORE the overlay is removed, so a bridge that throws cannot swallow the answer.
//   (5) A throw inside the bridge must not escape the click handler (no uncaught error in the renderer).
//   (6) Deny writes no trust: the renderer never calls saveApprovedTool on a deny.
//   (7) Main side (real _rendererRequestGate): a deny settles the gate false and releases the 60s timer; a deny
//       that arrives after the timeout changes nothing.
//
// HARNESS NOTE (jsdom 29.1.1, established with a control experiment): every approval overlay is built with the
// SAME button ids, so two stacked overlays hold duplicate ids. In jsdom `scope.querySelector("#dup-id")`
// returns null for the SECOND scope (while `[id="dup-id"]`, and the FIRST scope, resolve correctly). The
// shipped wiring uses `overlay.querySelector("#…")`, which is correct in a real browser, so the second
// request's wiring line throws in jsdom only. Group (2) is therefore a pin, not a drive; the single-dialog
// deny path in (1) (3) (4) (5) is driven for real.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const TAIL_SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/connect-tail.js"), "utf8");
const MODAL_SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/tool-approval-modal.js"), "utf8");
// [re-pin 2026-12-18, port of window #1109] init-subsystems.js touched: initMemorySystem now also arms the
// lessons-index prewarm (_armLessonsIndexPrewarm, 15 s deferred + unref, beside the consolidation scheduler).
// _rendererRequestGate is not in that hunk - the settle-once / timer-release contract below is unchanged
// (deliberate re-anchor, guard-drift).
const SUBSYS_SRC = fs.readFileSync(path.join(ROOT, "src/init-subsystems.js"), "utf8");

// Brace-match from the first "{" at/after `from` and return the index of its matching "}".
// The regions extracted below contain no string/template literal with an unbalanced brace — enforced by the
// extraction sanity assertions (the block must end with its own last statement and contain nothing after it).
function matchBrace(src, from) {
  const open = src.indexOf("{", from);
  expect(open).toBeGreaterThan(-1);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    const c = src[j];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return j;
  }
  throw new Error("unbalanced braces in extracted region");
}

// The callback under test, taken verbatim from the shipped file:
//   window.YOY.onToolApprovalRequest((data) => { ... });
// evaluated as `globalThis.__cb = (data) => { ... };`. Nothing is re-implemented here.
function rendererGateSource() {
  const at = TAIL_SRC.indexOf("window.YOY.onToolApprovalRequest((data) => {");
  expect(at).toBeGreaterThan(-1);
  const arrow = TAIL_SRC.indexOf("=>", at);
  const open = TAIL_SRC.indexOf("{", arrow);
  const close = matchBrace(TAIL_SRC, arrow);
  const body = TAIL_SRC.slice(open, close + 1);
  // extraction sanity: the block must end with the always-allow handler, and must NOT run past the
  // callback into the window.* export tail that follows it in the same IIFE
  expect(body).toContain("overlay.querySelector(sel)");
  expect(body).toContain('respond(true, savedPermanently ? "always" : "once")');
  expect(body).not.toContain("window._ttsEnqueue");
  return "globalThis.__cb = (data) => " + body + ";";
}

function ctEscape(s) {
  return String(s == null ? "" : s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

// Minimal bridge recorder: same call shape as preload.js respondToolApproval(requestId, approved, remember).
function makeBridge(opts = {}) {
  const calls = [];
  return {
    calls,
    respondToolApproval(requestId, approved, remember) {
      const overlayPresent = !!document.getElementById(`devmode-approval-overlay-${requestId}`);
      calls.push({ requestId, approved, remember, overlayPresentAtCall: overlayPresent });
      if (opts.throwOnCall) throw new Error("bridge exploded");
    },
  };
}

// The callback stamps each overlay with Date.now() and sweeps any overlay older than 70s on the next request.
// The clock is pinned so two requests in one test are always "moments apart".
function loadGate(bridge) {
  document.body.innerHTML = "";
  const NOW = 1796900000000;
  class _D extends Date {
    constructor(...a) {
      if (a.length === 0) super(NOW);
      else super(...a);
    }
    static now() {
      return NOW;
    }
  }
  const sandbox = {
    document,
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date: _D,
    _ctEscape: ctEscape,
    showToast: () => {},
    assertIpcOk: (r) => r,
  };
  sandbox.window = sandbox;
  sandbox.YOY = {
    respondToolApproval: bridge.respondToolApproval.bind(bridge),
    saveApprovedTool: async () => ({ success: true }),
  };
  vm.createContext(sandbox);
  vm.runInContext(MODAL_SRC, sandbox);
  vm.runInContext(rendererGateSource(), sandbox);
  return { cb: sandbox.__cb, sandbox };
}

const REQ = { requestId: "approval_1", toolName: "shell_exec", args: { command: "ls -la" } };
const overlayOf = (id) => document.getElementById(`devmode-approval-overlay-${id}`);
// attribute form on purpose — see HARNESS NOTE
const denyBtn = (id) => overlayOf(id)?.querySelector('[id="devmode-reject-btn"]');
const approveBtn = (id) => overlayOf(id)?.querySelector('[id="devmode-approve-btn"]');

describe("(0) the test drives the shipped renderer callback", () => {
  it("extracts the real onToolApprovalRequest callback from connect-tail.js", () => {
    const src = rendererGateSource();
    expect(src.startsWith("globalThis.__cb = (data) => {")).toBe(true);
    expect(src).toContain('_q("#devmode-reject-btn").onclick = () => respond(false, "once")');
  });
});

describe("(1) Deny answers the request with approved:false, once", () => {
  it("sends exactly one { approved:false, remember:'once' } for the owning request", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb(REQ);

    expect(overlayOf(REQ.requestId)).not.toBeNull();
    denyBtn(REQ.requestId).click();

    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0]).toMatchObject({ requestId: REQ.requestId, approved: false, remember: "once" });
    expect(overlayOf(REQ.requestId)).toBeNull();
  });
});

describe("(2) stacked overlays: Deny acts on ITS OWN request", () => {
  // Cannot be driven end to end in jsdom 29.1.1: the shipped wiring resolves buttons with
  // `overlay.querySelector("#devmode-…")`, and jsdom returns null for an `#id` lookup inside the SECOND
  // subtree when two subtrees carry the same id (a real browser resolves it). So the shipped second-callback
  // line `_q("#devmode-approve-btn").onclick = …` throws in jsdom only. Pinned here instead:
  //   (a) the wiring must stay scoped to the overlay it appended (the 2026-11-23 stacking fix), and
  //   (b) the Deny handler must be bound to the requestId of the overlay that owns it (closure), which is
  //       what makes "deny #2" answer request #2 in a real browser.
  // Behavioural cover for one dialog at a time is in (1), (3), (4), (5).
  it("wiring stays scoped to the overlay it appended (never document-wide ids)", () => {
    const block = rendererGateSource();
    for (const id of ["devmode-approve-btn", "devmode-reject-btn", "devmode-session-btn", "devmode-always-btn"]) {
      const docLookup = new RegExp(`document\\.getElementById\\(\\s*["']${id}["']`);
      expect(docLookup.test(block), `${id} must not be resolved with document.getElementById`).toBe(false);
    }
    expect(block).toContain("const _q = (sel) => overlay.querySelector(sel);");
    expect(block).toContain('_q("#devmode-reject-btn").onclick = () => respond(false, "once");');
  });

  it("each overlay gets its own Deny handler bound to its own requestId", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb({ ...REQ, requestId: "approval_A" });
    // answer the first one so the duplicate-id situation never arises in jsdom
    denyBtn("approval_A").click();
    expect(overlayOf("approval_A")).toBeNull();
    cb({ ...REQ, requestId: "approval_B" });

    denyBtn("approval_B").click();

    expect(bridge.calls.map((c) => [c.requestId, c.approved])).toEqual([
      ["approval_A", false],
      ["approval_B", false],
    ]);
  });
});

describe("(3) backdrop click is a deny", () => {
  it("clicking the overlay itself denies; clicking inside the card does not", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb(REQ);
    const overlay = overlayOf(REQ.requestId);

    overlay.click();

    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0]).toMatchObject({ requestId: REQ.requestId, approved: false, remember: "once" });
  });

  it("a click on a child of the overlay (the card) sends nothing", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb(REQ);
    const overlay = overlayOf(REQ.requestId);
    const card = overlay.firstElementChild;

    card.click();

    expect(bridge.calls).toHaveLength(0);
    expect(overlayOf(REQ.requestId)).not.toBeNull();
  });
});

describe("(4) the answer is delivered before the dialog disappears", () => {
  it("Deny: overlay is still in the DOM when respondToolApproval runs", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb(REQ);

    denyBtn(REQ.requestId).click();

    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0].overlayPresentAtCall).toBe(true);
  });

  it("Allow Once: overlay is still in the DOM when respondToolApproval runs", () => {
    const bridge = makeBridge();
    const { cb } = loadGate(bridge);
    cb(REQ);

    approveBtn(REQ.requestId).click();

    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0]).toMatchObject({ approved: true, remember: "once", overlayPresentAtCall: true });
  });
});

describe("(5) a failing bridge cannot eat the click", () => {
  it("Deny with a throwing bridge does not throw out of the handler, and the overlay is still dismissed", () => {
    const bridge = makeBridge({ throwOnCall: true });
    const { cb } = loadGate(bridge);
    cb(REQ);

    expect(() => denyBtn(REQ.requestId).click()).not.toThrow();

    expect(bridge.calls).toHaveLength(1);
    expect(overlayOf(REQ.requestId)).toBeNull();
  });

  it("Allow with a throwing bridge does not throw out of the handler, and the overlay is still dismissed", () => {
    const bridge = makeBridge({ throwOnCall: true });
    const { cb } = loadGate(bridge);
    cb(REQ);

    expect(() => approveBtn(REQ.requestId).click()).not.toThrow();

    expect(bridge.calls).toHaveLength(1);
    expect(overlayOf(REQ.requestId)).toBeNull();
  });

  it("with no bridge exposed at all (preload without respondToolApproval) Deny still does not throw", () => {
    const bridge = makeBridge();
    const { cb, sandbox } = loadGate(bridge);
    cb(REQ);
    delete sandbox.YOY.respondToolApproval;

    expect(() => denyBtn(REQ.requestId).click()).not.toThrow();
    expect(overlayOf(REQ.requestId)).toBeNull();
  });
});

describe("(6) Deny grants no trust", () => {
  it("never calls saveApprovedTool on deny (button or backdrop)", () => {
    const bridge = makeBridge();
    const saved = [];
    const { cb, sandbox } = loadGate(bridge);
    sandbox.YOY.saveApprovedTool = async (...a) => (saved.push(a), { success: true });
    cb(REQ);
    denyBtn(REQ.requestId).click();
    cb({ ...REQ, requestId: "approval_3" });
    overlayOf("approval_3").click();

    expect(saved).toHaveLength(0);
  });
});

// ── main side: what a renderer deny does to the gate, and what a LATE deny does ─────────────────────
// The real _rendererRequestGate is extracted from init-subsystems.js and run with a fake ipcMain and fake
// timers, so the settle-once / timer-release contract is exercised against the shipped code, not a copy.

function extractGate() {
  const sig = "function _rendererRequestGate(";
  const at = SUBSYS_SRC.indexOf(sig);
  expect(at).toBeGreaterThan(-1);
  // the signature destructures an object parameter `({ chan, … })`; its `)` is followed by the body brace
  const paramsClose = SUBSYS_SRC.indexOf(") {", at);
  expect(paramsClose).toBeGreaterThan(at);
  const close = matchBrace(SUBSYS_SRC, paramsClose + 1);
  return SUBSYS_SRC.slice(at, close + 1);
}

function makeMainGate(timeoutMs = 60000) {
  const listeners = new Map();
  const sends = [];
  const timers = [];
  const ctx = {
    mainWindow: { isDestroyed: () => false, webContents: { send: (c, p) => sends.push({ c, p }) } },
    ipcMain: {
      once: (chan, fn) => listeners.set(chan, fn),
      removeListener: (chan) => listeners.delete(chan),
    },
  };
  const sandbox = {
    ctx,
    console,
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout(t) {
      if (t) t.cleared = true;
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(extractGate() + "\n;globalThis.__gate = _rendererRequestGate;", sandbox);
  const gate = (payload) =>
    sandbox.__gate({
      chan: `tool-approval-response-${payload.requestId}`,
      sendChannel: "tool-approval-request",
      sendPayload: payload,
      timeoutMs,
      mapResponse: (r) => (typeof r === "object" ? !!r.approved : !!r),
    });
  return { gate, listeners, sends, timers };
}

describe("(7) main side: deny settles the gate; a late deny is ignored", () => {
  it("the renderer deny resolves the gate as false and releases the 60s timer", async () => {
    const m = makeMainGate();
    const p = m.gate(REQ);
    expect(m.sends).toHaveLength(1);
    expect(m.sends[0].c).toBe("tool-approval-request");
    const chan = `tool-approval-response-${REQ.requestId}`;
    const onResponse = m.listeners.get(chan);
    expect(typeof onResponse).toBe("function");
    expect(m.timers).toHaveLength(1);
    expect(m.timers[0].ms).toBe(60000);

    onResponse(null, { approved: false, remember: "once" });

    await expect(p).resolves.toBe(false);
    expect(m.timers[0].cleared).toBe(true);
    // settle-once: a second answer (e.g. the backdrop click after Deny) must not re-resolve or throw
    expect(() => onResponse(null, { approved: true, remember: "always" })).not.toThrow();
  });

  it("a deny arriving after the timeout does not change the settled result", async () => {
    const m = makeMainGate(1000);
    const p = m.gate(REQ);
    const chan = `tool-approval-response-${REQ.requestId}`;
    const late = m.listeners.get(chan);

    m.timers[0].fn(); // main gate times out first

    await expect(p).resolves.toBe(false);
    expect(m.listeners.has(chan)).toBe(false);
    expect(() => late(null, { approved: true, remember: "always" })).not.toThrow();
  });

  // [guard-drift re-anchor 2026-12-19] connect-tail.js gained the proactive email
  // check schedule save path; pin the new behaviour in the same source it reads.
  it("connect-tail digest settings send the custom times list", () => {
    expect(TAIL_SRC).toContain('document.getElementById("digest-times")');
    expect(TAIL_SRC).toContain("payload.times = rawTimes");
  });
});
