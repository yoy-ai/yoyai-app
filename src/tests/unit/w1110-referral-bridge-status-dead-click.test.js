import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const panel = require("../../renderer/js/referral-bridge-status.js");

const SRC = path.join(__dirname, "../../renderer/js/referral-bridge-status.js");

/**
 * W1721 — REFERRAL BRIDGE STATUS: the last dead click.
 *
 * THE DEFECT THIS SUITE PINS
 * --------------------------
 * The panel's own HARD RULE 3 says "NO DEAD CLICKS — every click resolves to a
 * spoken outcome". retry() broke it in three places, all invisible:
 *
 *   1. bridge absent  -> returned `{ok:false, view:null}` and wrote NOTHING.
 *      Button kept reading "立即重試", message line unchanged: a click that
 *      answered silence. On the money path that reads as "my award is lost".
 *   2. drain RESOLVED with success:false and queued:0 -> neither branch matched,
 *      so again not one word was spoken. This is the single most important case
 *      to say out loud ("the drain failed and nothing is waiting").
 *   3. any DOM touch failing (panel detached) hit an EMPTY catch: the failure
 *      that caused the silence was itself silenced.
 *
 * Fix shape: one `speak()` chokepoint every terminating branch must pass
 * through, plus a bounded `noteDegraded()` trail (warn once per key, count
 * every time) so a detached panel can never be silent again.
 */

// DOM double: single owner is src/tests/helpers/dom-double.js. This file used
// to carry its own 55-line copy — one of 13 hand-duplicated copies (9 drifted).
const { makeDoc } = require("../helpers/dom-double.js");

const payload = (queued) => ({
  success: true,
  status: { reported: 1, applied: 0, queued, cloudEnabled: false },
  last: null,
});

/** Render once so the panel nodes exist, then hand back the doc. */
function mount(payloadObj, opts) {
  const doc = makeDoc();
  panel.renderBridgeStatus(doc, payloadObj || payload(1), opts || {});
  return doc;
}

function msgText(doc) {
  const n = doc.getElementById("yoy-ref-msg");
  return n ? n.textContent : null;
}
function btnText(doc) {
  const n = doc.getElementById("yoy-ref-retry");
  return n ? n.textContent : null;
}

let warnCalls;
beforeEach(() => {
  panel.resetDegraded();
  delete globalThis.YOY;
  warnCalls = [];
  globalThis.console = globalThis.console || {};
});

afterEach(() => {
  delete globalThis.YOY;
  panel.resetDegraded();
});

describe("W1721 — retry() never resolves into silence", () => {
  it("pins the structure: no EMPTY catch survives in this file", () => {
    const src = fs.readFileSync(SRC, "utf8");
    // An EMPTY catch is `catch (...) { }` / `{ /* comment */ }` and nothing else.
    const empty = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?\}/g;
    const hits = src.match(empty) || [];
    expect(hits).toEqual([]);
    // And the chokepoint + trail must actually be exported (not dead code).
    for (const fn of ["speak", "resetRetryLabel", "degradedSnapshot", "resetDegraded"]) {
      expect(typeof panel[fn]).toBe("function");
    }
  });

  it("bridge ABSENT: speaks retryFail and restores the button (was: silence)", async () => {
    const doc = mount(payload(1));
    delete globalThis.YOY; // preload stale / gate not built
    const before = msgText(doc);

    const res = await panel.retry(doc);

    expect(res.ok).toBe(false);
    expect(res.spoken).toBe(panel.COPY.retryFail);
    expect(msgText(doc)).toBe(panel.COPY.retryFail);
    expect(msgText(doc)).not.toBe(before);
    expect(btnText(doc)).toBe(panel.COPY.retry);
    expect(panel.degradedSnapshot()["drain-bridge-missing"].count).toBe(1);
  });

  it("drain RESOLVES success:false with queued 0 → retryFail (was: silence)", async () => {
    globalThis.YOY = {
      getReferralBridgeStatus: async () => payload(0),
      drainReferralBridge: async () => ({ success: false }),
    };
    const doc = mount(payload(1));

    const res = await panel.retry(doc);

    expect(res.ok).toBe(false);
    expect(res.spoken).toBe(panel.COPY.retryFail);
    expect(msgText(doc)).toBe(panel.COPY.retryFail);
    expect(btnText(doc)).toBe(panel.COPY.retry);
  });

  it("drain succeeds and the queue empties → retryDone", async () => {
    globalThis.YOY = {
      getReferralBridgeStatus: async () => payload(0),
      drainReferralBridge: async () => ({ success: true, drain: { drained: 2 } }),
    };
    const doc = mount(payload(1));

    const res = await panel.retry(doc);

    expect(res.ok).toBe(true);
    expect(res.drained).toBe(2);
    expect(res.spoken).toBe(panel.COPY.retryDone);
    expect(msgText(doc)).toBe(panel.COPY.retryDone);
  });

  it("drain succeeds but awards stay queued → retryQueued (cloud still offline)", async () => {
    globalThis.YOY = {
      getReferralBridgeStatus: async () => payload(3),
      drainReferralBridge: async () => ({ success: true, drain: { drained: 0 } }),
    };
    const doc = mount(payload(3));

    const res = await panel.retry(doc);

    expect(res.spoken).toBe(panel.COPY.retryQueued);
    expect(msgText(doc)).toBe(panel.COPY.retryQueued);
  });

  it("drain THROWS: still speaks retryFail and records the cause", async () => {
    globalThis.YOY = {
      getReferralBridgeStatus: async () => payload(1),
      drainReferralBridge: async () => {
        throw new Error("ipc gone");
      },
    };
    const doc = mount(payload(1));

    const res = await panel.retry(doc);

    expect(res.ok).toBe(false);
    expect(res.spoken).toBe(panel.COPY.retryFail);
    expect(msgText(doc)).toBe(panel.COPY.retryFail);
    const trail = panel.degradedSnapshot();
    expect(trail.drain.count).toBe(1);
    expect(trail.drain.lastReason).toBe("ipc gone");
  });

  it("bounded diagnostics: warned ONCE, counted EVERY time", async () => {
    const doc = mount(payload(1));
    delete globalThis.YOY;

    const realWarn = console.warn;
    const seen = [];
    console.warn = (...args) => {
      seen.push(args.join(" "));
    };
    try {
      await panel.retry(doc);
      await panel.retry(doc);
      await panel.retry(doc);
    } finally {
      console.warn = realWarn;
    }

    expect(seen.length).toBe(1); // one line — a broken panel cannot flood the log
    expect(seen[0]).toContain("drain-bridge-missing");
    expect(panel.degradedSnapshot()["drain-bridge-missing"].count).toBe(3); // but no failure is forgotten
  });

  it("a detached panel (no msg node) degrades loudly instead of silently", async () => {
    const emptyDoc = makeDoc(); // never rendered -> no nodes at all
    delete globalThis.YOY;

    const spoke = panel.speak(emptyDoc, panel.COPY.retryFail);

    expect(spoke).toBe(false);
    expect(panel.degradedSnapshot()["msg-node-missing"].count).toBe(1);
  });

  it("retry button with NO handler is hidden, not left as a live-looking no-op", () => {
    const doc = makeDoc();
    panel.renderBridgeStatus(doc, payload(1), {}); // no onRetry supplied
    const btn = doc.getElementById("yoy-ref-retry");

    expect(btn.textContent).toBe(panel.COPY.retry);
    expect(() => btn.onclick()).not.toThrow();
    expect(btn.style.display).toBe("none");
    expect(panel.degradedSnapshot()["on-retry-missing"].count).toBe(1);
  });

  it("a throwing click handler speaks a real outcome (was: vanished)", () => {
    const doc = makeDoc();
    panel.renderBridgeStatus(doc, payload(1), {
      onRetry: () => {
        throw new Error("handler exploded");
      },
    });
    const btn = doc.getElementById("yoy-ref-retry");

    expect(() => btn.onclick()).not.toThrow();
    expect(msgText(doc)).toBe(panel.COPY.retryFail);
    expect(btnText(doc)).toBe(panel.COPY.retry);
    expect(panel.degradedSnapshot()["on-retry"].count).toBe(1);
  });
});
