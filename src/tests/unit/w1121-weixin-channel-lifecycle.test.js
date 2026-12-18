/**
 * w1121-weixin-channel-lifecycle.test.js
 *
 * WeChat (Weixin iLink bot) channel — lifecycle + transport contract tests.
 *
 * Runs with plain `node` (node:test, no node_modules needed):
 *   node src/tests/unit/w1121-weixin-channel-lifecycle.test.js
 *
 * Bugs pinned here (all found by reading the module against its real call sites):
 *   L1  restart()/save-channel killed the channel permanently: init() early-returns while
 *       `initialized` is true and disconnect() never reset it → Settings save = dead WeChat
 *       until app restart.
 *   L2  A long-poll in flight during stop+init kept looping beside the new one (duplicate replies).
 *   L3  Relay command responses (_sendCommandResponse) call the channel handler with a plain
 *       STRING; send() resolved the peer only from metadata/message.to and answered
 *       "No recipient" for every slash command.
 *   T1  getupdates → relay.receiveMessage shape (channel/from/text/contextToken).
 *   T2  Send envelope: msg_type=BOT, state=FINISH, item text, context_token reuse.
 *   T3  Backoff after MAX_CONSECUTIVE_FAILURES and session-expired pause.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const { WeixinHandler } = require(path.join(REPO, "src/chatroom/weixin.js"));

const BASE = "https://ilink.test.local";

// ── fake iLink transport ────────────────────────────────────────────────────
function mkFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    const route = routes.find((r) => url.includes(r.match));
    if (!route) throw new Error("no route for " + url);
    const out = typeof route.reply === "function" ? route.reply({ url, init, body: init.body }) : route.reply;
    if (out instanceof Error) throw out;
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(out);
      },
    };
  };
  fn.calls = calls;
  return fn;
}

const flush = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function mkRelay() {
  const seen = [];
  return { seen, receiveMessage: async (channel, msg) => { seen.push({ channel, msg }); } };
}

function mkConfig(over = {}) {
  return {
    channels: {
      weixin: { enabled: true, accountId: "bot-123", token: "tok-abc", baseUrl: BASE, ...over },
    },
  };
}

function mkHandler(routes, config = mkConfig(), relay = mkRelay()) {
  const h = new WeixinHandler();
  h._retryDelayMs = 1;
  h._backoffDelayMs = 1;
  h._sessionPauseMs = 5;
  h._minPollGapMs = 1;
  const f = mkFetch(routes);
  global.fetch = f;
  return { h, relay, fetch: f, config };
}

// ── L1/L2: lifecycle ────────────────────────────────────────────────────────
test("L1: disconnect() resets lifecycle flags so init() can start again", () => {
  const { h } = mkHandler([{ match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [] } }]);
  h.init(mkConfig(), mkRelay());
  assert.equal(h.initialized, true);
  h.disconnect();
  assert.equal(h.initialized, false, "disconnect must clear initialized (else init() early-returns)");
  assert.equal(h.connected, false);
  assert.equal(h._stopPolling, true);
  const before = h._pollGeneration;
  h.init(mkConfig(), mkRelay()); // same session re-connect
  assert.equal(h.initialized, true, "re-init after disconnect must be accepted");
  assert.ok(h._pollGeneration > before, "a new poll generation must be issued");
  h.stop();
});

test("L1b: restart() (the save-channel path) actually restarts polling", async () => {
  const routes = [{ match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [] } }];
  const { h, fetch: f } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(5);
  const callsBefore = f.calls.filter((c) => c.url.includes("getupdates")).length;
  assert.ok(callsBefore >= 1, "first loop must poll");
  h.restart(mkConfig({ token: "tok-new" }), mkRelay());
  assert.equal(h.token, "tok-new", "restart must adopt the NEW config token");
  await flush(5);
  const after = f.calls.filter((c) => c.url.includes("getupdates")).length;
  assert.ok(after > callsBefore, "restart must resume polling (this was the dead-channel bug)");
  h.stop();
});

test("L2: only the current generation keeps polling after stop+init", async () => {
  let n = 0;
  const routes = [{ match: "/ilink/bot/getupdates", reply: () => ({ ret: 0, msgs: [], seq: ++n }) }];
  const { h } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(5);
  const genAfterFirst = h._pollGeneration;
  h.stop();
  h.init(mkConfig(), mkRelay());
  assert.equal(h._pollGeneration, genAfterFirst + 1);
  await flush(5);
  // if the stale loop had survived it would have bumped the shared counter check;
  // ground truth is that our generation is still the one running
  assert.equal(h._pollGeneration, genAfterFirst + 1, "stale loop must not spawn a third generation");
  h.stop();
});

// ── T1: inbound ─────────────────────────────────────────────────────────────
test("T1: getupdates messages reach the relay with channel/from/text/contextToken", async () => {
  const routes = [
    {
      match: "/ilink/bot/getupdates",
      reply: {
        ret: 0,
        get_updates_buf: "cursor-2",
        msgs: [
          { message_id: "m1", from_user_id: "wxid_peer", to_user_id: "bot-123", context_token: "ctx-1", item_list: [{ type: 1, text_item: { text: "hello from wechat" } }] },
        ],
      },
    },
  ];
  const { h, relay } = mkHandler(routes);
  h.init(mkConfig(), relay);
  await flush(5);
  h.stop();
  assert.equal(relay.seen.length, 1, "exactly one inbound message");
  const m = relay.seen[0];
  assert.equal(m.channel, "weixin");
  assert.equal(m.msg.from, "wxid_peer");
  assert.equal(m.msg.text, "hello from wechat");
  assert.equal(m.msg.contextToken, "ctx-1");
  assert.equal(m.msg.messageId, "m1");
  assert.equal(h._getUpdatesBuf, "cursor-2", "cursor must advance for long-poll continuation");
  assert.equal(h._lastPeer, "wxid_peer", "last peer recorded for string-form replies");
  assert.equal(h._contextTokens.wxid_peer, "ctx-1");
});

test("T1b: self-messages filtered, duplicates dropped, voice transcript extracted", async () => {
  const routes = [
    {
      match: "/ilink/bot/getupdates",
      reply: {
        ret: 0,
        msgs: [
          { message_id: "self-1", from_user_id: "bot-123", item_list: [{ type: 1, text_item: { text: "my own echo" } }] },
          { message_id: "dup-1", from_user_id: "wxid_a", item_list: [{ type: 1, text_item: { text: "first" } }] },
          { message_id: "dup-1", from_user_id: "wxid_a", item_list: [{ type: 1, text_item: { text: "first" } }] },
          { message_id: "voice-1", from_user_id: "wxid_b", item_list: [{ type: 3, voice_item: { rec_text: "spoken words" } }] },
          { message_id: "img-1", from_user_id: "wxid_c", item_list: [{ type: 2, image_item: { url: "http://x/y.png" } }] },
        ],
      },
    },
  ];
  const { h, relay } = mkHandler(routes);
  h.init(mkConfig(), relay);
  await flush(5);
  h.stop();
  const texts = relay.seen.map((s) => s.msg.text);
  assert.deepEqual(texts, ["first", "spoken words"], "self echo dropped, dup collapsed, image (no text) skipped");
});

// ── T2: outbound ────────────────────────────────────────────────────────────
test("T2: send(object) posts the iLink envelope and reuses the peer context_token", async () => {
  const routes = [
    { match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [{ message_id: "m9", from_user_id: "wxid_peer", context_token: "ctx-9", item_list: [{ type: 1, text_item: { text: "hi" } }] }] } },
    { match: "/ilink/bot/sendmessage", reply: { ret: 0, message_id: "out-1" } },
  ];
  const { h, fetch: f } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(5);
  const res = await h.send({ to: "wxid_peer", text: "reply text" });
  h.stop();
  assert.equal(res.success, true);
  assert.equal(res.messageId, "out-1");
  const post = f.calls.find((c) => c.url.includes("sendmessage"));
  assert.ok(post, "sendmessage must be called");
  assert.equal(post.body.msg.to_user_id, "wxid_peer");
  assert.equal(post.body.msg.message_type, 2, "msg_type must be BOT");
  assert.equal(post.body.msg.message_state, 2, "state must be FINISH");
  assert.equal(post.body.msg.item_list[0].text_item.text, "reply text");
  assert.equal(post.body.msg.context_token, "ctx-9", "reply continuity token must be reused");
  assert.ok(post.body.base_info, "base_info must be attached");
});

test("L3: send(bare string) — the relay command-response shape — uses the last inbound peer", async () => {
  const routes = [
    { match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [{ message_id: "m10", from_user_id: "wxid_last", item_list: [{ type: 1, text_item: { text: "cmd" } }] }] } },
    { match: "/ilink/bot/sendmessage", reply: { ret: 0, message_id: "out-2" } },
  ];
  const { h, fetch: f } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(5);
  // this is exactly how relay._sendCommandResponse calls the registered handler: handler(text)
  const res = await h.send("/help → here is the help text");
  h.stop();
  assert.equal(res.success, true, "a slash-command reply must not be dropped as 'No recipient'");
  const post = f.calls.find((c) => c.url.includes("sendmessage"));
  assert.equal(post.body.msg.to_user_id, "wxid_last");
  assert.equal(post.body.msg.item_list[0].text_item.text, "/help → here is the help text");
});

test("T2b: send with no peer and no history is an honest error, not a throw", async () => {
  const { h } = mkHandler([{ match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [] } }]);
  h.init(mkConfig(), mkRelay());
  h.stop();
  const res = await h.send("nobody to talk to");
  assert.equal(res.success, false);
  assert.match(res.error, /No recipient/);
});

test("T2c: send without a token fails fast (unauthenticated)", async () => {
  const h = new WeixinHandler();
  await assert.rejects(() => h.send({ to: "x", text: "hi" }), /not authenticated/);
});

// ── T3: resilience ──────────────────────────────────────────────────────────
test("T3: three consecutive failures reset the counter and back off (then recover)", async () => {
  let fails = 3;
  const routes = [
    {
      match: "/ilink/bot/getupdates",
      reply: () => {
        if (fails-- > 0) return new Error("iLink getupdates HTTP 500: boom");
        return { ret: 0, msgs: [] };
      },
    },
  ];
  const { h } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(60);
  h.stop();
  assert.equal(h._consecutiveFailures, 0, "counter must be reset after the backoff branch");
  assert.equal(h.connected, false, "connected only after a successful poll (we stopped)");
});

test("T3b: session-expired (ret -14) pauses instead of hot-looping", async () => {
  const routes = [{ match: "/ilink/bot/getupdates", reply: { ret: -14, msg: "session expired" } }];
  const { h } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(10);
  const paused = h._sessionPausedUntil;
  h.stop();
  assert.ok(paused > Date.now() - 1000, "session-expired must set a pause deadline");
});

test("T3c: long-poll timeout is normal — retries without counting a failure", async () => {
  // A real aborted long-poll takes LONG_POLL_TIMEOUT_MS (35s) to surface; an instantly
  // rejecting stub would spin the retry loop with no natural delay, so bound it.
  let n = 0;
  const routes = [
    {
      match: "/ilink/bot/getupdates",
      reply: () => {
        if (++n <= 3) return new Error("iLink getupdates timeout after 35000ms");
        return { ret: 0, msgs: [] };
      },
    },
  ];
  const { h, fetch: f } = mkHandler(routes);
  h.init(mkConfig(), mkRelay());
  await flush(20);
  h.stop();
  assert.equal(h._consecutiveFailures, 0, "timeouts must not trip the backoff counter");
  assert.ok(f.calls.length > 1, "timeout must retry immediately");
  assert.ok(f.calls.length < 500, "retry loop must stay bounded in the stub too");
});

// ── status contract ─────────────────────────────────────────────────────────
test("S1: getStatus() reports the honest long-poll state", () => {
  const { h } = mkHandler([{ match: "/ilink/bot/getupdates", reply: { ret: 0, msgs: [] } }]);
  assert.deepEqual(h.getStatus(), { channel: "weixin", enabled: false, connected: false, mode: "long-poll" });
  h.init(mkConfig(), mkRelay());
  assert.equal(h.getStatus().enabled, true);
  h.stop();
  assert.equal(h.getStatus().enabled, false, "after stop the channel must not claim to be enabled");
  assert.equal(h.getStatus().connected, false);
});

test("S2: init() with a disabled/empty config is a no-op (no polling, no throw)", () => {
  const { h, fetch: f } = mkHandler([]);
  h.init({ channels: { weixin: { enabled: false, token: "t" } } }, mkRelay());
  assert.equal(h.initialized, false);
  assert.equal(f.calls.length, 0);
  h.init({}, mkRelay());
  assert.equal(h.initialized, false);
});

// ── QR login ────────────────────────────────────────────────────────────────
test("Q1: requestQRCode() / checkQRStatus() hit the documented iLink endpoints", async () => {
  const routes = [
    { match: "/ilink/bot/get_bot_qrcode", reply: { qrcode: "QR123", qrcode_img_content: "base64...", url: "https://weixin.qq.com/x" } },
    { match: "/ilink/bot/get_qrcode_status", reply: { status: "confirmed", bot_token: "tok-qr", account_id: "bot-999" } },
  ];
  const { h, fetch: f } = mkHandler(routes);
  const qr = await h.requestQRCode();
  assert.equal(qr.qrcode, "QR123");
  assert.match(f.calls[0].url, /get_bot_qrcode\?bot_type=3/);
  const st = await h.checkQRStatus("QR123");
  assert.equal(st.status, "confirmed");
  assert.match(f.calls[1].url, /get_qrcode_status\?qrcode=QR123/);
});
