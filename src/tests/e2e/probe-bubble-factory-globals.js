#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════
// probe-bubble-factory-globals.js — derive the external-global surface of
// src/renderer/js/index-tail-message.js, empirically.
//
// WHY: chat-roundtrip.test.js boots that file headless and must supply the
// globals it reads but does not own. Two hand-written guesses at that list
// were both WRONG ("three globals", then "five") — each guess cost a red
// stage-1 run and taught nothing. Eyeballing a 784-line renderer file does
// not work; asking the runtime does.
//
// HOW: call addMessageUnsafe inside a jsdom window and add one stub per
// "X is not defined" until it renders. Prints the complete list.
//
// USE: node src/tests/e2e/probe-bubble-factory-globals.js
//      Then update the shim block in chat-roundtrip.test.js if it changed.
//      NOTE the stubs here are generic; the harness supplies REAL cold-turn
//      values ("", 0, false) instead. Do not copy these proxies into it.
// ═══════════════════════════════════════════════════════════════════
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { JSDOM } = require("jsdom");

const REPO = path.resolve(__dirname, "..", "..", "..");
const TARGET = path.join(REPO, "src/renderer/js/index-tail-message.js");

// Generic stub for a read of an otherwise-unknown global: callable,
// string-coercible, and safe as a constructor target.
function makeStub(name) {
  const f = function () {
    return "";
  };
  Object.defineProperty(f, "name", { value: name });
  return new Proxy(f, {
    get: (t, k) =>
      k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : k in t ? t[k] : makeStub(`${name}.${String(k)}`),
    apply: () => "",
    construct: () => ({}),
  });
}

function main() {
  if (!fs.existsSync(TARGET)) {
    console.log(`SKIP: target not found at ${TARGET}`);
    process.exit(0);
  }
  const src = fs.readFileSync(TARGET, "utf8");
  const discovered = new Set();

  for (let i = 0; i < 40; i++) {
    const dom = new JSDOM(
      '<!doctype html><html><body><div id="messages"></div><div id="message-input"></div></body></html>',
      {
        runScripts: "outside-only",
        pretendToBeVisual: true,
        // about:blank is an opaque origin and localStorage throws on it.
        url: "http://localhost/",
      },
    );
    const win = dom.window;
    win.log = () => {};
    win.addTTSButton = () => {};
    win.autoScroll = true;
    win.YOY = {};
    for (const n of discovered) {
      try {
        win[n] = makeStub(n);
      } catch (_e) {
        /* some window props are read-only; the stub is then not needed */
      }
    }
    const ctx = dom.getInternalVMContext();
    vm.runInContext(src, ctx, { filename: TARGET });

    const unsafe = ctx.addMessageUnsafe;
    if (typeof unsafe !== "function") {
      console.log("FAIL: index-tail-message.js does not expose addMessageUnsafe");
      process.exit(1);
    }
    try {
      unsafe("[probe] hello world", "assistant", [], { provider: "p", model: "m" });
      console.log(`RENDER_OK after ${discovered.size} stub(s)`);
      console.log(`SURFACE(${discovered.size}): ${[...discovered].sort().join(", ")}`);
      process.exit(0);
    } catch (e) {
      const msg = String((e && e.message) || e);
      const m = msg.match(/^(\w+) is not defined$/);
      if (m && !discovered.has(m[1])) {
        discovered.add(m[1]);
        continue;
      }
      // A non-ReferenceError is not a missing-global signal — surface it
      // rather than looping forever pretending the surface is incomplete.
      console.log(`UNRESOLVED (not a missing global): ${msg}`);
      console.log(`SURFACE SO FAR(${discovered.size}): ${[...discovered].sort().join(", ")}`);
      process.exit(1);
    }
  }
  console.log("FAIL: did not converge in 40 iterations");
  process.exit(1);
}

main();
