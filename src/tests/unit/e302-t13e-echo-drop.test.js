// e302-t13e-echo-drop.test.js — [2026-11-29] :302 T13-E duplicated-replies RED-FIRST pin.
//
// Live evidence (David, 15:54:54→15:55:00 UTC, ~/YOY/DavidParker/system/logs/main.log:6473-6474):
// ONE desktop question, TWO byte-identical PROMPT-ECHOes 5.4s apart, abort-trace register
// +0.09s after echo-2, TWO different assistant replies persisted to the same topic.
// Root cause: echo-2 of the IN-FLIGHT turn's own text hits receiveMessage while the run
// is processing; _isMessageSupplement returns true unconditionally inside 60s, so the
// echo takes the MERGE path → _commitMerge aborts the in-flight run and re-runs the
// merged turn = second GENERATION. Queueing it (default path) would re-generate too
// (depth-2 serial chain). Contract under test: a byte-identical transport echo of the
// current turn is DROPPED at intake — in-flight run untouched, zero re-generation.
"use strict";

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {} }));

const { applyReceiveMessageMethods } = await import("../../chatroom/relay-receivemessage-methods.js");

const Q1 = "T13EA-1129-0301 請用一句廣東話回答 PING-1";

function host(overrides = {}) {
  const proto = {};
  applyReceiveMessageMethods(proto);
  const state = {
    _isProcessing: true,
    _processingStartTime: Date.now() - 5400,
    _currentMessageTopic: "topicA",
    _currentMessageText: Q1,
    _activeTopicId: "topicA",
    _mergeMaxAge: 120000,
    _mergeGeneration: 0,
    _topicQueues: {},
    _topicDepths: {},
    _pendingMergeBuffer: [],
    config: { channels: {} },
    yar: { abort: vi.fn() },
    _recvAwaitReady: vi.fn(async () => {}),
    _recvPreemptBackground: vi.fn(),
    _recvBroadcastSupplement: vi.fn(async () => {}),
    // NOTE (06:44 fix): must write to `this` (the host instance r), NOT the `state`
    // object — Object.assign snapshots the state, so writing to `state` is invisible
    // on `r` and assertion `r.__mergeScheduled` can never observe the merge path.
    _recvScheduleMergeCommit: vi.fn(function (_ch, _md, resolve) {
      this.__mergeScheduled = true;
      resolve({ success: true, merged: true });
    }),
    _processMessage: vi.fn(async () => ({ success: true, ran: true })),
    _recvReleaseProcessingState: vi.fn(),
    ...overrides,
  };
  return Object.assign(Object.create(proto), state);
}

describe(":302 T13-E — byte-identical transport echo of the in-flight turn is dropped", () => {
  beforeEach(() => {
    delete global.__qaRunInFlight;
  });

  it("RED→GREEN: desktop echo 5.4s into the same-topic run is DROPPED — no merge, no re-run, no abort", async () => {
    const r = host();
    const res = await r.receiveMessage("desktop", { text: Q1, topicId: "topicA" });
    expect(res && res.deduped).toBe(true); // FIX: dropped at intake (RED today: merge path runs)
    expect(r.__mergeScheduled).toBeUndefined(); // never enters merge-abort path
    expect(r._processMessage).not.toHaveBeenCalled(); // zero second generation
    expect(r.yar.abort).not.toHaveBeenCalled(); // abort-trace never fires for an echo
    expect(r._recvPreemptBackground).not.toHaveBeenCalled(); // echo disturbs nothing
  });

  it("genuinely different supplement text still merges (guard stays narrow)", async () => {
    const r = host();
    await r.receiveMessage("desktop", { text: "同埋睇埋嗰個 log", topicId: "topicA" });
    expect(r.__mergeScheduled).toBe(true); // human supplement — merge path unchanged
    expect(r._processMessage).not.toHaveBeenCalled();
  });

  it("distinct new task on another topic still queues normally (default path)", async () => {
    const r = host({ _currentMessageTopic: "topicB" });
    const res = await r.receiveMessage("desktop", { text: "第二個唔同嘅任務", topicId: "topicA" });
    expect(r.__mergeScheduled).toBeUndefined(); // cross-topic never merges
    expect(r._processMessage).toHaveBeenCalledTimes(1); // ran once, exactly once
  });

  it("identical resend AFTER the run finished is genuine — processed once, not dropped", async () => {
    const r = host({ _isProcessing: false });
    await r.receiveMessage("desktop", { text: Q1, topicId: "topicA" });
    expect(r._processMessage).toHaveBeenCalledTimes(1); // post-completion resend runs
  });

  it("same-topic byte-identical echo with different whitespace still dropped", async () => {
    const r = host();
    const res = await r.receiveMessage("desktop", { text: "  " + Q1 + "\n", topicId: "topicA" });
    expect(res && res.deduped).toBe(true);
    expect(r.__mergeScheduled).toBeUndefined();
  });

  it("probe-shaped short text (P3-67) keeps its existing merge-exemption — never dropped, never merged", async () => {
    const r = host({ _currentMessageTopic: "home", _activeTopicId: "home", _currentMessageText: "some other task" });
    const probe =
      "[W284 D20-g-8] Please reply with the single word PONG and nothing else. Automated transport diagnostic.";
    await r.receiveMessage("desktop", { text: probe, topicId: "home" });
    expect(r.__mergeScheduled).toBeUndefined(); // P3-67: probes never merge
    expect(r._processMessage).toHaveBeenCalledTimes(1); // probes queue normally
  });
});
