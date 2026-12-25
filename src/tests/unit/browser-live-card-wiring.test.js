"use strict";
/**
 * browser-live-card WIRING — anti-dead-code pin.
 *
 * WHY [2026-12-24 deep review]: browser-live-card.js shipped with tests and 11/11
 * passing, but ZERO production callers — a module nobody called. The card the
 * Boss asked for (chatroom mirror of the backend headless browser) therefore
 * never appeared. Passing unit tests on an unwired module is a silent failure,
 * so this file pins the CALL PATH, not the module's behaviour:
 *   1. tool-handlers/web-tools.js requires browser-live-card
 *   2. it emits BOTH cards (live frame + login-ask) off the backend runTool result
 *   3. the emit is guarded by a typeof-function check (fail-open, never throws)
 *   4. the callback is carried through the executor ctor
 *   5. init-subsystems.js is the real main-process sender (webContents.send)
 *
 * Runner: vitest (globals:true supplies `test`). Converted 2026-12-25 from
 * node:test: the file was green under `node --test` (7/7) but node:test-format
 * files are auto-excluded by vitest.node-test-excludes.js, so this file never ran
 * in the standard suite (runner limbo). Assertions unchanged: node:assert works
 * identically inside vitest.
 */

const fs = require("fs");
const path = require("path");
const assert = require("node:assert");

const ROOT = path.join(__dirname, "../../..");
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

const WEB_TOOLS = "src/tool-handlers/web-tools.js";
const CTOR = "src/tool-executor-ctor-family.js";
const INIT = "src/init-subsystems.js";

test("web-tools.js actually requires the live-card module (real production caller)", () => {
  const src = read(WEB_TOOLS);
  assert.match(
    src,
    /require\(\s*["']\.\.\/runtime\/sdk\/browser-live-card["']\s*\)/,
    "web-tools.js must require browser-live-card — otherwise the module is dead code again",
  );
});

test("web-tools.js emits the live frame AND the login-ask card", () => {
  const src = read(WEB_TOOLS);
  assert.match(src, /emitLiveCard\s*\(/, "live frame emit missing");
  assert.match(src, /emitLoginAskCard\s*\(/, "login-ask emit missing");
});

test("the emit is fail-open: guarded by a typeof-function check", () => {
  const src = read(WEB_TOOLS);
  assert.match(
    src,
    /typeof\s+this\.browserAgentLiveCardCallback\s*===\s*["']function["']/,
    "emit must be skipped (not thrown) when no sender is wired",
  );
});

test("the login-ask card is driven by the verified loginWall signal, not a guess", () => {
  const src = read(WEB_TOOLS);
  assert.match(src, /loginWall\s*===\s*true/, "ask card must key off result.loginWall === true");
});

test("the executor ctor carries browserAgentLiveCardCallback", () => {
  const src = read(CTOR);
  assert.match(
    src,
    /self\.browserAgentLiveCardCallback\s*=\s*options\.browserAgentLiveCardCallback\s*\|\|\s*null/,
    "ctor must copy the option — otherwise web-tools never sees a sender",
  );
});

test("init-subsystems.js is the main-process sender on the chatroom window", () => {
  const src = read(INIT);
  assert.match(src, /browserAgentLiveCardCallback:\s*\(/, "sender callback not defined in main init");
  assert.match(
    src,
    /ctx\.mainWindow\.webContents\.send\(\s*channel\s*,\s*payload\s*\)/,
    "sender must push on the chatroom window",
  );
});

test("the sender is fail-open (a card failure never breaks browser work)", () => {
  const src = read(INIT);
  const at = src.indexOf("browserAgentLiveCardCallback:");
  assert.ok(at > 0, "sender block not found");
  const block = src.slice(at, at + 900);
  assert.match(block, /try\s*\{/, "sender must be wrapped in try/catch");
  assert.match(block, /catch\s*\(/, "sender must swallow errors (fail-open)");
});
