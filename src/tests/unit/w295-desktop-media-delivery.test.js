import { createRequire } from "node:module";
import { describe, test, expect, beforeEach, afterEach } from "vitest";

/**
 * W295 / P3 batch — desktop→phone media delivery repairs (2026-11-01).
 *
 * Root cause chain proven in mission evidence:
 *   P3-1  yoy-link send() HTTP→WS fallback stripped `media` → empty text frames
 *         (W275/W278 observed: keys=[type,from,text,timestamp,id], no media) and
 *         silently lost desktop→phone documents.
 *   P3-2  flat 5s HTTP timeout was too short for ~2.7MB inline base64 bodies,
 *         cascading every large attachment into the broken fallback.
 *   P3-3  inline cap 2MB exceeded Cloudflare DO's 1MiB WS frame ceiling — relay
 *         dropped such frames silently; cap tightened to 700KB (~0.93MiB b64).
 *
 * These tests have teeth: they force the HTTP path to fail and assert what the
 * WS fallback actually puts on the wire.
 */
const nodeRequire = createRequire(import.meta.url);
const { YOYLinkHandler } = nodeRequire("../../chatroom/yoy-link.js");

const OPEN = 1; // WebSocket.OPEN

/* TODO(charles): possible REAL Windows divergence or brand-new Mac code — flagged
 * (Ivan/Jason lane). ONE owner for this flag: five inline copies of this same
 * sentence made a single unverified Windows question look like five defects. */
const notWin32 = test.skipIf(process.platform === "win32");

/** Single owner for the pdf inline payload shape the three P3 cases share. */
const pdfDataUri = (b64) => "data:application/pdf;base64," + b64;

function fakeWs() {
  return {
    readyState: OPEN,
    sent: [],
    send(p) {
      this.sent.push(p);
    },
  };
}

/**
 * [P3-155] These fixtures predate W298 (`fcbd6e5d7`, 2026-11-01) and only seeded
 * deviceSessions. W298 gated send() on REGISTRATION (`registeredDevices`), not on
 * the room token — correctly, because the token is what an attacker holding a
 * leaked invite already has. Result: every case below returned false at the gate,
 * never reached the transport, and the five assertions that protect
 * desktop→phone media silently stopped executing (main went red on 2026-11-01
 * 13:32 for exactly this reason). Register the device the way pairing does.
 */
function freshHandlerWithWs(ws) {
  const h = new YOYLinkHandler();
  h._emitToRenderer = () => {}; // no Electron webContents in unit context
  h.registeredDevices.push({
    id: "dev1",
    token: "tok123456",
    inviteCode: "INV1",
    deviceName: "iPhone",
    platform: "ios",
    firstSeen: Date.now(),
    lastSeen: Date.now(),
  });
  h.deviceSessions = new Map([["tok123456", { ws }]]);
  return h;
}

/** Every P3-1 case needs the HTTP path to fail so the WS path is exercised. */
function failHttpFetch() {
  globalThis.fetch = async () => {
    throw new Error("simulated relay outage");
  };
}

/** Single owner for "exactly one frame reached the wire" — three P3-1 cases each
 *  re-spelled the length assertion and then parsed the same index. */
function onlySentFrame(ws) {
  expect(ws.sent.length).toBe(1);
  return JSON.parse(ws.sent[0]);
}

/** Single owner for the P3-1 arrangement — WS stub, registered handler, then a
 *  failing HTTP path, in that order: the fallback is only the code under test
 *  once fetch cannot rescue the send. */
async function sendOverWsFallback(text, media) {
  const ws = fakeWs();
  const h = freshHandlerWithWs(ws);
  failHttpFetch();
  const ok = await h.send(text, media, { targetToken: "tok123456" });
  return { ok, frame: onlySentFrame(ws) };
}

/** Single owner for the AbortSignal.timeout spy both P3-2 cases install. */
function captureTimeoutSpy(origTimeout) {
  const seen = { ms: undefined };
  AbortSignal.timeout = (ms) => {
    seen.ms = ms;
    return origTimeout(ms);
  };
  return seen;
}

const smallMedia = () => ({
  type: "pdf",
  name: "Statement.pdf",
  mime: "application/pdf",
  size: 100,
  data: pdfDataUri(Buffer.from("%PDF-1.4 hello").toString("base64")),
});

/** Single owner of the fetch save/restore both P3 suites need (was duplicated
 *  verbatim in P3-1 and P3-2; a leak here silently poisons the next suite). */
let origFetch;
beforeEach(() => {
  origFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = origFetch;
});

describe("W295 P3-1: HTTP→WS fallback must carry media", () => {
  notWin32("HTTP failure → WS fallback payload contains the media object", async () => {
    const { ok, frame } = await sendOverWsFallback("", smallMedia());
    expect(ok).toBe(true);
    expect(frame.type).toBe("message");
    expect(frame.from).toBe("desktop");
    expect(frame.text).toBe("");
    // THE fix: media survives the fallback
    expect(frame.media).toBeTruthy();
    expect(frame.media.name).toBe("Statement.pdf");
    expect(frame.media.type).toBe("pdf");
  });

  notWin32("text+media message keeps both through the fallback", async () => {
    const { frame } = await sendOverWsFallback("📊 chart.png is ready", {
      type: "image",
      name: "chart.png",
      data: "data:image/png;base64,AAAA",
    });
    expect(frame.text).toBe("📊 chart.png is ready");
    expect(frame.media.name).toBe("chart.png");
  });

  notWin32("oversized inline data degrades to tooLarge chip instead of a dead frame", async () => {
    const big = smallMedia();
    big.data = pdfDataUri("A".repeat(600 * 1024)); // >480KB JSON
    const { ok, frame } = await sendOverWsFallback("", big);
    expect(ok).toBe(true); // the degradation path must still DELIVER the chip
    expect(frame.media).toBeTruthy();
    expect(frame.media.data).toBeUndefined(); // stripped
    expect(frame.media.tooLarge).toBe(true); // phone renders metadata chip
  });
});

describe("W295 P3-2: size-adaptive HTTP timeout", () => {
  let origTimeout;
  beforeEach(() => {
    origTimeout = AbortSignal.timeout;
  });
  afterEach(() => {
    AbortSignal.timeout = origTimeout;
  });

  notWin32("small body keeps the 5s floor", async () => {
    const h = freshHandlerWithWs(fakeWs());
    const seen = captureTimeoutSpy(origTimeout);
    globalThis.fetch = async () => ({ json: async () => ({ sent: 1 }) });

    await h.send("hi", null, { targetToken: "tok123456" });
    expect(seen.ms).toBe(5000);
  });

  notWin32("2MB inline base64 body gets a much longer budget (12ms/KB, cap 30s)", async () => {
    const h = freshHandlerWithWs(fakeWs());
    const seen = captureTimeoutSpy(origTimeout);
    globalThis.fetch = async () => ({ json: async () => ({ sent: 1 }) });

    const big = smallMedia();
    big.data = pdfDataUri("Q".repeat(1536 * 1024)); // ~2MB binary → ~2.7MB b64 JSON
    await h.send("", big, { targetToken: "tok123456" });

    expect(seen.ms).toBeGreaterThan(15000);
    expect(seen.ms).toBeLessThanOrEqual(30000);
  });
});

describe("W295 P3-3: inline cap regression guards", () => {
  test("wiring no longer allows 2MB inline payloads (700KB cap in source)", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../chatroom/relay-yar-delivery-wiring.js", import.meta.url), "utf8");
    expect(src).toContain("700 * 1024");
    expect(src).not.toContain("2 * 1024 * 1024");
  });
});
