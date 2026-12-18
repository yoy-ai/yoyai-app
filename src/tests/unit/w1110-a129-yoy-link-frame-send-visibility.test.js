/**
 * W1110-A129 — YOY Link frame-send visibility pin.
 *
 * Before this fix, both per-session broadcast loops in the registration gate
 * swallowed a failed `ws.send()` with an empty catch:
 *
 *   sendTyping()      — try { session.ws.send(frame); } catch (_e) { /* ignore *\/ }
 *   _flushStreamBuf() — try { session.ws.send(payload); } catch (_e) { /* ignore *\/ }
 *
 * A registered room whose socket is half-dead (send() throws while
 * readyState === 1 — killed phone tab, iOS background suspension, mobile-data
 * NAT rebind) therefore went deaf with ZERO signal: the phone froze
 * mid-sentence on the streamed answer and the desktop saw nothing. The two
 * failures were indistinguishable from "no frames were due".
 *
 * The fix keeps the non-fatal contract (delivery visibility must never break
 * the broadcast it observes) but makes the degradation machine-readable:
 * `this._linkFrameSendFailures` counters + one warn per room per episode.
 */
const fs = require("fs");
const path = require("path");
const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");
const logger = require("../../runtime/logger");

const GATE = path.join(__dirname, "..", "..", "chatroom", "yoy-link-registration-gate.js");

describe("W1110-A129 — frame send failures are visible, delivery still non-fatal", () => {
  let warnings;
  let origWarn;

  beforeEach(() => {
    warnings = [];
    origWarn = logger.warn;
    logger.warn = (...args) => warnings.push(args.join(" "));
    // The warn-once budget and the (kind:room:code) dedupe set are module-closure
    // state — one ledger PER apply(). Re-applying per case gives every case a clean
    // episode; without it an earlier case's warning suppresses a later case's first
    // line (proved directly: each case passes in isolation, only the shared run
    // failed). Assertions are untouched — one warn per episode is still pinned.
    delete require.cache[require.resolve(GATE)];
    require(GATE).applyYoyLinkRegistrationGate(YOYLinkHandler, { logger });
  });

  afterEach(() => {
    logger.warn = origWarn;
  });

  const makeHandler = () => {
    const handler = new YOYLinkHandler();
    handler.relay = { topicManager: {}, getTopicsList: () => [], _activeTopicId: "home" };
    handler.registeredDevices = [{ token: "tok-live", inviteCode: "inv-live" }];
    return handler;
  };

  const sessionThat = (send) => ({ phonesOnline: 1, ws: { readyState: 1, send } });

  it("A129-1: a throwing send() no longer vanishes — counter + one warn, no throw", () => {
    const handler = makeHandler();
    handler.deviceSessions.set(
      "tok-live",
      sessionThat(() => {
        throw new Error("socket hang up");
      }),
    );

    expect(() => handler.sendTyping()).not.toThrow();

    const stats = handler._linkFrameSendFailures;
    expect(stats).toBeTruthy();
    expect(stats.typing).toBe(1);
    expect(stats.stream).toBe(0);
    expect(stats.rooms).toBe(1);
    expect(stats.lastRoom).toBe("tok-li"); // shortTok = first 6 chars
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("typing frame send FAILED");
    expect(warnings[0]).toContain("readyState=1");
  });

  it("A129-2: same room failing again increments the rate but does NOT re-warn (no log storm)", () => {
    const handler = makeHandler();
    let attempts = 0;
    handler.deviceSessions.set(
      "tok-live",
      sessionThat(() => {
        attempts++;
        throw new Error("still dead");
      }),
    );

    handler.sendTyping();
    handler.sendTyping();
    handler.sendTyping();

    expect(attempts).toBe(3); // every frame was still attempted — no short-circuit
    expect(handler._linkFrameSendFailures.typing).toBe(3);
    expect(handler._linkFrameSendFailures.rooms).toBe(1); // one room, one episode
    expect(warnings.length).toBe(1);
  });

  it("A129-3: recovery clears the episode flag so a LATER failure reports again", () => {
    const handler = makeHandler();
    let healthy = false;
    const session = sessionThat(() => {
      if (!healthy) throw new Error("dead");
    });
    handler.deviceSessions.set("tok-live", session);

    handler.sendTyping(); // fails → warn #1, flag set
    expect(session._frameSendFailed).toBe(true);

    healthy = true;
    handler.sendTyping(); // succeeds → flag cleared
    expect(session._frameSendFailed).toBe(false);

    healthy = false;
    handler.sendTyping(); // fails again → warn #2 (a new episode)
    expect(handler._linkFrameSendFailures.typing).toBe(2);
    expect(warnings.length).toBe(2);
  });

  it("A129-4: stream chunks are counted separately and returned as an int", () => {
    const handler = makeHandler();
    handler.deviceSessions.set(
      "tok-live",
      sessionThat(() => {
        throw new Error("dead mid-answer");
      }),
    );
    handler._streamBuf = "partial answer token by token";

    const failed = handler._flushStreamBuf({ done: false });

    expect(failed).toBe(1);
    expect(handler._linkFrameSendFailures.stream).toBe(1);
    expect(handler._linkFrameSendFailures.typing).toBe(0);
    expect(warnings[0]).toContain("stream frame send FAILED");
  });

  it("A129-5: an UNREGISTERED room is still never sent to (W298 anti-regression)", () => {
    const handler = makeHandler();
    let attempts = 0;
    handler.deviceSessions.set(
      "leaked-invite-room",
      sessionThat(() => {
        attempts++;
        throw new Error("must not be called");
      }),
    );

    handler.sendTyping();
    handler._streamBuf = "secret";
    handler._flushStreamBuf({ done: true });

    expect(attempts).toBe(0);
    expect(handler._linkFrameSendFailures).toBeUndefined();
    expect(warnings.length).toBe(0);
  });

  it("A129-6: helper is safe on a half-built session / no ws (never throws)", () => {
    const handler = makeHandler();
    expect(() => handler._noteFrameSendFailure("stream", "tok-x", {})).not.toThrow();
    expect(() => handler._noteFrameSendFailure("stream", undefined, undefined)).not.toThrow();
    expect(handler._linkFrameSendFailures.stream).toBe(2);
    expect(handler._linkFrameSendFailures.lastRoom).toBe(""); // shortTok(undefined) → ""
  });

  it("A129-7: healthy registered room keeps receiving — zero warnings, flag stays false", () => {
    const handler = makeHandler();
    const sent = [];
    handler.deviceSessions.set(
      "tok-live",
      sessionThat((b) => sent.push(b)),
    );

    handler.sendTyping();
    handler._streamBuf = "answer";
    handler._flushStreamBuf({ done: true });

    expect(sent.length).toBe(2);
    expect(warnings.length).toBe(0);
    expect(handler._linkFrameSendFailures).toBeUndefined();
  });

  it("A129-8: anti-regression — no empty catch body left in this file", () => {
    const src = fs.readFileSync(GATE, "utf8");
    // Exact empty-body forms only (never bare-word counts — knife lesson).
    expect(src).not.toMatch(/catch\s*\(_e\)\s*\{\s*\/\* ignore \*\/\s*\}/);
    expect(src).not.toMatch(/catch\s*\(\w+\)\s*\{\s*\}/);
    // Both broadcast sites must carry a catch-site visible counter + named site.
    expect(src).toContain("typingSendFailures += 1;");
    expect(src).toContain('this._noteFrameSendFailure("typing", token, session);');
    expect(src).toContain("streamSendFailures += 1;");
    expect(src).toContain('this._noteFrameSendFailure("stream", token, session);');
  });
});
