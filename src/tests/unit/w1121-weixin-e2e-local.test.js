/**
 * w1121-weixin-e2e-local.test.js
 *
 * Weixin channel — REAL transport E2E against a local iLink-shaped HTTP server.
 * No fetch stubbing: the handler's own _apiPost/_apiGet, headers, base_info,
 * cursor handling, dedup and reply envelope all run for real.
 *
 *   node src/tests/unit/w1121-weixin-e2e-local.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const { WeixinHandler } = require(path.join(REPO, "src/chatroom/weixin.js"));

// ── local iLink-like server ────────────────────────────────────────────────
function mkServer(state) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      state.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (o) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(o));
      };
      if (req.url.startsWith("/ilink/bot/getupdates")) {
        const batch = state.inbound.shift();
        json(batch || { ret: 0, msgs: [] });
        return;
      }
      if (req.url.startsWith("/ilink/bot/sendmessage")) {
        let parsed = {};
        try {
          parsed = JSON.parse(body);
        } catch (_) {}
        state.sent.push(parsed);
        json({ ret: 0, message_id: "srv-msg-" + state.sent.length });
        return;
      }
      json({ ret: 0 });
    });
  });
  return server;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("E2E: init → real long-poll → inbound reaches relay → reply posts a valid envelope", async () => {
  const state = {
    requests: [],
    sent: [],
    inbound: [
      {
        ret: 0,
        get_updates_buf: "cur-1",
        msgs: [
          {
            message_id: "e2e-1",
            from_user_id: "wxid_e2e_peer",
            to_user_id: "bot-e2e",
            context_token: "ctx-e2e",
            item_list: [{ type: 1, text_item: { text: "real transport hello" } }],
          },
        ],
      },
    ],
  };
  const server = mkServer(state);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const received = [];
  const relay = { receiveMessage: async (channel, msg) => received.push({ channel, msg }) };

  const h = new WeixinHandler();
  h._minPollGapMs = 5;
  h._retryDelayMs = 5;

  h.init(
    { channels: { weixin: { enabled: true, accountId: "bot-e2e", token: "tok-e2e", baseUrl } } },
    relay,
  );

  // wait for the inbound message to arrive
  for (let i = 0; i < 100 && received.length === 0; i++) await wait(20);

  assert.equal(received.length, 1, "inbound message must reach the relay over a real HTTP round-trip");
  assert.equal(received[0].channel, "weixin");
  assert.equal(received[0].msg.text, "real transport hello");
  assert.equal(received[0].msg.from, "wxid_e2e_peer");
  assert.equal(received[0].msg.contextToken, "ctx-e2e");

  // reply travels back over the same transport, reusing the context token
  const sent = await h.send({ to: "wxid_e2e_peer", text: "real transport reply" });
  h.stop();
  await new Promise((r) => server.close(r));

  assert.equal(sent.success, true);
  assert.equal(state.sent.length, 1, "server must have received exactly one sendmessage");
  const envelope = state.sent[0];
  assert.equal(envelope.msg.to_user_id, "wxid_e2e_peer");
  assert.equal(envelope.msg.message_type, 2);
  assert.equal(envelope.msg.message_state, 2);
  assert.equal(envelope.msg.item_list[0].text_item.text, "real transport reply");
  assert.equal(envelope.msg.context_token, "ctx-e2e");
  assert.deepEqual(envelope.base_info, { channel_version: "2.1.3" });

  // protocol details the SDK server actually validates
  const pollReq = state.requests.find((r) => r.url.startsWith("/ilink/bot/getupdates"));
  assert.equal(pollReq.method, "POST");
  assert.equal(pollReq.headers.authorization, "Bearer tok-e2e", "token must ride the Authorization header");
  assert.equal(pollReq.headers["ilink-app-id"], "bot");
  assert.ok(pollReq.headers["x-wechat-uin"], "wechat uin header must be present");
  assert.equal(JSON.parse(pollReq.body).get_updates_buf, "", "first poll sends an empty cursor");
});

test("E2E: cursor from the previous batch is sent back on the next poll", async () => {
  const state = { requests: [], sent: [], inbound: [{ ret: 0, get_updates_buf: "cursor-ABC", msgs: [] }] };
  const server = mkServer(state);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const h = new WeixinHandler();
  h._minPollGapMs = 5;
  h.init(
    { channels: { weixin: { enabled: true, token: "tok", baseUrl: `http://127.0.0.1:${port}` } } },
    { receiveMessage: async () => {} },
  );
  for (let i = 0; i < 100 && state.requests.length < 2; i++) await wait(20);
  h.stop();
  await new Promise((r) => server.close(r));

  const bodies = state.requests
    .filter((r) => r.url.startsWith("/ilink/bot/getupdates"))
    .map((r) => JSON.parse(r.body).get_updates_buf);
  assert.ok(bodies.length >= 2, "must poll at least twice");
  assert.equal(bodies[0], "", "first poll has no cursor");
  assert.equal(bodies[1], "cursor-ABC", "second poll must carry the cursor so nothing is replayed");
});

test("E2E: HTTP 500 surfaces as backoff, not a crash; loop keeps running", async () => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/ilink/bot/getupdates")) {
      hits++;
      if (hits <= 3) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "boom" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ret: 0, msgs: [] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ret: 0 }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const h = new WeixinHandler();
  h._retryDelayMs = 5;
  h._backoffDelayMs = 5;
  h._minPollGapMs = 5;
  h.init(
    { channels: { weixin: { enabled: true, token: "tok", baseUrl: `http://127.0.0.1:${port}` } } },
    { receiveMessage: async () => {} },
  );
  for (let i = 0; i < 150 && hits < 5; i++) await wait(20);
  const aliveAfterErrors = h.connected;
  h.stop();
  await new Promise((r) => server.close(r));

  assert.ok(hits >= 4, "the loop must keep polling after HTTP 500s");
  assert.equal(aliveAfterErrors, true, "a successful poll after the errors must set connected");
  assert.equal(h._consecutiveFailures, 0, "failure counter must reset after recovery");
});

test("E2E: server-down at start does not throw out of init()", async () => {
  const h = new WeixinHandler();
  h._retryDelayMs = 5;
  h._backoffDelayMs = 5;
  h._minPollGapMs = 5;
  assert.doesNotThrow(() =>
    h.init(
      { channels: { weixin: { enabled: true, token: "tok", baseUrl: "http://127.0.0.1:9" } } },
      { receiveMessage: async () => {} },
    ),
  );
  await wait(50);
  assert.equal(h.connected, false);
  h.stop();
});
