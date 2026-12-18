/**
 * D28 — Browser control chain: renderer gate loader (fail-first)
 *
 * Finding D28-F001 (P3): src/renderer/js/browser-agent-gates.js aborted at LOAD
 * TIME with `ReferenceError: initBrowserAgentCaptchaGate is not defined`.
 *
 * The extraction tooling appended an auto-export block
 *   window.initBrowserAgentCaptchaGate = initBrowserAgentCaptchaGate;
 *   window.initBrowserAgentConfirmGate = initBrowserAgentConfirmGate;
 *   window.respond                      = respond;
 * treating all three as top-level bindings. They never were:
 *   - initBrowserAgentCaptchaGate / initBrowserAgentConfirmGate were NAMED
 *     FUNCTION EXPRESSIONS scoped to their own IIFE (the name of a named
 *     function expression is visible only inside that expression);
 *   - `respond` only ever existed as a callback-local helper inside the two
 *     event handlers.
 * Reading an undeclared identifier throws ReferenceError in a classic script
 * regardless of strict mode, so execution stopped at the FIRST export line.
 *
 * Observed (pre-fix), reproduced with vm.runInContext on a classic script:
 *   THREW: ReferenceError: initBrowserAgentCaptchaGate is not defined
 *   window.initBrowserAgentCaptchaGate === undefined
 *   window.initBrowserAgentConfirmGate === undefined
 *
 * The file is loaded by src/renderer/index.html:17367 as
 *   <script defer src="js/browser-agent-gates.js"></script>
 * so the throw is isolated to this file (it cannot kill neighbouring scripts),
 * but it fires on every app start and guaranteed that the export block never
 * ran. `window.respond` is deliberately NOT restored: it was never a binding in
 * this file, and that generic global is already owned by connect-tab.js
 * (permission-overlay helper) — see D28-F001c.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const GATE_FILE = path.join(__dirname, "..", "..", "renderer", "js", "browser-agent-gates.js");

function makeEl() {
  return {
    style: {},
    textContent: "",
    innerHTML: "",
    onclick: null,
    closest() {
      return this;
    },
    addEventListener() {},
  };
}

/** Evaluate the gate file as a CLASSIC script against a minimal DOM stub. */
function loadGateScript({ preexistingRespond } = {}) {
  const registered = { captcha: [], confirm: [] };
  const responded = [];
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, makeEl());
    return els.get(id);
  };

  const win = {
    YOY: {
      onBrowserAgentCaptcha: (cb) => registered.captcha.push(cb),
      onBrowserAgentConfirm: (cb) => registered.confirm.push(cb),
      respondBrowserAgentCaptcha: (id, solved) => responded.push(["captcha", id, solved]),
      respondBrowserAgentConfirm: (id, approved) => responded.push(["confirm", id, approved]),
    },
  };
  // Simulate connect-tab.js having already published its permission helper.
  if (preexistingRespond !== undefined) win.respond = preexistingRespond;

  const sandbox = { window: win, document: { getElementById: getEl }, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  let err = null;
  try {
    vm.runInContext(fs.readFileSync(GATE_FILE, "utf8"), sandbox, {
      filename: GATE_FILE,
    });
  } catch (e) {
    err = e;
  }

  return { win, err, registered, responded, getEl, els, sandbox };
}

describe("D28 browser-agent-gates loader contract", () => {
  test("D28-F001a: script evaluates without throwing (no undeclared export bindings)", () => {
    const { err } = loadGateScript();
    expect(err).toBeNull();
  });

  test("D28-F001b: both gates still self-register exactly once", () => {
    const { err, registered } = loadGateScript();
    expect(err).toBeNull();
    expect(registered.captcha).toHaveLength(1);
    expect(registered.confirm).toHaveLength(1);
  });

  test("D28-F001c: does NOT clobber the live connect-tab.js window.respond global", () => {
    const sentinel = function connectTabPermissionRespond() {
      return "owner:connect-tab";
    };
    const { err, win } = loadGateScript({ preexistingRespond: sentinel });
    expect(err).toBeNull();
    expect(win.respond).toBe(sentinel);
  });

  test("D28-F001d: CAPTCHA gate DOM contract preserved (render, Done, backdrop cancel)", () => {
    const s = loadGateScript();
    expect(s.err).toBeNull();

    s.registered.captcha[0]({
      requestId: "req-1",
      captchaType: "recaptcha",
      url: "https://example.com/login",
    });

    const modal = s.getEl("browser-agent-captcha-modal");
    expect(modal.style.display).toBe("flex");
    expect(s.getEl("bac-captcha-type").textContent).toBe("recaptcha");
    expect(s.getEl("bac-captcha-url").textContent).toBe("https://example.com/login");

    // "Done" => solved=true
    s.getEl("bac-captcha-done-btn").onclick();
    expect(s.responded).toEqual([["captcha", "req-1", true]]);
    expect(modal.style.display).toBe("none");

    // backdrop click => solved=false (cancelled, agent must not proceed)
    s.getEl("bac-captcha-done-btn").onclick = null;
    s.registered.captcha[0]({ requestId: "req-2", captchaType: "hcaptcha" });
    modal.onclick({ target: modal });
    expect(s.responded).toContainEqual(["captcha", "req-2", false]);
  });

  test("D28-F001e: CONFIRM gate requires explicit approval and escapes details", () => {
    const s = loadGateScript();
    expect(s.err).toBeNull();

    s.registered.confirm[0]({
      requestId: "req-9",
      action: "Submit",
      summary: "YOY is about to submit an order.",
      details: { Total: "<script>alert(1)</script>", Qty: 2 },
    });

    const detailsEl = s.getEl("bac-details");
    // The payload's `<` must be neutralised so it cannot begin a tag.
    //
    // NOTE (audited, NOT a finding): this handler — like connect-tab.js — escapes
    // only `<`, leaving `>` and `&` literal (observed output:
    // "&lt;script>alert(1)&lt;/script>"). That is sufficient and not exploitable:
    // no element can start without a literal `<`, and the HTML parser tokenises
    // BEFORE decoding entities, so `&lt;` in the data yields character data in a
    // text node rather than markup. Asserting full entity encoding here would
    // invent a requirement the codebase does not hold.
    expect(detailsEl.innerHTML).not.toContain("<script>");
    expect(detailsEl.innerHTML).toContain("&lt;");

    // Nothing is answered until the user clicks.
    expect(s.responded).toEqual([]);

    s.getEl("bac-approve-btn").onclick();
    expect(s.responded).toEqual([["confirm", "req-9", true]]);
  });
});
