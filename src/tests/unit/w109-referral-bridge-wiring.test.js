import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
// [L115 fold 2026-11-20 beat-2218] hand-copied ipcMain double -> ipc-fixture
// owner makeIpcMap (strict superset: adds order/removeHandler, unused here;
// duplicate-guard error string differs, never asserted by this suite).
import { makeIpcMap as makeIpc } from "../helpers/ipc-fixture.js";

/**
 * W109 — Referral bridge PRODUCTION WIRING (Launch Bible v1.0 §5/§6)
 *
 * W107 built `referral-completion-bridge.js` correctly and it was green, but a
 * grep found ZERO non-test callers. In production the friend's welcome bonus
 * fired from `gate.checkTool() -> gate.noteDeepTaskCompleted()` while the
 * REFERRER's 14 days never fired at all — silently. Bible §6 says "both sides
 * get 14 days"; half of that sentence was dead code.
 *
 * These tests pin the wiring that fixes it:
 *   1. attachment is idempotent (a double boot path can never double-pay)
 *   2. it hooks the SAME signal that pays the friend, so the two halves of one
 *      award cannot desync
 *   3. it never breaks the hot path: a referral bug cannot fail a Deep Task
 *   4. it never swallows the gate's own contract (return value / thrown errors)
 *   5. every outcome stays SPEAKABLE (never silent, Bible §5)
 *   6. IPC handlers register per-ipcMain and fail soft
 */

const wiring = require("../../account/referral-bridge-wiring.js");
const { ReferralCompletionBridge } = require("../../account/referral-completion-bridge.js");

const REFERRER_CODE = "A7X9KM"; // 6 chars, CODE_ALPHABET-safe (no I/L/O/0/1)
const FRIEND_CODE = "FRND24";

const GATE_RESULT = Object.freeze({ awarded: false, days: 0, referrerCode: null });

function makeGate(opts = {}) {
  const calls = [];
  const gate = {
    calls,
    noteDeepTaskCompleted(input = {}) {
      calls.push(input);
      if (opts.throws) throw new Error("gate exploded");
      return opts.result || GATE_RESULT;
    },
  };
  return gate;
}

function makeSpyBridge(opts = {}) {
  const notes = [];
  const drains = [];
  return {
    notes,
    drains,
    _gate: opts.gate || null,
    noteFirstDeepTask(input) {
      notes.push(input);
      if (opts.throws) throw new Error("bridge exploded");
      return { ok: true, queued: true, reason: "queued", message: "排隊中", referrerCode: REFERRER_CODE };
    },
    async drainOutbox(o) {
      drains.push(o);
      return { ok: true, drained: opts.drained || 0, remaining: 0 };
    },
    async applyIncomingAward(row) {
      if (opts.applyThrows) throw new Error("apply exploded");
      return { ok: true, awarded: true, requested: row };
    },
    getStatus() {
      return { reported: 0, applied: 0, queued: notes.length, cloudEnabled: false };
    },
  };
}

function makeReferral(over = {}) {
  return {
    getReferredBy: () => REFERRER_CODE,
    getCode: () => FRIEND_CODE,
    ...over,
  };
}

let tmpDir;

beforeEach(() => {
  wiring.resetSharedBridge();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w109-"));
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_e) {
    /* best effort */
  }
});

describe("attachReferralBridge — guard rails", () => {
  it("refuses to attach without a gate, and says why", () => {
    const r = wiring.attachReferralBridge({});
    expect(r.ok).toBe(false);
    expect(r.attached).toBe(false);
    expect(r.reason).toBe("gate_unavailable");
    expect(typeof r.detach).toBe("function");
  });

  it("refuses a gate whose completion hook is missing", () => {
    const r = wiring.attachReferralBridge({ gate: { getMeter() {} } });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("gate_unavailable");
  });

  it("refuses a broken bridge instead of pretending to be wired", () => {
    const r = wiring.attachReferralBridge({ gate: makeGate(), bridge: {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("bridge_unavailable");
  });

  it("is idempotent — a second boot path can never double-pay", () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    const first = wiring.attachReferralBridge({ gate, bridge });
    const second = wiring.attachReferralBridge({ gate, bridge });

    expect(first.attached).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.attached).toBe(false);
    expect(second.reason).toBe("already_attached");
    expect(second.bridge).toBe(bridge); // hands back the live one, not null
  });
});

describe("attachReferralBridge — routing to the referrer side", () => {
  it("preserves the gate's own return value untouched", () => {
    const gate = makeGate({ result: { awarded: true, days: 14 } });
    wiring.attachReferralBridge({ gate, bridge: makeSpyBridge(), machineId: "m1" });
    expect(gate.noteDeepTaskCompleted({ now: 1000 })).toEqual({ awarded: true, days: 14 });
  });

  it("still calls the gate exactly once per completion (no double-charge risk)", () => {
    const gate = makeGate();
    wiring.attachReferralBridge({ gate, bridge: makeSpyBridge() });
    gate.noteDeepTaskCompleted({ now: 1 });
    gate.noteDeepTaskCompleted({ now: 2 });
    expect(gate.calls).toHaveLength(2);
  });

  it("routes a completion to noteFirstDeepTask with outcome 'completed'", () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    wiring.attachReferralBridge({ gate, bridge, machineId: "mach-9", ipHash: "ip-7" });
    gate.noteDeepTaskCompleted({ now: 5000 });

    expect(bridge.notes).toHaveLength(1);
    const note = bridge.notes[0];
    expect(note.outcome).toBe("completed");
    expect(note.ran).toBe(true);
    expect(note.now).toBe(5000);
    expect(note.friendMachineId).toBe("mach-9");
    expect(note.ipHash).toBe("ip-7");
  });

  it("passes a non-qualifying outcome straight through (failed/refunded/capped excluded)", () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ outcome: "refunded", now: 10 });
    expect(bridge.notes[0].outcome).toBe("refunded");
  });

  it("carries ran:false through so a no-op turn is not treated as a completion", () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ ran: false, now: 10 });
    expect(bridge.notes[0].ran).toBe(false);
  });

  it("drains the outbox after queueing, off the call stack", async () => {
    const gate = makeGate();
    const bridge = makeSpyBridge({ drained: 1 });
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ now: 10 });
    await new Promise((r) => setTimeout(r, 0));
    expect(bridge.drains.length).toBe(1);
  });

  it("does not drain when nothing was queued (no needless network)", async () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    bridge.noteFirstDeepTask = () => ({ ok: false, queued: false, reason: "not_referred" });
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ now: 10 });
    await new Promise((r) => setTimeout(r, 0));
    expect(bridge.drains.length).toBe(0);
  });
});

describe("attachReferralBridge — never breaks the task, never stays silent", () => {
  it("a throwing bridge cannot fail the gate call", () => {
    const gate = makeGate();
    wiring.attachReferralBridge({ gate, bridge: makeSpyBridge({ throws: true }), machineId: "m" });
    expect(() => gate.noteDeepTaskCompleted({ now: 1 })).not.toThrow();
    expect(gate.noteDeepTaskCompleted({ now: 2 })).toEqual(GATE_RESULT);
  });

  it("does not swallow the gate's own errors (its contract stays intact)", () => {
    const gate = makeGate({ throws: true });
    wiring.attachReferralBridge({ gate, bridge: makeSpyBridge({ throws: true }) });
    expect(() => gate.noteDeepTaskCompleted({})).toThrow("gate exploded");
  });

  it("keeps the last routing decision so the outcome can be spoken", () => {
    const gate = makeGate();
    const bridge = makeSpyBridge();
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ now: 1 });
    const last = wiring.lastReport();
    expect(last).toBeTruthy();
    expect(typeof last.message).toBe("string");
    expect(last.message.length).toBeGreaterThan(0);
  });

  it("detach restores the original method", () => {
    const gate = makeGate();
    const original = gate.noteDeepTaskCompleted;
    const att = wiring.attachReferralBridge({ gate, bridge: makeSpyBridge() });
    expect(gate.noteDeepTaskCompleted).not.toBe(original);
    expect(att.detach()).toBe(true);
    expect(gate.noteDeepTaskCompleted).toBe(original);
    expect(att.detach()).toBe(false); // already detached
  });
});

describe("real bridge, attached — end to end on disk", () => {
  it("queues exactly one award for the referrer across repeated completions", () => {
    const bridge = new ReferralCompletionBridge({
      dir: tmpDir,
      referral: makeReferral(),
      machineId: "friend-machine",
    });
    const gate = makeGate();
    wiring.attachReferralBridge({ gate, bridge, machineId: "friend-machine" });

    gate.noteDeepTaskCompleted({ now: 1000 });
    gate.noteDeepTaskCompleted({ now: 2000 });
    gate.noteDeepTaskCompleted({ now: 3000 });

    const state = bridge._reload();
    expect(state.outbox).toHaveLength(1);
    expect(state.outbox[0].row.referrerCode).toBe(REFERRER_CODE);
    expect(state.outbox[0].row.friendCode).toBe(FRIEND_CODE);
  });

  it("pays nothing when the user arrived with no referral code", () => {
    const bridge = new ReferralCompletionBridge({
      dir: tmpDir,
      referral: makeReferral({ getReferredBy: () => null }),
      machineId: "friend-machine",
    });
    const gate = makeGate();
    wiring.attachReferralBridge({ gate, bridge });
    gate.noteDeepTaskCompleted({ now: 1000 });

    expect(bridge._reload().outbox).toHaveLength(0);
    expect(wiring.lastReport().reason).toBe("not_referred");
    expect(wiring.lastReport().message.length).toBeGreaterThan(0); // never silent
  });
});

describe("registerReferralBridgeHandlers", () => {
  it("registers the three account-screen channels", () => {
    const ipc = makeIpc();
    const r = wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge: () => makeSpyBridge() });
    expect(r.ok).toBe(true);
    expect(r.channels).toEqual(["referral-bridge-status", "referral-bridge-apply-award", "referral-bridge-drain"]);
  });

  it("is safe to call twice on the same ipcMain (Electron throws on dupes)", () => {
    const ipc = makeIpc();
    const getBridge = () => makeSpyBridge();
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge });
    expect(() => wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge })).not.toThrow();
    expect(ipc.handlers.size).toBe(3);
  });

  it("reports status, and fails soft when no bridge exists", async () => {
    const ipc = makeIpc();
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge: () => makeSpyBridge() });
    const ok = await ipc.handlers.get("referral-bridge-status")();
    expect(ok.success).toBe(true);
    expect(ok.status.queued).toBe(0);

    const ipc2 = makeIpc();
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc2, getBridge: () => null });
    const bad = await ipc2.handlers.get("referral-bridge-status")();
    expect(bad.success).toBe(false);
    expect(bad.reason).toBe("unavailable");
  });

  it("routes an inbound award row, and survives a rejection", async () => {
    const ipc = makeIpc();
    const bridge = makeSpyBridge();
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge: () => bridge });
    const out = await ipc.handlers.get("referral-bridge-apply-award")({}, { referrerCode: REFERRER_CODE });
    expect(out.success).toBe(true);
    expect(out.result.awarded).toBe(true);
    expect(out.result.requested.referrerCode).toBe(REFERRER_CODE);

    const ipc2 = makeIpc();
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc2, getBridge: () => makeSpyBridge({ applyThrows: true }) });
    const bad = await ipc2.handlers.get("referral-bridge-apply-award")({}, {});
    expect(bad.success).toBe(false);
    expect(bad.reason).toContain("apply exploded");
  });

  it("drains on demand (retry path for the outbox)", async () => {
    const ipc = makeIpc();
    const bridge = makeSpyBridge({ drained: 2 });
    wiring.registerReferralBridgeHandlers({ ipcMain: ipc, getBridge: () => bridge });
    const out = await ipc.handlers.get("referral-bridge-drain")();
    expect(out.success).toBe(true);
    expect(out.drain.drained).toBe(2);
    expect(bridge.drains.length).toBe(1);
  });
});

describe("getSharedBridge", () => {
  it("is a process-wide singleton and binds the gate it is given", () => {
    const gate = makeGate();
    const a = wiring.getSharedBridge({ gate, dir: tmpDir });
    const b = wiring.getSharedBridge();
    expect(a).toBe(b);
    expect(b._gate).toBe(gate);

    wiring.resetSharedBridge();
    const c = wiring.getSharedBridge({ dir: tmpDir });
    expect(c).not.toBe(a);
  });
});
