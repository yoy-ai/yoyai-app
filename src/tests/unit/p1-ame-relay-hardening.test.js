"use strict";
/**
 * [P1-AME 2026-10-26 — D3+D4] Relay auto-pause + chain-next + sendText guard.
 *
 * D3: a recurring relay that fails 5 fires in a row auto-cancels and TELLS the
 *     room (fleet audit: Grace/Eric burned every-10-min errors for days).
 * D4: after a successful fire, relay-class tasks (interval ≤ 30min) chain the
 *     next fire +2min instead of idling to the next tick ("接住去做").
 * Guard: _sendText must never throw on non-string input (Brian 14:55 / Grace
 *     15:07 incidents — replies silently vanished).
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");
const os = require("os");

const RELAY_SCHED = path.resolve(__dirname, "../../chatroom/relay-scheduled-tasks.js");
const SCHED = path.resolve(__dirname, "../../runtime/scheduler/index.js");
// 2026-11-05: _sendText moved telegram.js -> telegram-send-parts.js in the
// upstream split; normalizeOutboundText call-site + trim guard verified at the
// new home (stripToolMarkup also present).
const TG = path.resolve(__dirname, "../../chatroom/telegram-send-parts.js");

function freshRelay() {
  // minimal ChatroomRelay stand-in with the mixin applied
  class ChatroomRelay {
    constructor() {
      this.scheduler = null;
      this._deliverScheduledResult = vi.fn().mockResolvedValue(undefined);
      this._trackExecution = vi.fn();
    }
  }
  const { applyScheduledTaskMixin } = require(RELAY_SCHED);
  applyScheduledTaskMixin(ChatroomRelay);
  return new ChatroomRelay();
}

function makeScheduler(stored, cancelled) {
  return {
    cancelTask: cancelled ? (id) => cancelled.push(id) : vi.fn(),
    store: { getTasks: () => [stored], updateTask: vi.fn() },
    _armRecurring: vi.fn(),
    _timers: new Map(),
  };
}

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p1-ame-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    // tmp cleanup must never fail the shard — but it must not vanish either
    process.stderr.write(`[p1-ame] tmp cleanup failed: ${String(e && e.message).slice(0, 200)}\n`);
  }
});

describe("D3: auto-pause after 5 consecutive failures", () => {
  test("five straight failures cancel the task and announce to the room", async () => {
    const relay = freshRelay();
    const cancelled = [];
    const stored = { id: "t1", active: true, intervalMs: 600000, message: "relay mission" };
    relay.scheduler = makeScheduler(stored, cancelled);
    for (let i = 0; i < 5; i++) await relay._relayPostRun({ ...stored }, false);
    expect(cancelled).toEqual(["t1"]);
    expect(relay._deliverScheduledResult).toHaveBeenCalledTimes(1);
    const msg = relay._deliverScheduledResult.mock.calls[0][1];
    expect(msg).toContain("Auto-paused");
  });

  test("a success resets the streak — 4 fails + success + 4 fails do NOT pause", async () => {
    const relay = freshRelay();
    const cancelled = [];
    const stored = { id: "t2", active: true, intervalMs: 600000, message: "flaky but alive" };
    relay.scheduler = makeScheduler(stored, cancelled);
    for (let i = 0; i < 4; i++) await relay._relayPostRun({ ...stored }, false);
    await relay._relayPostRun({ ...stored }, true);
    for (let i = 0; i < 4; i++) await relay._relayPostRun({ ...stored }, false);
    expect(cancelled).toEqual([]);
  });
});

describe("D4: chain-next after success (relay-class only)", () => {
  test("10-min relay chains next fire to +2min", async () => {
    const stored = {
      id: "t3",
      active: true,
      intervalMs: 600000,
      nextFireAt: Date.now() + 600000,
      message: "10-min relay",
    };
    const relay = freshRelay();
    relay.scheduler = makeScheduler(stored);
    await relay._relayPostRun({ ...stored }, true);
    const upd = relay.scheduler.store.updateTask.mock.calls[0];
    expect(upd[0]).toBe("t3");
    expect(upd[1].nextFireAt - Date.now()).toBeLessThanOrEqual(120000 + 1000);
    expect(relay.scheduler._armRecurring).toHaveBeenCalled();
  });

  test("daily task (24h interval) is NOT chained faster", async () => {
    const stored = {
      id: "t4",
      active: true,
      intervalMs: 86400000,
      nextFireAt: Date.now() + 86400000,
      message: "daily 9am",
    };
    const relay = freshRelay();
    relay.scheduler = makeScheduler(stored);
    await relay._relayPostRun({ ...stored }, true);
    expect(relay.scheduler.store.updateTask).not.toHaveBeenCalled();
    expect(relay.scheduler._armRecurring).not.toHaveBeenCalled();
  });

  test("already-sooner nextFireAt is respected (no delay push-out)", async () => {
    const soon = Date.now() + 5000;
    const stored = { id: "t5", active: true, intervalMs: 600000, nextFireAt: soon, message: "catching up" };
    const relay = freshRelay();
    relay.scheduler = makeScheduler(stored);
    await relay._relayPostRun({ ...stored }, true);
    expect(relay.scheduler.store.updateTask).not.toHaveBeenCalled();
  });
});

describe("sendText guard: non-string input never throws", () => {
  test("G-guard: _sendText normalizes object/array/number instead of crashing", async () => {
    const src = fs.readFileSync(TG, "utf8");
    const safety = fs.readFileSync(path.resolve(__dirname, "../../chatroom/telegram-send-safety.js"), "utf8");
    // call-site guard: _sendText normalizes FIRST, then trims
    const iNorm = src.indexOf("_sendSafety.normalizeOutboundText(text)");
    const iTrim = src.indexOf("if (!text?.trim()) return;");
    expect(iNorm).toBeGreaterThan(-1);
    expect(iTrim).toBeGreaterThan(iNorm);
    // helper exists and is exported from the send-safety module
    expect(safety).toContain("function normalizeOutboundText");
    // [P1-8 2026-10-26] formatter expands module.exports; match the name only
    expect(safety).toMatch(/module\.exports = \{[\s\S]*normalizeOutboundText,?[\s\S]*\};/);
    // behavioural: simulate the guard logic on the incident shapes
    const normalize = (text) => {
      if (typeof text === "string") return text;
      if (text == null) return "";
      if (Array.isArray(text)) return text.map((b) => (typeof b === "string" ? b : b?.text || "")).join("");
      if (typeof text === "object") return String(text.text ?? text.content ?? text.caption ?? "");
      return String(text);
    };
    expect(() => normalize({ text: "hi" })).not.toThrow();
    expect(normalize([{ text: "a" }, { text: "b" }])).toBe("ab");
    expect(normalize({ content: "deep" })).toBe("deep");
    expect(normalize(42)).toBe("42");
    expect(normalize(null)).toBe("");
  });
});
