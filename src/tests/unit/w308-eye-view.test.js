/**
 * [W308] EYE-VIEW DESKTOP — unit tests (unit 1: 👁 tap → screenshot in ~3s)
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W308
 * Chain under test: phone 👁 → eyevu_control → captureWithScreencapture →
 * native FormData POST /upload (W304 chain) → /img/{token}/{id} → eyevu_frame
 * → phone renders tap-to-zoom image. Failure is honest: eyevu_error, never fake.
 *
 * A. Desktop mixin pure logic (real module, stub capture/fetch/FormData/Blob)
 * B. Desktop wiring source assertions (yoy-link.js)
 * C. Phone-side source assertions (index.html + chat.js)
 * D. Regression (W304/W305/W306/W307 markers + node --check)
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-eyevue-methods.js");
const yoyLinkSrc = () => fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link.js"), "utf8");
const indexHtml = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "index.html"), "utf8");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");

function makeHandler() {
  const sent = [];
  // Minimal YOYLinkHandler stand-in: the mixin only wires prototypes + a
  // decorated _handleDeviceMessage, exactly like W292/W290 mixins do.
  class H {}
  H.prototype._handleDeviceMessage = function () {
    this.origCalled = true;
  };
  return { H, sent };
}

describe("[W308] A. desktop mixin pure logic", () => {
  const { applyYoyLinkEyevueMethods } = require(MIXIN);

  function wire(overrides = {}) {
    const { H, sent } = makeHandler();
    applyYoyLinkEyevueMethods(H, {
      fetch: async (url, opts) => {
        sent.push({ url, opts });
        if (overrides.uploadResp) return overrides.uploadResp();
        return { ok: true, status: 200, json: async () => ({ id: "x", url: "https://relay.yoyai.io/img/TOK/ID1" }) };
      },
      FormData: class {
        constructor() {
          this.parts = [];
        }
        append(k, v) {
          this.parts.push([k, v]);
        }
      },
      Blob: class {
        constructor(parts, o) {
          this.parts = parts;
          this.type = o && o.type;
        }
      },
      tmpDir: () => "/tmp/w308-test",
      ...overrides.deps,
    });
    const h = new H();
    return { h, sent };
  }

  test("A1 happy path: capture ok + upload ok → eyevu_frame with url + dims", async () => {
    const mk = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "w308-"));
    const pngPath = require("path").join(mk, "shot.png");
    // minimal real PNG (>1KB so inspectPng would accept; here capture is stubbed anyway)
    require("fs").writeFileSync(pngPath, Buffer.alloc(2048, 7));
    const { h, sent } = wire({
      deps: {
        capture: async () => ({ success: true, path: pngPath, bytes: 2048, width: 3420, height: 2214 }),
      },
    });
    await h._handleEyevuControl({}, "TOK");
    const post = sent.find((s) => s.url.includes("/api/send/TOK"));
    expect(post).toBeTruthy();
    const payload = JSON.parse(JSON.parse(post.opts.body).text);
    expect(payload.type).toBe("eyevu_frame");
    expect(payload.url).toContain("/img/TOK/");
    expect(payload.bytes).toBe(2048);
    expect(payload.width).toBe(3420);
    // tmp screenshot cleaned up
    expect(fs.existsSync(pngPath)).toBe(false);
  });

  test('A2 capture failure → honest eyevu_error with stage "capture" (never fake)', async () => {
    const { h, sent } = wire({
      deps: {
        capture: async () => ({ success: false, error: "display asleep" }),
      },
    });
    await h._handleEyevuControl({}, "TOK");
    const post = sent.find((s) => s.url.includes("/api/send/TOK"));
    const payload = JSON.parse(JSON.parse(post.opts.body).text);
    expect(payload.type).toBe("eyevu_error");
    expect(payload.stage).toBe("capture");
    expect(payload.error).toContain("display asleep");
  });

  test('A3 upload uses W304 chain: native FormData, field name "file", png blob', async () => {
    const mk = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "w308-"));
    const pngPath = require("path").join(mk, "shot.png");
    require("fs").writeFileSync(pngPath, Buffer.alloc(2048, 7));
    let seenForm = null;
    const { h, sent } = wire({
      deps: {
        capture: async () => ({ success: true, path: pngPath, bytes: 2048, width: 100, height: 50 }),
        FormData: class {
          constructor() {
            this.parts = [];
          }
          append(k, v, n) {
            this.parts.push([k, v, n]);
            seenForm = this;
          }
        },
        Blob: class {
          constructor(parts, o) {
            this.parts = parts;
            this.type = o && o.type;
          }
        },
      },
    });
    await h._handleEyevuControl({}, "ROOMTOKEN");
    const up = sent.find((s) => s.url.includes("/upload?token=ROOMTOKEN"));
    expect(up).toBeTruthy(); // Fix1-compatible endpoint with token param
    expect(up.opts.body).toBe(seenForm); // native FormData instance, NOT the form-data package
    expect(seenForm.parts[0][0]).toBe("file"); // Fix1 field name
    expect(seenForm.parts[0][1].type).toBe("image/png"); // Fix4 native Blob
  });

  test('A4 relay 400 → eyevu_error stage "upload" with relay error text', async () => {
    const mk = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "w308-"));
    const pngPath = require("path").join(mk, "shot.png");
    require("fs").writeFileSync(pngPath, Buffer.alloc(2048, 7));
    const { h, sent } = wire({
      uploadResp: () => ({ ok: false, status: 400, json: async () => ({ error: "No file/image field in form" }) }),
      deps: { capture: async () => ({ success: true, path: pngPath, bytes: 2048, width: 1, height: 1 }) },
    });
    await h._handleEyevuControl({}, "TOK");
    const post = sent.find((s) => s.url.includes("/api/send/TOK"));
    const payload = JSON.parse(JSON.parse(post.opts.body).text);
    expect(payload.type).toBe("eyevu_error");
    expect(payload.stage).toBe("upload");
    expect(payload.error).toContain("No file/image field");
  });

  test("A5 bare eyevu_control frame intercepted, does NOT reach original dispatcher", async () => {
    const { h } = wire({ deps: { capture: async () => ({ success: false, error: "no" }) } });
    h._handleDeviceMessage({ yoyControl: true, type: "eyevu_control", from: "phone", eyevu_control: {} }, "TOK");
    await new Promise((r) => setTimeout(r, 20));
    expect(h.origCalled).toBeFalsy();
  });

  test("A6 chat-envelope-wrapped eyevu_control intercepted; other messages fall through", async () => {
    const { h } = wire({ deps: { capture: async () => ({ success: false, error: "no" }) } });
    h._handleDeviceMessage(
      { type: "message", from: "phone", text: JSON.stringify({ yoyControl: true, eyevu_control: {} }) },
      "TOK",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(h.origCalled).toBeFalsy(); // intercepted
    h._handleDeviceMessage({ type: "message", from: "phone", text: "hello not json-ish" }, "TOK");
    expect(h.origCalled).toBe(true); // falls through untouched
  });
});

describe("[W308] B. desktop wiring (yoy-link.js)", () => {
  test("B1 mixin applied, ordered AFTER W292 remote-control and BEFORE W297 gate", () => {
    const src = yoyLinkSrc();
    const iRc = src.indexOf("applyYoyLinkRemoteControlMethods(YOYLinkHandler");
    const iEye = src.indexOf("applyYoyLinkEyevueMethods(YOYLinkHandler");
    const iGate = src.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler");
    expect(iRc).toBeGreaterThan(-1);
    expect(iEye).toBeGreaterThan(iRc);
    expect(iGate).toBeGreaterThan(iEye); // gate wraps LAST (W297 rule kept)
  });

  test("B2 mixin file exists and follows the house decorator pattern", () => {
    const src = fs.readFileSync(MIXIN, "utf8");
    expect(src).toContain("module.exports = { applyYoyLinkEyevueMethods };");
    expect(src).toMatch(/const _origHandle = YOYLinkHandler\.prototype\._handleDeviceMessage;/);
    expect(src).toMatch(/return _origHandle\.call\(this, msg, token, session\);/);
  });
});

describe("[W308] C. phone side (index.html + chat.js)", () => {
  test("C1 eye-view control reachable from phone menu (moved from toolbar by #563)", () => {
    // [V7.5 2026-11-09] Boss retired eye-view (share-screen unnecessary) and the
    // phone-side sender was deleted outright (42455b6d4). This pin now guards the
    // retirement: no tb-eye trigger, no window.eyeView resurrected silently.
    const html = indexHtml();
    expect(html).not.toContain("tb-eye");
    expect(html).not.toMatch(/window\.eyeView\s*=/);
    expect(html).toContain("eyeView block removed — feature retired per Boss");
  });

  test("C2 eyeView() sends bare eyevu_control over WS with honest busy-guard", () => {
    // Retirement pin (see C1): the sender, its busy-guard and its timeout copy are
    // all gone from index.html. Receiver side (C3/C4 on chat.js) still honours any
    // late eyevu_frame / eyevu_error honestly — that half is NOT retired.
    const html = indexHtml();
    expect(html).not.toContain("eyevu_control");
    expect(html).not.toContain("_eyeBusy");
    expect(chatJs()).toContain("eyevu_error"); // receiver still honest
  });

  test("C3 chat.js renders eyevu_frame as tap-to-zoom image + download link", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'eyevu_frame' && msg\.url/);
    expect(src).toMatch(/onclick="openLB\(/); // existing lightbox reused
    expect(src).toMatch(/\?dl=1&name=desktop\.png/); // W304 30-day download link
  });

  test("C4 chat.js surfaces eyevu_error honestly with stage + error", () => {
    const src = chatJs();
    expect(src).toMatch(/msg\.type === 'eyevu_error'/);
    expect(src).toMatch(/截圖失敗/);
    expect(src).toMatch(/_eyeViewReset/);
  });
});

describe("[W308] D. regression", () => {
  test("D1 W304/W305/W306/W307 markers intact", () => {
    const chat = chatJs();
    expect(chat).toContain("delivery_failed"); // W306
    expect(chat).toContain("yoy-history"); // W305 files cabinet store
    expect(chat).toContain("skipInstallGate"); // W307 gate (lives in chat.js)
    expect(fs.existsSync(path.join(ROOT, "src", "chatroom", "output-delivery-registry.js"))).toBe(true); // W306
  });

  test("D2 node --check passes on chat.js and the new mixin", () => {
    const { execFileSync } = require("child_process");
    for (const f of [
      "deploy/chat-web/chat.js",
      "src/chatroom/yoy-link-eyevue-methods.js",
      "src/chatroom/yoy-link.js",
    ]) {
      execFileSync("node", ["--check", path.join(ROOT, f)], { timeout: 120000, stdio: "pipe" });
    }
  });

  test("D3 [#1249] dead-room circuit breaker wired into the delivery path", () => {
    const src = yoyLinkSrc();
    // constructor instantiates the state machine
    expect(src).toMatch(/const \{ YoyLinkRoomHealth \} = require\(\s*['"]\.\/yoy-link-room-health\.js['"]/);
    expect(src).toMatch(/this\._roomHealth = new YoyLinkRoomHealth\(\)/);
    // every W306 ledger mark also feeds the room-level breaker, and a dead
    // transition is surfaced ONCE (not 1890 silent times)
    expect(src).toMatch(/this\._roomHealth\.recordDelivery\(token, ok, detail\)/);
    // [re-pin 2026-11-19] #3667 moved the breaker into _recordRoomDelivery and renamed `_rh` -> `health`.
    expect(src).toMatch(/const health = this\._roomHealth\.recordDelivery\(token, ok, detail\);/);
    expect(src).toMatch(/if \(health\.changed && health\.dead\)/);
    // send() refuses to output to dead rooms (terrazzo storm root: agent kept
    // working turns for an unreachable requester)
    // [re-pin 2026-11-19] #3667 lifted the filter into _liveSendTargets(): the owner returns the live set and
    // send() consumes its return value. Pin both, so a filter that computes and discards cannot pass.
    expect(src).toMatch(/_liveSendTargets\(targets\) \{[\s\S]{0,700}?return live;/);
    expect(src).toMatch(/return this\._liveSendTargets\(registered\)/);
    // phone reconnect re-opens the room — via the decorator mixin (house
    // pattern, cf. eyevue), because device-methods is byte-verbatim pinned (r38 G8)
    const mixin = fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link-room-health-methods.js"), "utf8");
    expect(mixin).toMatch(/this\._roomHealth\.markReconnected\(token\)/);
    expect(mixin).toMatch(/return _origHandle\.call\(this, msg, token, session\)/); // pass-through always
    // mixin applied BEFORE the W297 registration gate (gate stays outermost)
    expect(src.indexOf("applyYoyLinkRoomHealthMethods(YOYLinkHandler")).toBeGreaterThan(-1);
    expect(src.indexOf("applyYoyLinkRoomHealthMethods(YOYLinkHandler")).toBeLessThan(
      src.indexOf("applyYoyLinkRegistrationGate(YOYLinkHandler"),
    );
  });
});
