"use strict";
/**
 * init-subsystems-timer-release-pins.test.js
 *
 * Pins the W1109-A3 timer-release fixes (2026-11-09) in src/init-subsystems.js:
 *
 *   A3-1  hourly consolidation setInterval was a discarded handle — it pinned
 *         the Electron event loop past window close. Fix: bind + .unref()
 *         (same release pattern as runtime/scheduler health-family).
 *   A3-2  three renderer-approval timeouts (tool-approval 60s, browser-agent
 *         confirm 120s, captcha 300s) dropped their setTimeout handles AND
 *         stranded their ipcMain.once listener whenever the timeout won.
 *         Fix: settle-once flag + clearTimeout on user answer +
 *         removeListener on timeout.
 *
 * Contract pinned here:
 *   1. literal pin — consolidation handle is bound and unref-released.
 *   2. literal pin — all three approval timeouts carry the cleanup pair
 *      (clearTimeout in the response path, removeListener in the timeout path).
 *   3. census pin — auditFile(init-subsystems.js) reports ZERO timer-leak
 *      findings; a reintroduced dropped timer turns this red.
 *   4. behaviour pin — user answer: clearTimeout fires, resolves granted,
 *      session trust recorded, NO removeListener (once already consumed).
 *   5. behaviour pin — timeout wins: removeListener fires with the exact
 *      registered handler, resolves false; late answer is a no-op.
 *
 * r1120 evolution (2026-11-20, debt row ::209): the three inlined gates were
 * deduped into ONE _rendererRequestGate owner. A3-2 now pins owner-uniqueness +
 * 3-delegate routing + C1008 class-5 shape; A3-4/5 run the REAL owner source.
 *
 * Style follows milestone-reentry-guard-pins.test.js (node:test + vm sandbox),
 * deliberately NOT byte-pinning init-subsystems.js (r75/r76 own its geometry).
 */

// [W1110 harness] vitest cannot collect node:test suites — this file is
// node:test-format, so it was counted as a FAILED file ("No test suite found")
// in every `vitest run` and its pins never executed in the standard suite.
// Switched to vitest globals (vitest.config.js globals:true supplies `test`).
// Verified: `npx vitest run <this file>` now executes every case.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PART = path.resolve(__dirname, "../../init-subsystems.js");
const src = fs.readFileSync(PART, "utf8");

// --- extract `toolApprovalCallback: async (...) => { ... }` by brace matching ---
function extractProp(source, prop) {
  const start = source.indexOf(`${prop}:`);
  assert.ok(start >= 0, `${prop} not found in init-subsystems.js`);
  const arrow = source.indexOf("=>", start);
  assert.ok(arrow >= 0, `${prop} arrow not found`);
  const open = source.indexOf("{", arrow);
  assert.ok(open >= 0, `${prop} body not found`);
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, j + 1);
    }
  }
  throw new Error("unbalanced braces extracting " + prop);
}

// --- extract `const name = (...) => { ... };` (r1140/#4558). A const arrow is
// script-lexical, so it MUST be replayed inside the SAME vm script as its caller
// (unlike function decls, which land on the context global). ---
function extractConstArrow(source, name) {
  const start = source.indexOf(`const ${name} =`);
  assert.ok(start >= 0, `${name} not found in init-subsystems.js`);
  const arrow = source.indexOf("=>", start);
  assert.ok(arrow >= 0, `${name} arrow not found`);
  const open = source.indexOf("{", arrow);
  assert.ok(open >= 0, `${name} body not found`);
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, j + 2); // include trailing `;`
    }
  }
  throw new Error("unbalanced braces extracting " + name);
}

// --- extract `function name(params) { ... }` decl (r1120). Skips the param
// list via paren matching FIRST — a destructured param `({ a, b })` would
// otherwise truncate the extract at the param's closing brace. ---
function extractFnDecl(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} not found in init-subsystems.js`);
  let depth = 0;
  let bodyOpen = -1;
  for (let j = source.indexOf("(", start); j < source.length; j++) {
    if (source[j] === "(") depth++;
    else if (source[j] === ")") {
      depth--;
      if (depth === 0) {
        bodyOpen = source.indexOf("{", j);
        break;
      }
    }
  }
  assert.ok(bodyOpen >= 0, `${name} body not found`);
  depth = 0;
  for (let j = bodyOpen; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, j + 1);
    }
  }
  throw new Error("unbalanced braces extracting " + name);
}

test("A3-1 literal: hourly consolidation interval is bound and unref-released", () => {
  assert.ok(
    src.includes("const _consolidationTimer = setInterval("),
    "consolidation interval must be bound to a handle",
  );
  assert.ok(
    src.includes('if (typeof _consolidationTimer.unref === "function") _consolidationTimer.unref();'),
    "consolidation handle must be unref-released (guarded for non-node hosts)",
  );
});

test("A3-2 literal (r1120): ONE settle-once owner carries the cleanup pair; 3 delegates route through it", () => {
  // r1120 (debt row ::209) deduped the three inlined W1109-A3 gates into a single
  // _rendererRequestGate owner. The pin evolves WITH the contract (no weakening):
  // the cleanup pair must live in the owner, EXACTLY ONE copy may exist, and all
  // three approval-gate delegates must still arm their channels through it.
  const gate = extractFnDecl(src, "_rendererRequestGate");
  assert.ok(gate.includes("clearTimeout(_timeout);"), "response path clears the timer");
  assert.ok(gate.includes("ctx.ipcMain.removeListener(chan, _onResponse);"), "timeout path removes the listener");
  assert.ok(gate.includes("let _settled = false;"), "settle-once guard present");
  assert.equal(
    (src.match(/let _settled = false;/g) || []).length,
    1,
    "settle-once must exist in exactly ONE owner (no re-inlined duplicates)",
  );
  assert.equal(
    (src.match(/return _rendererRequestGate\(\{/g) || []).length,
    3,
    "three delegates (approval / confirm / captcha) must call the owner",
  );
  for (const p of ["tool-approval-response-", "browser-agent-confirm-response-", "browser-agent-captcha-response-"]) {
    assert.ok(
      src.includes("const chan = `" + p + "${requestId}`;"),
      p + " delegate must keep the C1008 class-5 registration shape",
    );
  }
});

test("A3-3 census: auditFile(init-subsystems.js) reports ZERO timer-leak findings", () => {
  const { auditFile } = require(path.resolve(__dirname, "../../../scripts/audit-interval-leaks.js"));
  const r = auditFile(PART, path.resolve(__dirname, "../.."));
  assert.ok(!r.parseError, `parse error: ${r.parseError}`);
  assert.equal((r.findings || []).length, 0, "init-subsystems.js must stay timer-leak-free");
});

// --- behaviour pins: run the real callback source in a vm sandbox ---
// r1120: async because the delegate now awaits _approvalMemoryCheck before
// arming the gate — one microtask hop must drain before the timeout/listener
// state is observable. REAL helper + owner sources are injected (no stubs),
// so the pins also cover the shipped auto-approve no-path.
async function runApprovalCallback() {
  const fnSrc = extractProp(src, "approvalCallback").replace(/^approvalCallback:\s*/, "");
  const listeners = new Map();
  const calls = { clearTimeout: [], removeListener: [], send: [], trust: [] };
  let timeoutHandle = null;
  const sandbox = {
    console: { log() {} },
    require, // #4558: _approvalTrustScopeKey resolves os/path lazily for file args
    process: { platform: process.platform },
    // #1763 (9454c5e13) routed raw console calls in init-subsystems.js through
    // runtime/logger — the vm sandbox must stub it or extracted fns throw
    // ReferenceError: logger is not defined.
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    setTimeout(fn, ms) {
      timeoutHandle = { fn, ms };
      return timeoutHandle;
    },
    clearTimeout(h) {
      calls.clearTimeout.push(h);
    },
    ctx: {
      loadConfig: () => ({ security: {} }), // requirePcConfirmation undefined → gate shown
      mainWindow: {
        isDestroyed: () => false,
        webContents: { send: (...a) => calls.send.push(a) },
      },
      sessionTrustedTools: { has: () => false, add: (t) => calls.trust.push(t) },
      ipcMain: {
        once: (chan, fn) => listeners.set(chan, fn),
        removeListener: (chan, fn) => calls.removeListener.push([chan, fn]),
      },
    },
  };
  // [2026-11-25 #4656] The shipped callback now calls two module-level helpers that
  // the sandbox did not carry, so the extracted function threw ReferenceError before
  // arming its timer (the pins then failed with "timeout must be armed" — a harness
  // break, not a product regression). Inject the REAL owners, not stubs:
  //   · isScopeRequired / buildApprovalScopeKey from shared/approval-scope-tools
  //   · _approvalTrustScopeKey, extracted from the same shipped file
  const _scopeTools = require(path.resolve(__dirname, "../../shared/approval-scope-tools"));
  sandbox.isScopeRequired = _scopeTools.isScopeRequired;
  sandbox.buildApprovalScopeKey = _scopeTools.buildApprovalScopeKey;
  vm.createContext(sandbox);
  // r1120: inject the REAL _rendererRequestGate + its two auto-approve helpers
  // so the behaviour pins keep testing the shipped logic, not stubs.
  // #4558 (2026-11-24): the trust check/add site now keys on
  // _approvalTrustScopeKey(toolName, args). It is a const arrow, so it is
  // replayed in the same script as the callback (see extractConstArrow).
  vm.runInContext(extractFnDecl(src, "_rendererRequestGate"), sandbox);
  vm.runInContext(extractFnDecl(src, "_approvalMemoryCheck"), sandbox);
  vm.runInContext(extractFnDecl(src, "_securityAutoApprove"), sandbox);
  vm.runInContext(
    extractConstArrow(src, "_approvalTrustScopeKey") + "\nconst fn = " + fnSrc + ';\n__result = fn("shell_exec", {});',
    sandbox,
  );
  // drain the delegate's await chain so the gate is armed before we hand back
  await new Promise((r) => setImmediate(r));
  return { promise: sandbox.__result, listeners, calls, getTimeout: () => timeoutHandle };
}

test("A3-4 behaviour: user answers → clearTimeout fires, resolves true, session trust recorded", async () => {
  const { promise, listeners, calls, getTimeout } = await runApprovalCallback();
  assert.ok(getTimeout(), "timeout must be armed");
  assert.equal(calls.send.length, 1, "approval UI shown exactly once");
  assert.equal(listeners.size, 1, "one response listener registered");
  const [, handler] = [...listeners.entries()][0];
  handler(null, { approved: true, remember: "session" });
  const granted = await promise;
  assert.equal(granted, true);
  assert.equal(calls.clearTimeout.length, 1, "user answer must clearTimeout the dropped timer");
  assert.equal(calls.clearTimeout[0], getTimeout(), "cleared the armed handle");
  assert.deepEqual(calls.trust, ["shell_exec"], "session trust granted for the tool");
  assert.equal(calls.removeListener.length, 0, "once-listener already consumed — no removeListener needed");
});

test("A3-5 behaviour: timeout wins → removeListener with the exact handler, resolves false; late answer no-op", async () => {
  const { promise, listeners, calls, getTimeout } = await runApprovalCallback();
  const [chan, handler] = [...listeners.entries()][0];
  getTimeout().fn(); // fire the 60s timeout
  const granted = await promise;
  assert.equal(granted, false, "timeout auto-rejects");
  assert.equal(calls.removeListener.length, 1, "timeout path must removeListener");
  assert.equal(calls.removeListener[0][0], chan, "removed from the exact channel");
  assert.equal(calls.removeListener[0][1], handler, "removed the exact registered handler");
  // settle-once: a late user answer after the timeout must not resurrect anything
  handler(null, { approved: true, remember: "always" });
  assert.equal(calls.removeListener.length, 1, "late answer is a no-op");
  assert.equal(calls.trust.length, 0, "late answer grants nothing");
});
