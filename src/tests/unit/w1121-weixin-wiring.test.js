/**
 * w1121-weixin-wiring.test.js
 *
 * Static wiring contracts for the Weixin channel — the two places a channel can be
 * silently disconnected from its own settings UI. Both were broken before this PR.
 *
 *   node src/tests/unit/w1121-weixin-wiring.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(REPO, p), "utf8");

test("W1: the channel-handler bag handed to channel-handlers.js includes weixinHandler", () => {
  const src = read("src/main/ipc-wiring.js");
  const start = src.indexOf("getChannelHandlers: () => ({");
  assert.ok(start > 0, "getChannelHandlers bag must exist");
  const bag = src.slice(start, src.indexOf("}),", start));
  assert.match(bag, /weixinHandler:\s*relayState\.weixinHandler/, "weixinHandler must be in the bag (save-channel restart depends on it)");
  // every id in channel-handlers' handlerMap must have an entry here or its save path is dead
  const map = read("src/ipc/channel-handlers.js");
  const wanted = ["telegramHandler", "discordHandler", "whatsappHandler", "slackHandler", "matrixHandler", "dingtalkHandler", "lineHandler", "messengerHandler", "larkHandler", "wecomHandler", "zaloHandler", "qqHandler", "weixinHandler"];
  for (const w of wanted) assert.match(bag, new RegExp(w + ":\\s*relayState\\." + w), `missing ${w} in getChannelHandlers`);
  assert.match(map, /weixin:\s*"weixinHandler"/, "handlerMap must keep the weixin key this bag serves");
});

test("W2: get-all-channel-statuses reports weixin (was silently absent)", () => {
  const src = read("src/ipc/channel-handlers.js");
  const block = src.slice(src.indexOf("get-all-channel-statuses"), src.indexOf("return statuses"));
  assert.match(block, /"weixin"/, "weixin must be in the status list, else a connected channel renders 'not connected'");
});

test("W3: disconnect() resets the lifecycle flags init() guards on", () => {
  const src = read("src/chatroom/weixin.js");
  const dis = src.slice(src.indexOf("  disconnect() {"), src.indexOf("  restart("));
  assert.match(dis, /this\.initialized = false/, "disconnect must clear initialized or init() early-returns forever");
  assert.match(dis, /this\._polling = false/);
  assert.match(dis, /this\.connected = false/);
});

test("W4: poll loop is generation-guarded and paced", () => {
  const src = read("src/chatroom/weixin.js");
  assert.match(src, /_pollGeneration/, "a stale loop must be able to detect it is stale");
  assert.match(src, /gen !== this\._pollGeneration/, "loop condition must compare generations");
  assert.match(src, /_minPollGapMs/, "a fast-returning poll must be paced, not hot-looped");
});

test("W5: send() resolves the peer for the relay's string-form call", () => {
  const src = read("src/chatroom/weixin.js");
  const send = src.slice(src.indexOf("  async send("), src.indexOf("  getStatus("));
  assert.match(send, /typeof message === "object"/, "string messages must not be assumed to carry .to");
  assert.match(send, /this\._lastPeer/, "must fall back to the last inbound peer");
  assert.match(src, /this\._lastPeer = peer/, "_processMessage must record the peer send() falls back on");
});

test("W6: the renderer save path writes the keys init() reads", () => {
  const save = read("src/renderer/js/channel-save-functions.js");
  const fn = save.slice(save.indexOf("async function saveWeixin"), save.indexOf("async function saveWhatsAppBusiness"));
  for (const k of ["accountId", "token", "baseUrl", "enabled"]) {
    assert.match(fn, new RegExp(k + ":"), `saveWeixin must send ${k}`);
  }
  const init = read("src/chatroom/weixin.js");
  for (const k of ["accountId", "token", "baseUrl", "enabled"]) {
    assert.match(init, new RegExp("wxConfig\\??\\." + k), `init() must read wxConfig.${k}`);
  }
});
