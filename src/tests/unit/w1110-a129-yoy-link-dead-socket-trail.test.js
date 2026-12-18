/**
 * AME W1110-A129 (2026-11-10): YOY Link dead-socket delivery trail pins.
 *
 * The silent-catch census (scripts/audit-silent-catch.cjs) flagged TWO empty
 * catches in src/chatroom/yoy-link-registration-gate.js — the realtime typing
 * loop (sendTyping) and the AI-stream loop (_flushStreamBuf):
 *
 *     try { session.ws.send(frame); } catch (_e) { /* ignore *\/ }
 *
 * Both loops gate on `readyState === 1`, but a relay socket can die BETWEEN that
 * check and send() — half-open TCP after a sleep, a relay restart, an RST in
 * flight. The frame is then dropped with ZERO signal: the phone renders a
 * truncated answer or no typing indicator, and "nothing was produced" is
 * indistinguishable from "the frame died in transit", so there was no trail for
 * "why did my phone stop mid-answer?".
 *
 * Contract pinned here (delivery must stay non-fatal):
 *   G1 runtime : a throwing socket never throws out of sendTyping — the loss is
 *                counted on the handler (_sendFailures) and recorded on the
 *                session (_lastSendFailure = {kind, code}).
 *   G2 runtime : the trail is BOUNDED (<=6 lines/process) and deduped — a
 *                broadcast loop over N dead rooms cannot storm the log, while
 *                the counter still records every dropped frame.
 *   G3 runtime : the W298 security gate is untouched — an unregistered room
 *                still receives NOTHING and its socket is never even written to.
 *   G4 runtime : _flushStreamBuf still RESETS the buffer on a dead socket
 *                (settle-once: no rethrow, no duplicated chunk on the next call).
 *   G5 source  : no empty/`/* ignore *\/` catch remains in the file, both drop
 *                sites increment a catch-site-visible counter (auditor's
 *                counter-capture rule), and only err.code / err.name is logged —
 *                never err.message (it carries socket URLs / peer addresses).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const MIXIN_REL = "src/chatroom/yoy-link-registration-gate.js";
const MIXIN_ABS = path.join(REPO, MIXIN_REL);
const src = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

// ── fake transport ─────────────────────────────────────────────────────────
class FakeWs {
  constructor(mode = "ok") {
    this.readyState = 1;
    this.mode = mode;
    this.sent = [];
  }
  send(frame) {
    if (this.mode === "throw") {
      const e = new Error("socket exploded: ws://relay.local:8443/room?token=SECRET");
      e.code = "EPIPE";
      throw e;
    }
    this.sent.push(frame);
  }
}

// ── minimal handler: only what the mixin touches ───────────────────────────
class FakeHandler {
  constructor() {
    this.deviceSessions = new Map();
    this.registeredDevices = [];
    this.pendingInvites = [];
  }
}
FakeHandler.prototype._pushTopicsSnapshot = function () {};
FakeHandler.prototype._handleDeviceMessage = async function () {};
FakeHandler.prototype._closeDeviceSession = function () {};

/** Fresh mixin closure per test so the trail counters/cap never leak across tests. */
function freshMixin() {
  const warns = [];
  const logger = {
    warn: (m) => warns.push(String(m)),
    debug: () => {},
    info: () => {},
    error: () => {},
  };
  delete require.cache[require.resolve(MIXIN_ABS)];
  const { applyYoyLinkRegistrationGate } = require(MIXIN_ABS);
  applyYoyLinkRegistrationGate(FakeHandler, { logger });
  return { handler: new FakeHandler(), warns };
}

function addRoom(handler, token, ws, { registered = true } = {}) {
  handler.deviceSessions.set(token, { ws });
  if (registered) handler.registeredDevices.push({ token });
  return ws;
}

let mixin;
beforeEach(() => {
  mixin = freshMixin();
});

describe("W1110-A129 — YOY Link dead-socket delivery trail", () => {
  it("A129-1: a throwing socket is counted, never thrown out of sendTyping", () => {
    const { handler, warns } = mixin;
    const ws = addRoom(handler, "tok-aaaaaa", new FakeWs("throw"));

    expect(() => handler.sendTyping()).not.toThrow();

    // frame loss is machine-visible on the handler AND on the room
    expect(handler._sendFailures).toBe(1);
    expect(handler.deviceSessions.get("tok-aaaaaa")._lastSendFailure).toMatchObject({
      kind: "typing",
      code: "EPIPE",
    });

    // exactly one line, and it names the consequence rather than the exception
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("frame DROPPED");
    expect(warns[0]).toContain("typing");
    // never err.message — it carries the socket URL / peer address
    expect(warns[0]).not.toContain("exploded");
    expect(warns[0]).not.toContain("relay.local");
    expect(warns[0]).toContain("EPIPE");
  });

  it("A129-2: trail is bounded to 6 lines but the counter records every drop", () => {
    const { handler, warns } = mixin;
    // 10 distinct dead rooms in one broadcast = 10 drops, 1 capped trail
    for (let i = 0; i < 10; i++) {
      addRoom(handler, `tok-${String(i).padStart(6, "0")}`, new FakeWs("throw"));
    }

    expect(() => handler.sendTyping()).not.toThrow();

    expect(handler._sendFailures).toBe(10); // every dropped frame counted
    expect(warns.length).toBeLessThanOrEqual(6); // log storm impossible

    // repeating the SAME rooms adds no new lines (dedupe holds the cap)
    const before = warns.length;
    handler.sendTyping();
    expect(handler._sendFailures).toBe(20);
    expect(warns.length).toBe(before);
  });

  it("A129-3: unregistered rooms still receive nothing (W298 gate intact)", () => {
    const { handler, warns } = mixin;
    const live = new FakeWs("ok");
    const stranger = new FakeWs("ok");
    addRoom(handler, "tok-live00", live);
    addRoom(handler, "tok-evil00", stranger, { registered: false });

    handler.sendTyping();

    expect(live.sent).toHaveLength(1);
    expect(JSON.parse(live.sent[0]).type).toBe("typing");
    expect(stranger.sent).toHaveLength(0); // never written to at all
    expect(handler._sendFailures).toBeUndefined(); // no drop => no counter churn
    expect(warns).toHaveLength(0);
  });

  it("A129-4: a dead socket cannot wedge the stream buffer (settle-once)", () => {
    const { handler } = mixin;
    const ws = addRoom(handler, "tok-stream", new FakeWs("throw"));

    handler._streamBuf = "hello ";
    expect(() => handler._flushStreamBuf({ done: false })).not.toThrow();
    expect(handler._sendFailures).toBe(1);
    expect(ws.sent).toHaveLength(0);
    expect(handler._streamBuf).toBe(""); // buffer released, not replayed

    // a second flush with new text must not replay the dropped chunk
    handler._streamBuf = "world";
    handler._flushStreamBuf({ done: true });
    expect(handler._streamBuf).toBe("");
    expect(handler._sendFailures).toBe(2);
    expect(handler.deviceSessions.get("tok-stream")._lastSendFailure.kind).toBe("stream");
  });

  it("A129-5: no empty catch left, drops counted at the catch site, code-only logging", () => {
    const source = src(MIXIN_REL);

    // the two `/* ignore */` swallow sites are gone
    expect(source).not.toContain("/* ignore */");
    // no empty catch body anywhere in the file
    expect(/catch\s*\([^)]*\)\s*\{\s*\}/.test(source)).toBe(false);

    // counter-capture at BOTH catch sites (auditor rule: identifier, not this.x)
    const typingCatch = source.match(/catch \(err\) \{\s*sendFailures \+= 1;\s*noteSendFailure\([^)]*"typing"/);
    const streamCatch = source.match(/catch \(err\) \{\s*sendFailures \+= 1;\s*noteSendFailure\([^)]*"stream"/);
    expect(typingCatch).not.toBeNull();
    expect(streamCatch).not.toBeNull();

    // telemetry-of-telemetry cannot throw and is counted, not swallowed
    expect(source).toMatch(/catch \(_e\) \{\s*sendTrailFailures \+= 1;/);

    // the trail helper reads code/name only — err.message must never be logged.
    // Comments are stripped first: the doc comment legitimately NAMES the field it
    // forbids, so a raw scan would fail on its own documentation.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    // Scope to the NEW trail helper: this file legitimately logs err.message in the
    // pre-existing _evictUnregisteredRoom debug line, so a whole-file scan would be
    // a false positive about code this lane never touched.
    const helperMatch = code.match(/const noteSendFailure = \(handler[\s\S]*?\n  \};/);
    expect(helperMatch).not.toBeNull();
    const helper = helperMatch[0];
    expect(helper).not.toContain("err.message");
    expect(helper).toContain("err.code || err.name");
    expect(helper).toContain("SEND_TRAIL_MAX_LINES");
  });
});
