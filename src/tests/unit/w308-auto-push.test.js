/**
 * [W308-u2] AUTO-PUSH — task running → desktop screenshot every 30s
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W308 unit 2
 * Signal under test: sendStreamChunk({isFirst:true}) arms a 30s interval that
 * reuses the unit-1 capture→upload chain per connected room (auto:true frame);
 * {done|reset} disarms; no sessions → self-disarm; 3 all-fail rounds → disarm;
 * busy guard skips overlapping ticks; decorator passes through untouched.
 *
 * A. Desktop mixin pure logic (fake timers, stub capture/fetch)
 * B. Phone-side source assertions (auto label in chat.js)
 * C. Regression (W304-W308-u1 markers + node --check)
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-eyevue-methods.js");
const mixinSrc = () => fs.readFileSync(MIXIN, "utf8");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");
const yoyLinkSrc = () => fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link.js"), "utf8");

function makePng() {
  const mk = fs.mkdtempSync(path.join(require("os").tmpdir(), "w308u2-"));
  const p = path.join(mk, "shot.png");
  fs.writeFileSync(p, Buffer.alloc(2048, 7));
  return p;
}

function wire(overrides = {}) {
  const { applyYoyLinkEyevueMethods } = require(MIXIN);
  const sent = [];
  const timers = { armed: [], cleared: [], fns: [] };
  class H {
    constructor() {
      this.deviceSessions = new Map([["TOK1", {}]]);
      if (overrides.noSessions) this.deviceSessions = new Map();
    }
  }
  H.prototype._handleDeviceMessage = function () {
    this.origCalled = true;
  };
  applyYoyLinkEyevueMethods(H, {
    fetch: async (url, opts) => {
      sent.push({ url, opts });
      if (overrides.uploadFail) return { ok: false, status: 500, json: async () => ({ error: "relay 500" }) };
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
    tmpDir: () => "/tmp/w308u2-test",
    capture:
      overrides.capture || (async () => ({ success: true, path: makePng(), bytes: 2048, width: 3420, height: 2214 })),
    setInterval: (fn, ms) => {
      timers.fns.push(fn);
      timers.armed.push(ms);
      return `T${timers.armed.length}`;
    },
    clearInterval: (id) => {
      timers.cleared.push(id);
    },
    ...overrides.deps,
  });
  const h = new H();
  return { h, sent, timers };
}

describe("[W308-u2] A. desktop mixin pure logic", () => {
  test("A1 arm → tick → auto eyevu_frame (auto:true), done disarms", async () => {
    const { h, sent, timers } = wire();
    h._eyevuAutoStart();
    expect(timers.armed.length).toBe(1);
    expect(timers.armed[0]).toBe(30000); // spec: every 30s
    expect(h._eyevuAutoTimer).toBeTruthy();
    // double-arm must NOT stack a second timer
    h._eyevuAutoStart();
    expect(timers.armed.length).toBe(1);
    await timers.fns[0](); // fire one tick
    await new Promise((r) => setImmediate(r)); // let _eyevuAutoTick promise settle
    const frame = sent.find((s) => s.url.includes("/api/send/TOK1"));
    expect(frame).toBeTruthy();
    const body = JSON.parse(frame.opts.body);
    const inner = JSON.parse(body.text);
    expect(inner.type).toBe("eyevu_frame");
    expect(inner.auto).toBe(true); // auto marker — phone shows （自動）
    expect(inner.url).toBe("https://relay.yoyai.io/img/TOK/ID1");
    // done → disarm
    h._eyevuAutoStop();
    expect(timers.cleared).toContain("T1");
    expect(h._eyevuAutoTimer).toBeNull();
  });

  test("A2 no sessions → tick self-disarms, nothing sent", async () => {
    const { h, sent, timers } = wire({ noSessions: true });
    h._eyevuAutoStart();
    await timers.fns[0]();
    await new Promise((r) => setImmediate(r));
    expect(timers.cleared).toContain("T1"); // self-disarmed
    expect(sent.filter((s) => s.url.includes("/api/send/")).length).toBe(0);
  });

  test("A3 three consecutive all-fail rounds → disarm + honest auto eyevu_error", async () => {
    const { h, sent, timers } = wire({ uploadFail: true });
    h._eyevuAutoStart();
    for (let i = 0; i < 3; i++) {
      await timers.fns[0]();
      await new Promise((r) => setImmediate(r));
    }
    // each failed round posted an honest auto eyevu_error
    const errs = sent
      .filter((s) => s.url.includes("/api/send/TOK1"))
      .map((s) => JSON.parse(JSON.parse(s.opts.body).text));
    expect(errs.length).toBe(3);
    expect(errs.every((e) => e.type === "eyevu_error" && e.auto === true && e.stage === "upload")).toBe(true);
    expect(h._eyevuAutoTimer).toBeNull(); // disarmed after 3rd
    expect(timers.cleared).toContain("T1");
  });

  test("A4 one ok round resets the fail counter; 2 fails + 1 ok + 3 fails → still armed until 3-in-a-row", async () => {
    let fail = false;
    const { h, timers } = wire({
      capture: async () =>
        fail
          ? { success: false, error: "screencapture dead" }
          : { success: true, path: makePng(), bytes: 2048, width: 100, height: 100 },
    });
    h._eyevuAutoStart();
    fail = true;
    await timers.fns[0]();
    await new Promise((r) => setImmediate(r));
    fail = true;
    await timers.fns[0]();
    await new Promise((r) => setImmediate(r));
    expect(h._eyevuAutoFails).toBe(2);
    fail = false;
    await timers.fns[0]();
    await new Promise((r) => setImmediate(r));
    expect(h._eyevuAutoFails).toBe(0); // reset by success
    expect(h._eyevuAutoTimer).toBeTruthy(); // still armed — not 3-in-a-row
  });

  test("A5 busy guard: overlapping tick skipped", async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    const { h, sent, timers } = wire({
      capture: async () => {
        await gate;
        return { success: true, path: makePng(), bytes: 2048, width: 1, height: 1 };
      },
    });
    h._eyevuAutoStart();
    const p1 = timers.fns[0](); // in-flight, blocked at gate
    const before = sent.length;
    await timers.fns[0](); // second tick — must skip (busy)
    await new Promise((r) => setImmediate(r));
    expect(sent.length).toBe(before); // no new work started
    release();
    await p1;
  });

  test("A6 sendStreamChunk decorator: isFirst arms, done/reset disarms, args pass through", async () => {
    // build handler WITH a sendStreamChunk prototype method (like yoy-link.js)
    const { applyYoyLinkEyevueMethods } = require(MIXIN);
    const timers = { armed: [], cleared: [], fns: [] };
    const calls = [];
    class H2 {
      constructor() {
        this.deviceSessions = new Map();
      }
    }
    H2.prototype._handleDeviceMessage = function () {};
    H2.prototype.sendStreamChunk = function (text, opts) {
      calls.push([text, opts]);
      return "orig-ret";
    };
    applyYoyLinkEyevueMethods(H2, {
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ url: "u" }) }),
      FormData: class {
        append() {}
      },
      Blob: class {},
      setInterval: (fn, ms) => {
        timers.fns.push(fn);
        timers.armed.push(ms);
        return "T1";
      },
      clearInterval: (id) => {
        timers.cleared.push(id);
      },
    });
    const h = new H2();
    const ret = h.sendStreamChunk("hello", { streamId: "s1", isFirst: true });
    expect(ret).toBe("orig-ret"); // pass-through return
    expect(calls[0]).toEqual(["hello", { streamId: "s1", isFirst: true }]); // untouched args
    expect(timers.armed.length).toBe(1); // armed
    h.sendStreamChunk(null, { streamId: "s1", done: true });
    expect(timers.cleared).toContain("T1"); // disarmed
    h.sendStreamChunk("x", { streamId: "s2", isFirst: true });
    h.sendStreamChunk("", { streamId: "s2", reset: true });
    expect(timers.cleared.length).toBeGreaterThanOrEqual(2); // reset also disarms
  });
});

describe("[W308-u2] B. phone-side source assertions", () => {
  test("B1 eyevu_frame bubble labels （自動） when msg.auto", () => {
    const src = chatJs();
    expect(src).toContain("msg.auto ? '（自動）' : ''");
    expect(src).toContain("eyevu_frame");
  });

  test("B2 manual 👁 handler untouched (unit-1 regression)", () => {
    // [V7.5 2026-11-09] Boss retired eye-view (share-screen unnecessary) — the
    // toolbar button is intentionally GONE from index.html. This pin now guards
    // the retirement itself: no silent resurrection without a fresh decision.
    // Receiver side keeps eyevu_error so a late frame still surfaces honestly.
    const html = fs.readFileSync(
      path.join(ROOT, "deploy", "chat-web", "index.html"),
      "utf8",
    );
    expect(html).not.toContain("tb-eye"); // retired — resurrection needs a decision
    expect(html).toContain("eye-view removed"); // retirement documented in-place
    expect(chatJs()).toContain("eyevu_error"); // honest-error handler still present
  });
});

describe("[W308-u2] C. regression", () => {
  test('C1 unit-1 chain intact in mixin (capture → W304 FormData field "file" → frame)', () => {
    const src = mixinSrc();
    expect(src).toContain('form.append("file"'); // W304 Fix1 field name
    expect(src).toContain("eyevu_frame");
    expect(src).toContain("captureWithScreencapture");
  });

  test("C2 W304-W307 markers intact", () => {
    const s = yoyLinkSrc();
    expect(s).toContain("output-delivery-registry.js"); // W306
    expect(s).toContain("applyYoyLinkRegistrationGate"); // W297/W307 wiring
    expect(s).toContain("applyYoyLinkEyevueMethods"); // W308 wiring (unit-1)
    expect(s.indexOf("applyYoyLinkRemoteControlMethods")).toBeLessThan(s.indexOf("applyYoyLinkEyevueMethods")); // W292 before W308
  });

  test("C3 node --check both edited files", () => {
    const { execFileSync } = require("child_process");
    for (const f of [MIXIN, path.join(ROOT, "deploy", "chat-web", "chat.js")]) {
      execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }); // throws on syntax error
    }
  });
});
