/**
 * w220-expired-invite-recovery.test.js — W220 / mission m-chatlink-rnd-20261024 / P9-2
 *
 * THE DEFECT THIS PINS (measured, not theorised)
 * ----------------------------------------------
 * An expired persisted invite dead-ended the phone. Measured with real Chrome +
 * iPhone UA against the real deploy/chat-web bytes
 * (scripts/chat-link-rig/p9b-expired-gate-probe.js, evidence/W220/):
 *
 *   arm A  persisted invite, exp in the past, never registered, clean ?room= URL
 *          -> gate visible, #cg-active hidden, #cg-expired visible, ws attempts 0
 *   arm B  same, then tap the ONLY button the expired screen offered
 *          -> navs still 1, ws attempts still 0, no toast, screen unchanged
 *   arm C  control, live invite + tap Connect -> ws attempts 1 (instrument valid)
 *
 * Root cause: the expired branch of _startExpiryCountdown() cleared the invite,
 * showed #cg-expired and RETURNED. connect() was never reached, so `ws` stayed
 * null; __yoyRequestNewInvite() only sends when ws.readyState === OPEN, and the
 * screen's only button opened a CAMERA SCANNER. Nothing could ever ask the
 * desktop for a new code — "scan -> no follow-up", permanently.
 *
 * WHAT THESE TESTS ASSERT
 *   1. Behavioural: the extracted repair helpers dial exactly once, then poll
 *      without re-dialling, and send `request_new_invite` exactly once when the
 *      socket reaches OPEN.
 *   2. Behavioural: with no token there is no dial (no socket, no crash).
 *   3. Structural tripwire: the expired branch actually calls the recovery
 *      helper, and the expired screen offers the action its copy promises — so
 *      the fix cannot be silently reverted.
 *   4. Non-regression: a healthy live invite never reaches this path.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const CHAT_JS = path.resolve(process.cwd(), "deploy/chat-web/chat.js");
const INDEX_HTML = path.resolve(process.cwd(), "deploy/chat-web/index.html");
const src = fs.readFileSync(CHAT_JS, "utf8");
const html = fs.readFileSync(INDEX_HTML, "utf8");

/** Slice the real repair helpers out of the real chat.js. */
function repairBlock() {
  const start = src.indexOf("let _repairRequested = false;");
  const end = src.indexOf("// ── [FIX 2026-09-21 INSTALL-BANNER]");
  if (start < 0 || end < 0 || end < start) {
    throw new Error("W220 repair anchors not found in chat.js");
  }
  return src.slice(start, end);
}

/**
 * Executes the REAL helper code against explicit fakes. setTimeout is queued so
 * the test drives the poll loop deterministically instead of sleeping.
 */
function harness({ token = "ROOMTOKEN", wsReadyState = 0 } = {}) {
  const timers = [];
  const sent = [];
  const toasts = [];
  let connectCalls = 0;

  const ws = {
    readyState: wsReadyState,
    send: (d) => sent.push(d),
  };
  // Mirrors the browser: OPEN === 1.
  const WebSocket = { OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3 };

  const factory = new Function(
    "ws",
    "WebSocket",
    "connect",
    "token",
    "showToastChat",
    "setTimeout",
    repairBlock() +
      "\nreturn { _requestNewInviteWhenReady, _recoverFromExpiredInvite, state: () => _repairRequested };",
  );

  const api = factory(
    ws,
    WebSocket,
    () => {
      connectCalls++;
    },
    token,
    (m) => toasts.push(m),
    (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
  );

  /** Run every queued timer once (FIFO), like the event loop would. */
  const flush = (rounds = 1) => {
    for (let r = 0; r < rounds; r++) {
      const batch = timers.splice(0, timers.length);
      batch.forEach((t) => t.fn());
    }
  };

  return { api, ws, sent, toasts, timers, flush, connectCalls: () => connectCalls };
}

describe("W220 — expired invite must recover instead of dead-ending", () => {
  it("dials exactly once, then polls without dialling again", () => {
    const h = harness({ wsReadyState: 0 });
    h.api._recoverFromExpiredInvite();
    expect(h.connectCalls()).toBe(1);
    expect(h.sent).toHaveLength(0); // socket not OPEN yet: nothing to send
    expect(h.timers.length).toBe(1); // one retry queued

    h.flush(3); // three more attempts while still CONNECTING
    expect(h.connectCalls()).toBe(1); // never re-dials
    expect(h.sent).toHaveLength(0);
  });

  it("sends request_new_invite exactly once when the socket opens", () => {
    const h = harness({ wsReadyState: 0 });
    h.api._recoverFromExpiredInvite();
    h.ws.readyState = 1; // OPEN
    h.flush(2);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContain("request_new_invite");
    expect(h.toasts.join(" ")).toContain("Invite expired");

    // Idempotent: the auto-repair must not spam the desktop on every poll.
    h.flush(5);
    expect(h.sent).toHaveLength(1);
    h.api._recoverFromExpiredInvite();
    expect(h.sent).toHaveLength(1);
  });

  it("sends immediately when the socket is already OPEN", () => {
    const h = harness({ wsReadyState: 1 });
    h.api._recoverFromExpiredInvite();
    expect(h.sent).toHaveLength(1);
    expect(h.connectCalls()).toBe(0); // no need to dial a live socket
  });

  it("does not dial when there is no room token (nothing to dial with)", () => {
    const h = harness({ token: null, wsReadyState: 0 });
    h.api._recoverFromExpiredInvite();
    expect(h.connectCalls()).toBe(0);
    expect(h.sent).toHaveLength(0);
  });

  it("gives up after ~20 polls instead of retrying forever", () => {
    const h = harness({ wsReadyState: 0 });
    h.api._recoverFromExpiredInvite();
    h.flush(40);
    expect(h.timers.length).toBe(0); // loop terminated
    expect(h.connectCalls()).toBe(1);
  });
});

describe("W220 — the dead end cannot be reintroduced silently", () => {
  it("the expired branch of the countdown calls the recovery helper", () => {
    const expiredBranch = src.slice(
      src.indexOf("// Truly new device with expired invite"),
      src.indexOf("// ── Active: show countdown ──"),
    );
    expect(expiredBranch).toContain("_recoverFromExpiredInvite()");
  });

  it("the expired screen offers the action its own copy promises", () => {
    const block = html.slice(
      html.indexOf('id="cg-expired"'),
      html.indexOf("</div>\n  </div>", html.indexOf('id="cg-expired"')),
    );
    expect(block).toContain("__yoyRequestNewInvite");
    expect(block).toContain("Request New QR Code");
  });

  it("a live invite still takes the normal gate path (no repair, no dial)", () => {
    // The repair is only reachable from the remaining <= 0 branch. Assert the
    // helper is NOT called from the active-countdown half of the tick.
    const activeHalf = src.slice(
      src.indexOf("// ── Active: show countdown ──"),
      src.indexOf("function _showConnectionGate"),
    );
    expect(activeHalf).not.toContain("_recoverFromExpiredInvite");
  });
});
