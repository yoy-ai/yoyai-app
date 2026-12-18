/**
 * [W308-u3] STALL PUSH — YOY 卡住自動推錯誤畫面
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W308 unit 3
 * Signal under test: while auto-push is armed, every data chunk refreshes a
 * heartbeat; armed but silent > 45s = stalled → the next tick escalates ONE
 * stall:true screenshot per room (the frozen desktop = the 錯誤畫面), never
 * repeating within an episode; a recovered chunk re-arms detection; stall
 * never feeds the 3-fail capture disarm (stall ≠ capture-chain failure).
 *
 * A. Desktop mixin pure logic (stub clock, stub capture/fetch)
 * B. Phone-side source assertions (⏱ 卡住 badge in chat.js)
 * C. Regression (W304-W308-u2 markers + node --check)
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const MIXIN = path.join(ROOT, "src", "chatroom", "yoy-link-eyevue-methods.js");
const mixinSrc = () => fs.readFileSync(MIXIN, "utf8");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");
const yoyLinkSrc = () => fs.readFileSync(path.join(ROOT, "src", "chatroom", "yoy-link.js"), "utf8");

// -- stub clock: the mixin reads Date.now() natively, so we drive real elapsed
// time with injected SHORT thresholds (stallSilenceMs) — the same pattern
// W308-u2 used with injected intervals. The threshold lives in exactly one
// place (SILENCE_MS); every wall-clock wait goes through `advance`, so no test
// can carry its own private magic number for "long enough to be stalled". --
const SILENCE_MS = 100; // injected stallSilenceMs — single source for all waits
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const advance = (ms) => sleep(ms); // one owner for letting wall-clock time pass
const pastSilence = () => advance(SILENCE_MS + 100); // definitely stalled
const stillFresh = () => advance(Math.floor(SILENCE_MS / 3)); // definitely not stalled

function makePng() {
  const mk = fs.mkdtempSync(path.join(require("os").tmpdir(), "w308u3-"));
  const p = path.join(mk, "shot.png");
  fs.writeFileSync(p, Buffer.alloc(2048, 7));
  return p;
}

function wire(overrides = {}) {
  const { applyYoyLinkEyevueMethods } = require(MIXIN);
  const sent = [];
  const timers = { fns: [], armed: [], cleared: [] };
  class H {
    constructor() {
      this.deviceSessions = new Map([["TOK1", {}]]);
      if (overrides.noSessions) this.deviceSessions = new Map();
    }
    sendStreamChunk(text, opts) {
      return "orig-ret";
    } // pre-decorator shape
  }
  H.prototype._handleDeviceMessage = function () {
    this.origCalled = true;
  }; // mixin requires it
  applyYoyLinkEyevueMethods(H, {
    fetch: async (url, opts) => {
      sent.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: "x", url: "https://relay.yoyai.io/img/TOK/ID" + sent.length }),
      };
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
    tmpDir: () => "/tmp/w308u3-test",
    capture: async () => ({ success: true, path: makePng(), bytes: 2048, width: 3420, height: 2214 }),
    setInterval: (fn, ms) => {
      timers.fns.push(fn);
      timers.armed.push(ms);
      return `T${timers.armed.length}`;
    },
    clearInterval: (id) => {
      timers.cleared.push(id);
    },
    stallSilenceMs: overrides.stallSilenceMs ?? SILENCE_MS, // short for tests
    autoIntervalMs: overrides.autoIntervalMs ?? 50,
    ...overrides.deps,
  });
  const h = new H();
  return { h, sent, timers };
}

const frames = (sent) =>
  sent
    .filter((s) => s.url.includes("/api/send/TOK"))
    .map((s) => JSON.parse(JSON.parse(s.opts.body).text))
    .filter((p) => p.type === "eyevu_frame");

describe("[W308-u3] A. desktop mixin stall logic", () => {
  test("A1 armed + silent past threshold → exactly ONE stall:true frame per room per episode", async () => {
    const { h, sent } = wire();
    h.sendStreamChunk("first", { streamId: "s1", isFirst: true }); // arm + first heartbeat
    await pastSilence(); // > stallSilenceMs, > autoIntervalMs
    await h._eyevuAutoTick(); // tick 1: silent → escalate
    await h._eyevuAutoTick(); // tick 2: still silent → must NOT re-escalate
    const fr = frames(sent);
    expect(fr.length).toBe(2);
    expect(fr[0].stall).toBe(true); // escalated frame
    expect(fr[0].silentMs).toBeGreaterThanOrEqual(100); // honest silence duration
    expect(fr[1].stall).toBeUndefined(); // one shot per episode — no hammering
  });

  test("A2 healthy streaming → normal auto frames, stall never triggers", async () => {
    const { h, sent } = wire();
    h.sendStreamChunk("a", { streamId: "s1", isFirst: true });
    await stillFresh(); // keep heartbeat fresh (< stallSilenceMs)
    h.sendStreamChunk("b", { streamId: "s1" });
    await h._eyevuAutoTick();
    const fr = frames(sent);
    expect(fr.length).toBe(1);
    expect(fr[0].stall).toBeUndefined(); // busy task — no false 卡住
    expect(fr[0].auto).toBe(true); // still the normal auto frame
  });

  test("A3 recovery: new chunk after stall re-arms detection (second episode fires again)", async () => {
    const { h, sent } = wire();
    h.sendStreamChunk("first", { streamId: "s1", isFirst: true });
    await pastSilence();
    await h._eyevuAutoTick(); // episode 1 escalate
    h.sendStreamChunk("back", { streamId: "s1" }); // YOY spoke → recovered + re-arm
    await pastSilence(); // silent again → episode 2
    await h._eyevuAutoTick();
    const fr = frames(sent);
    expect(fr.length).toBe(2);
    expect(fr[0].stall).toBe(true); // episode 1
    expect(fr[1].stall).toBe(true); // episode 2 — detection re-armed by recovery
  });

  test("A4 stall NEVER feeds the 3-fail capture disarm (stall ≠ capture failure)", async () => {
    const { h, sent, timers } = wire();
    h.sendStreamChunk("first", { streamId: "s1", isFirst: true });
    await pastSilence(); // stalled for 4 ticks — captures SUCCEED (upload ok)
    await h._eyevuAutoTick();
    await h._eyevuAutoTick();
    await h._eyevuAutoTick();
    await h._eyevuAutoTick(); // 4 stalled-but-successful rounds
    expect(timers.cleared.length).toBe(0); // disarm never fired — chain is healthy
    expect(h._eyevuAutoFails || 0).toBe(0); // fail counter untouched by stall
    expect(frames(sent).length).toBe(4); // timer kept working
  });

  test("A5 decorator pass-through untouched (args + return, never break streaming)", async () => {
    const { h } = wire();
    const calls = [];
    const orig = h.sendStreamChunk; // already decorated by mixin apply
    // wrap to observe the inner-most contract: decorated fn must return orig's value
    h.sendStreamChunk = function (t, o) {
      calls.push([t, o]);
      return orig.call(this, t, o);
    };
    const ret = h.sendStreamChunk("hello", { streamId: "s9", isFirst: true });
    expect(ret).toBe("orig-ret");
    expect(calls[0]).toEqual(["hello", { streamId: "s9", isFirst: true }]);
    expect(mixinSrc()).toContain("return _origStream.call(this, text, opts);");
  });

  test("A6 heartbeat bookkeeping: data chunk updates ts + clears notified; done leaves state harmless", async () => {
    const { h } = wire();
    expect(h._eyevuLastChunkTs).toBeUndefined(); // no heartbeat before any chunk
    h.sendStreamChunk("x", { streamId: "s1", isFirst: true });
    expect(h._eyevuLastChunkTs).toBeGreaterThan(0);
    expect(h._eyevuStallNotified).toBe(false);
    h._eyevuStallNotified = true;
    h.sendStreamChunk("y", { streamId: "s1" }); // any data chunk resets episode
    expect(h._eyevuStallNotified).toBe(false);
    h.sendStreamChunk(null, { streamId: "s1", done: true }); // done: disarm only
    expect(h._eyevuAutoTimer).toBeFalsy();
  });
});

describe("[W308-u3] B. phone-side source assertions", () => {
  test("B1 stall frame badges ⏱ 卡住 + honest 無輸出 Ns", () => {
    const src = chatJs();
    expect(src).toContain("⏱ YOY 卡住"); // the badge
    expect(src).toContain("msg.silentMs"); // honest silence duration
    expect(src).toContain("if (msg.stall)"); // branch on stall marker
  });

  test("B2 unit-1/u2 render paths untouched (regression)", () => {
    const src = chatJs();
    expect(src).toContain("msg.auto ? '（自動）' : ''"); // u2 auto label still first
    expect(src).toMatch(/msg\.type === 'eyevu_frame' && msg\.url/); // u1 frame handler
    expect(src).toMatch(/onclick=\"openLB\(/); // zoom still wired
  });
});

describe("[W308-u3] C. regression", () => {
  test("C1 W304-W308-u2 markers intact in mixin + yoy-link", () => {
    const m = mixinSrc();
    expect(m).toContain('form.append("file"'); // W304 Fix1 field name
    expect(m).toContain("STALL_SILENCE_MS"); // W308-u3
    expect(m).toContain("_eyevuStallNotified"); // W308-u3 one-shot episode guard
    const y = yoyLinkSrc();
    expect(y).toContain("applyYoyLinkEyevueMethods"); // W308 wiring
  });

  test("C2 node --check both edited files", () => {
    const { execFileSync } = require("child_process");
    for (const f of [MIXIN, path.join(ROOT, "deploy", "chat-web", "chat.js")]) {
      execFileSync("node", ["--check", f], { timeout: 120000, stdio: "pipe" }); // throws on syntax error
    }
  });
});
