/**
 * w1121-weixin-qr-ipc.test.js
 *
 * Weixin QR-login IPC contract (channel-connect-handlers.js):
 *   weixin-get-qr / weixin-check-qr / connect-weixin
 *
 * The renderer consumes these three fields and nothing else, so a rename on either side
 * silently breaks one-click WeChat login. WeixinHandler is injected via require.cache —
 * no network, no electron.
 *
 *   node src/tests/unit/w1121-weixin-qr-ipc.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const WX_PATH = require.resolve(path.join(REPO, "src/chatroom/weixin.js"));

function loadWithFakeHandler(FakeHandler) {
  // inject before the module is registered so `require("../chatroom/weixin")` resolves to the fake
  delete require.cache[WX_PATH];
  require.cache[WX_PATH] = { id: WX_PATH, filename: WX_PATH, loaded: true, exports: { WeixinHandler: FakeHandler } };
  const p = require.resolve(path.join(REPO, "src/ipc/channel-connect-handlers.js"));
  delete require.cache[p];
  return require(p);
}

function fakeIpc() {
  const handlers = new Map();
  return {
    handlers,
    handle: (name, fn) => handlers.set(name, fn),
    removeHandler: (name) => handlers.delete(name),
  };
}

test("Q1: weixin-get-qr returns qrcode/img/url exactly as the renderer reads them", async () => {
  class Fake {
    async requestQRCode() {
      return { qrcode: "QR-1", qrcode_img_content: "base64img", url: "https://weixin.qq.com/x" };
    }
  }
  const { register } = loadWithFakeHandler(Fake);
  const ipc = fakeIpc();
  register(ipc, { loadConfig: () => ({}), saveConfig: () => {} });
  const res = await ipc.handlers.get("weixin-get-qr")();
  assert.deepEqual(res, { success: true, qrcode: "QR-1", img: "base64img", url: "https://weixin.qq.com/x" });
});

test("Q2: weixin-check-qr maps the iLink status payload onto the fields saveWeixin needs", async () => {
  class Fake {
    async checkQRStatus(qr) {
      assert.equal(qr, "QR-1");
      return { status: "confirmed", bot_token: "tok-qr", baseurl: "https://ilinkai.example", ilink_bot_id: "bot-qr" };
    }
  }
  const { register } = loadWithFakeHandler(Fake);
  const ipc = fakeIpc();
  register(ipc, { loadConfig: () => ({}), saveConfig: () => {} });
  const res = await ipc.handlers.get("weixin-check-qr")(null, { qrcode: "QR-1" });
  assert.equal(res.success, true);
  assert.equal(res.status, "confirmed");
  assert.equal(res.token, "tok-qr", "renderer fills #weixin-token from res.token");
  assert.equal(res.baseUrl, "https://ilinkai.example", "renderer fills #weixin-base-url from res.baseUrl");
  assert.equal(res.accountId, "bot-qr", "renderer fills #weixin-account-id from res.accountId");
});

test("Q2b: account_id is accepted when ilink_bot_id is absent", async () => {
  class Fake {
    async checkQRStatus() {
      return { status: "confirmed", bot_token: "t", account_id: "acct-legacy" };
    }
  }
  const { register } = loadWithFakeHandler(Fake);
  const ipc = fakeIpc();
  register(ipc, { loadConfig: () => ({}), saveConfig: () => {} });
  const res = await ipc.handlers.get("weixin-check-qr")(null, { qrcode: "q" });
  assert.equal(res.accountId, "acct-legacy");
});

test("Q2c: not-yet-confirmed status passes through without inventing credentials", async () => {
  class Fake {
    async checkQRStatus() {
      return { status: "waiting" };
    }
  }
  const { register } = loadWithFakeHandler(Fake);
  const ipc = fakeIpc();
  register(ipc, { loadConfig: () => ({}), saveConfig: () => {} });
  const res = await ipc.handlers.get("weixin-check-qr")(null, { qrcode: "q" });
  assert.equal(res.status, "waiting");
  assert.equal(res.token, "");
  assert.equal(res.accountId, "");
});

test("Q3: connect-weixin persists the exact key shape init() reads and starts the handler", async () => {
  let saved = null;
  const restarted = [];
  const { register } = loadWithFakeHandler(class {});
  const ipc = fakeIpc();
  register(ipc, {
    loadConfig: () => ({ channels: {} }),
    saveConfig: (c) => (saved = c),
    getChannelHandlers: () => ({ weixinHandler: { restart: (cfg, relay) => restarted.push({ cfg, relay }) } }),
    getChatroomRelay: () => "relay-singleton",
  });
  const res = await ipc.handlers.get("connect-weixin")(null, { accountId: "bot-1", token: "tok-1", baseUrl: "https://x" });
  assert.equal(res.success, true);
  assert.deepEqual(saved.channels.weixin, { accountId: "bot-1", token: "tok-1", baseUrl: "https://x", enabled: true });
  assert.equal(restarted.length, 1, "saving credentials must restart the live handler (else channel stays dead)");
  assert.equal(restarted[0].relay, "relay-singleton", "restart must receive the relay so inbound messages have a target");
  assert.equal(restarted[0].cfg.channels.weixin.token, "tok-1");
});

test("Q3b: connect-weixin survives a restart throw and still reports success (config IS saved)", async () => {
  const { register } = loadWithFakeHandler(class {});
  const ipc = fakeIpc();
  register(ipc, {
    loadConfig: () => ({ channels: {} }),
    saveConfig: () => {},
    getChannelHandlers: () => ({
      weixinHandler: {
        restart: () => {
          throw new Error("iLink unreachable");
        },
      },
    }),
  });
  const res = await ipc.handlers.get("connect-weixin")(null, { accountId: "a", token: "t" });
  assert.equal(res.success, true);
});

test("Q3c: connect-weixin works when no handler bag is provided (older wiring)", async () => {
  let saved = null;
  const { register } = loadWithFakeHandler(class {});
  const ipc = fakeIpc();
  register(ipc, { loadConfig: () => ({ channels: {} }), saveConfig: (c) => (saved = c) });
  const res = await ipc.handlers.get("connect-weixin")(null, { accountId: "a", token: "t" });
  assert.equal(res.success, true);
  assert.ok(saved.channels.weixin);
});
