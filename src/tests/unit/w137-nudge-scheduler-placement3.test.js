/**
 * W137 — Self-promote placement #3 finally has a clock (Launch Bible §6 / §5).
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * Bible §6 lists four self-promote placements. #1 (the wall), #2 (after a
 * successful task) and #4 (after a referral award) all had a caller. #3 — "3
 * days before the free window ends" — had a renderer that knew how to draw it
 * and a gate that supplied the canonical deadline, but the ONLY things that
 * ever asked were the renderer's one-shot boot pull and a Deep Task completion.
 *
 * So a user who keeps the app open, or who only chats (chatting is free and
 * therefore pushes nothing), crosses into the 3-day window and the deadline
 * passes in silence — which §5 forbids outright.
 *
 * This suite pins:
 *   1. the clock actually pushes, and crosses the window mid-session;
 *   2. it can never throw, block, invent a context, or celebrate a task;
 *   3. it is idempotent (one timer per gate, no spam per tick);
 *   4. it decides NOTHING — no price, no trial length, no "3 days".
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);

const SRC = path.join(__dirname, "../../account/nudge-scheduler.js");
const { attachNudgeScheduler, NUDGE_CHANNEL, DEFAULT_INTERVAL_MS, DAY_MS, daysLeftOf, signatureOf } = require(SRC);

/* The renderer is the ONLY place allowed to decide "expiry". It exports its
 * selector, so we can prove the handoff end-to-end instead of trusting a shape. */
const nudgeUi = require("../../renderer/js/entitlement-nudge.js");

/** A fixed "now" so countdown maths is exact, not flaky. */
const NOW = Date.parse("2026-10-21T08:00:00.000Z");
/** Free window closes 14 days after NOW — the canonical machine-bound clock. */
const WINDOW_END = NOW + 14 * DAY_MS;

function ctxAt(now, extra = {}) {
  return {
    plan: "free",
    freeEndsAt: new Date(WINDOW_END).toISOString(),
    trialEndsAt: null,
    referralAwardedAt: null,
    referralCode: "A7X9",
    tasksCompletedToday: 0,
    justCompletedTask: false,
    unlimited: false,
    now,
    ...extra,
  };
}

function makeGate(provider) {
  const seen = [];
  const gate = {
    seen,
    getNudgeContext(opts = {}) {
      seen.push(opts);
      return provider(opts);
    },
  };
  return gate;
}

function collector() {
  const sent = [];
  const send = (channel, data) => {
    sent.push({ channel, data });
  };
  send.sent = sent;
  return send;
}

/** Advanceable clock so we can cross a day boundary without waiting. */
function clock(start = NOW) {
  const state = { now: start };
  const fn = () => state.now;
  fn.state = state;
  fn.advance = (days) => {
    state.now += days * DAY_MS;
  };
  return fn;
}

let restore = [];
afterEach(() => {
  for (const fn of restore) {
    try {
      fn();
    } catch (_e) {
      /* ignore */
    }
  }
  restore = [];
});

/* ── 1. the hole itself ──────────────────────────────────────────────── */

describe("W137 the clock exists and pushes placement #3's context", () => {
  it("exports the channel the renderer actually listens on", () => {
    expect(NUDGE_CHANNEL).toBe("entitlement-nudge");
    expect(DEFAULT_INTERVAL_MS).toBe(30 * 60 * 1000);
  });

  it("pushes the gate context on attach, so a boot inside the window is told", () => {
    const gate = makeGate(() => ctxAt(NOW));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    expect(h.ok).toBe(true);
    expect(h.attached).toBe(true);
    expect(send.sent.length).toBe(1);
    expect(send.sent[0].channel).toBe(NUDGE_CHANNEL);
    expect(send.sent[0].data.freeEndsAt).toBe(new Date(WINDOW_END).toISOString());

    h.stop();
  });

  it("crosses into the 3-day window mid-session — the exact case that was silent", () => {
    const clk = clock(NOW + 5 * DAY_MS); // day 9 of 14 => 9 days left
    const gate = makeGate(() => ctxAt(clk.state.now));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clk });

    // Day 9: the clock speaks, but the renderer correctly ignores it (>3).
    expect(send.sent.length).toBe(1);
    expect(h.tick().daysLeft).toBe(9);
    expect(nudgeUi.selectPlacement(ctxAt(clk.state.now), clk.state.now)).toBe(null);

    // Three days left: same session, no restart, no task completed — nothing
    // pushed this before W137. The countdown must now surface.
    clk.advance(6);
    const report = h.tick();
    expect(report.pushed).toBe(true);
    expect(report.daysLeft).toBe(3);
    expect(nudgeUi.selectPlacement(ctxAt(clk.state.now), clk.state.now)).toBe("expiry");

    h.stop();
  });

  it("never fakes a requirement: justCompletedTask is ALWAYS false", () => {
    const gate = makeGate(() => ctxAt(NOW, { justCompletedTask: true }));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    // Not taken from context and not passed to the gate — a timer may never
    // manufacture a "well done, you finished a task" banner.
    expect(gate.seen[0].justCompletedTask).toBe(false);
    expect(send.sent[0].data.justCompletedTask).toBe(false);

    h.stop();
  });

  it("passes the gate's own clock through, not Date.now by accident", () => {
    const clk = clock(NOW + DAY_MS);
    const gate = makeGate(() => ctxAt(clk.state.now));
    const h = attachNudgeScheduler(gate, { send: collector(), clock: clk });

    expect(gate.seen[0].now).toBe(NOW + DAY_MS);
    h.stop();
  });
});

/* ── 2. never silent, never lying ────────────────────────────────────── */

describe("W137 fails soft and never invents", () => {
  it("refuses without a gate instead of throwing", () => {
    const r = attachNudgeScheduler(null, { send: () => {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("gate_unavailable");
  });

  it("refuses a gate with no getNudgeContext", () => {
    const r = attachNudgeScheduler({}, { send: () => {} });
    expect(r.reason).toBe("gate_unavailable");
  });

  it("refuses without a sender (meter still works, banner cannot be pushed)", () => {
    const r = attachNudgeScheduler(
      makeGate(() => ctxAt(NOW)),
      {},
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("send_unavailable");
  });

  it("survives a throwing getNudgeContext", () => {
    const gate = makeGate(() => {
      throw new Error("counter exploded");
    });
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    expect(() => h.tick()).not.toThrow();
    const report = h.tick();
    expect(report.pushed).toBe(false);
    expect(report.reason).toBe("context_failed");
    expect(send.sent.length).toBe(0);

    h.stop();
  });

  it("treats a null context as silence, not as a message", () => {
    const gate = makeGate(() => null);
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    const report = h.tick();
    expect(report.reason).toBe("no_context");
    expect(report.pushed).toBe(false);
    expect(send.sent.length).toBe(0);

    h.stop();
  });

  it("survives a dead renderer (send throws) and retries on the next beat", () => {
    const gate = makeGate(() => ctxAt(NOW));
    let dead = true;
    const sent = [];
    const send = (channel, data) => {
      if (dead) throw new Error("window destroyed");
      sent.push({ channel, data });
    };

    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    expect(() => h.tick()).not.toThrow();
    expect(h.tick().reason).toBe("send_failed");
    expect(sent.length).toBe(0);

    // The failed send must NOT be remembered as delivered, or the user would
    // never be told at all.
    dead = false;
    const report = h.tick();
    expect(report.pushed).toBe(true);
    expect(sent.length).toBe(1);

    h.stop();
  });

  it("does not mutate the context object the gate returned", () => {
    const ctx = ctxAt(NOW);
    const gate = makeGate(() => ctx);
    const h = attachNudgeScheduler(gate, { send: collector(), clock: clock() });

    expect(ctx.justCompletedTask).toBe(false);
    expect(Object.keys(ctx)).not.toContain("__pushed");

    h.stop();
  });
});

/* ── 3. one clock, one push per change ──────────────────────────────── */

describe("W137 is idempotent and does not spam", () => {
  it("reuses the existing clock instead of creating a second one", () => {
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(() => ({
      unref() {},
    }));
    restore.push(() => spy.mockRestore());

    const gate = makeGate(() => ctxAt(NOW));
    const send = collector();
    const first = attachNudgeScheduler(gate, { send, clock: clock() });
    const second = attachNudgeScheduler(gate, { send, clock: clock() });

    expect(first.attached).toBe(true);
    expect(second.attached).toBe(false);
    expect(second.reason).toBe("already_attached");
    expect(spy).toHaveBeenCalledTimes(1);
    // The second call hands back the live handle so callers can still stop it.
    expect(second.stop).toBe(first.stop);

    first.stop();
  });

  it("creates exactly one unref'd timer (never keeps the app alive)", () => {
    const unref = vi.fn();
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(() => ({ unref }));
    restore.push(() => spy.mockRestore());

    const h = attachNudgeScheduler(
      makeGate(() => ctxAt(NOW)),
      {
        send: collector(),
        clock: clock(),
        immediate: false,
      },
    );

    expect(spy).toHaveBeenCalledTimes(1);
    expect(unref).toHaveBeenCalledTimes(1);

    h.stop();
  });

  it("uses the default 30-minute heartbeat when none is given", () => {
    const h = attachNudgeScheduler(
      makeGate(() => ctxAt(NOW)),
      {
        send: collector(),
        clock: clock(),
        immediate: false,
      },
    );
    expect(h.intervalMs).toBe(DEFAULT_INTERVAL_MS);
    h.stop();
  });

  it("honours a custom interval and rejects a nonsense one", () => {
    const a = attachNudgeScheduler(
      makeGate(() => ctxAt(NOW)),
      {
        send: collector(),
        clock: clock(),
        intervalMs: 60_000,
        immediate: false,
      },
    );
    expect(a.intervalMs).toBe(60_000);
    a.stop();

    const next = makeGate(() => ctxAt(NOW));
    const b = attachNudgeScheduler(next, {
      send: collector(),
      clock: clock(),
      intervalMs: -5,
      immediate: false,
    });
    expect(b.intervalMs).toBe(DEFAULT_INTERVAL_MS);
    b.stop();
  });

  it("does not push the same answer twice", () => {
    const gate = makeGate(() => ctxAt(NOW));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clock() });

    expect(send.sent.length).toBe(1); // immediate beat
    const second = h.tick();
    expect(second.reason).toBe("unchanged");
    expect(second.pushed).toBe(false);
    expect(send.sent.length).toBe(1);

    h.stop();
  });

  it("skips the immediate beat when asked to", () => {
    const send = collector();
    const h = attachNudgeScheduler(
      makeGate(() => ctxAt(NOW)),
      {
        send,
        clock: clock(),
        immediate: false,
      },
    );
    expect(send.sent.length).toBe(0);
    expect(h.tick().pushed).toBe(true);
    h.stop();
  });

  it("pushes again when the countdown actually moves", () => {
    const clk = clock(NOW);
    const gate = makeGate(() => ctxAt(clk.state.now));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clk });

    expect(send.sent.length).toBe(1);
    clk.advance(1); // one day closer
    expect(h.tick().pushed).toBe(true);
    expect(send.sent.length).toBe(2);

    h.stop();
  });

  it("ignores tasksCompletedToday — busy chat must not re-trigger the countdown", () => {
    const clk = clock(NOW);
    let done = 1;
    const gate = makeGate(() => ctxAt(clk.state.now, { tasksCompletedToday: done }));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clk });

    done = 4;
    expect(h.tick().reason).toBe("unchanged");
    expect(send.sent.length).toBe(1);

    h.stop();
  });

  it("ignores referralAwardedAt — placement #4 has its own owner", () => {
    const clk = clock(NOW);
    let awarded = null;
    const gate = makeGate(() => ctxAt(clk.state.now, { referralAwardedAt: awarded }));
    const send = collector();
    const h = attachNudgeScheduler(gate, { send, clock: clk });

    awarded = new Date(NOW).toISOString();
    expect(h.tick().reason).toBe("unchanged");
    expect(send.sent.length).toBe(1);

    h.stop();
  });

  it("stops cleanly, is idempotent about it, and can be re-armed", () => {
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(() => ({
      unref() {},
    }));
    restore.push(() => spy.mockRestore());

    const gate = makeGate(() => ctxAt(NOW));
    const first = attachNudgeScheduler(gate, { send: collector(), clock: clock() });

    expect(first.stop()).toBe(true);
    expect(first.stop()).toBe(false); // already stopped
    expect(first.tick().reason).toBe("stopped");

    // The flag must be released, or a re-arm could never attach again.
    const again = attachNudgeScheduler(gate, {
      send: collector(),
      clock: clock(),
      immediate: false,
    });
    expect(again.attached).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);

    again.stop();
  });
});

/* ── 4. the numbers come from the gate, never from here ─────────────── */

describe("W137 decides nothing", () => {
  it("counts whole days from the canonical deadline", () => {
    const ctx = { freeEndsAt: new Date(WINDOW_END).toISOString() };
    expect(daysLeftOf(ctx, NOW)).toBe(14);
    expect(daysLeftOf(ctx, NOW + 13.5 * DAY_MS)).toBe(1);
    expect(daysLeftOf(ctx, NOW + 14 * DAY_MS)).toBe(0);
  });

  it("clamps a long-expired window at 0 instead of going negative", () => {
    const ctx = { freeEndsAt: new Date(NOW - 30 * DAY_MS).toISOString() };
    expect(daysLeftOf(ctx, NOW)).toBe(0);
  });

  it("falls back to trialEndsAt, then to null when there is no window", () => {
    expect(daysLeftOf({ trialEndsAt: new Date(WINDOW_END).toISOString() }, NOW)).toBe(14);
    expect(daysLeftOf({}, NOW)).toBe(null);
    expect(daysLeftOf(null, NOW)).toBe(null);
  });

  it("accepts Date objects and rejects junk timestamps", () => {
    expect(daysLeftOf({ freeEndsAt: new Date(WINDOW_END) }, NOW)).toBe(14);
    expect(daysLeftOf({ freeEndsAt: "not-a-date" }, NOW)).toBe(null);
    expect(daysLeftOf({ freeEndsAt: "" }, NOW)).toBe(null);
  });

  it("fingerprints only the fields that can change the message", () => {
    const a = signatureOf(ctxAt(NOW, { tasksCompletedToday: 1 }), NOW);
    const b = signatureOf(ctxAt(NOW, { tasksCompletedToday: 9 }), NOW);
    expect(a).toBe(b);

    const later = signatureOf(ctxAt(NOW + DAY_MS), NOW + DAY_MS);
    expect(later).not.toBe(a);
  });

  it("hardcodes no price, no trial length and no plan policy", () => {
    const raw = fs.readFileSync(SRC, "utf8");
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

    // Locked Bible §2/§3 numbers must live in the pricing layer, not a clock.
    expect(code).not.toMatch(/\b290\b/);
    expect(code).not.toMatch(/\$\s*29\b/);
    expect(code).not.toMatch(/\b(TRIAL_DAYS|FREE_DAYS|EXPIRY_WINDOW_DAYS|PRO_PRICE|DAILY_LIMIT)\b/);
    // The "3 days" rule belongs to the renderer, which owns the wording.
    expect(code).not.toMatch(/3\s*allowed|within3|isExpiringSoon/);
  });
});
