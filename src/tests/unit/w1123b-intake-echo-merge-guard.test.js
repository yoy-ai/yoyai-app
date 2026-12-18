// w1123b-intake-echo-merge-guard.test.js
// [2026-11-29 :302 T13-E] Companion to w1123-turn-abort-duplicate: the receiveMessage
// SmartMerge band runs BEFORE _pmUserIntake's cross-path dedup, so a byte-identical
// transport echo arriving mid-run was classified as a supplement — _commitMerge then
// ABORTED the in-flight generation and re-enqueued the text joined as
// "MSG\n\n[Additional note]: MSG", which bypassed _isRepeatIntake (normalized text
// differs) → a full SECOND generation. Live signature (T13 2026-11-28, home/topic
// multi-window probe): two PROMPT-ECHO memory_search intakes per question 5.4s apart
// (15:54:54.823Z / 15:55:00.236Z), abort-trace register 0.09s after echo 2, two
// different replies persisted to disk (15:55:08 / 15:55:23).
// Contract pinned here:
//   1. mid-run byte-identical echo → dropped by the merge-gate echo guard
//      (duplicateDropped), buffer untouched, ZERO re-enqueued generations
//   2. genuine new-text supplement mid-run → SmartMerge still merges (unchanged)
//   3. the guard's peek records NOTHING — first real arrival still processes
//   4. echo arrival never reaches yar.abort (no abort→re-delivery)
import { describe, it, expect } from "vitest";
import { applyReceiveMessageMethods } from "../../chatroom/relay-receivemessage-methods.js";
import { applyPmUserIntakeMethods } from "../../chatroom/relay-pm-userintake-family.js";

const uid = (tag) => `:302 T13-E intake echo probe ${tag} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function makeRelay() {
  const relay = {};
  applyReceiveMessageMethods(relay);
  applyPmUserIntakeMethods(relay);
  relay.config = { channels: {} };
  relay._relayReady = Promise.resolve();
  relay._rendererReady = true;
  relay._isProcessing = false;
  relay._currentMessageTopic = null;
  relay._activeTopicId = "home";
  relay._processingStartTime = null;
  relay._mergeMaxAge = 120000;
  relay._mergeGeneration = 0;
  relay._pendingMergeBuffer = [];
  relay._mergeDebounceTimer = null;
  relay._messageQueue = Promise.resolve();
  relay._messageQueueDepth = 0;
  relay._topicDepths = {};
  relay._topicQueues = {};
  relay.yar = { abort: () => {} };
  relay.yoyLinkRef = null;
  relay.telemetry = null;
  relay.toolExecutor = null;
  relay.sessionManager = { recordMessage: () => ({}) };
  relay._recvAwaitReady = async () => {};
  relay._recvPreemptBackground = () => {};
  relay._recvSenderGateOk = () => true;
  relay._recvBroadcastSupplement = async () => {};
  relay._recvReleaseProcessingState = () => {};
  relay._mergeCommits = 0;
  relay._recvScheduleMergeCommit = (ch, md, resolve) => {
    relay._mergeCommits += 1;
    resolve({ success: true, merged: true });
  };
  return relay;
}

describe("W1123b :302 T13-E — merge-gate intake-echo guard", () => {
  it("mid-run byte-identical echo is dropped as transport duplicate — no merge, no second generation", async () => {
    const relay = makeRelay();
    const msg = uid("echo");
    // GEN 1 in flight on topic tA; original intake recorded 5.4s before the echo
    relay._isProcessing = true;
    relay._currentMessageTopic = "tA";
    relay._activeTopicId = "tA";
    relay._processingStartTime = Date.now() - 5400; // live T13 echo signature: +5.4s into the run
    await relay._pmUserIntake("desktop", { text: msg, topicId: "tA" });
    let gens = 0;
    relay._processMessage = async () => {
      gens += 1;
      return { success: true };
    };
    const out = await relay.receiveMessage("desktop", { text: msg, topicId: "tA" });
    expect(out && out.duplicateDropped).toBe(true);
    expect(relay._mergeCommits).toBe(0); // merge path never taken
    expect(relay._pendingMergeBuffer.length).toBe(0);
    expect(gens).toBe(0); // never re-enqueued — GEN 1 stays the ONLY generation
  });

  it("genuine new-text supplement mid-run still merges (SmartMerge semantics preserved)", async () => {
    const relay = makeRelay();
    relay._isProcessing = true;
    relay._currentMessageTopic = "tA";
    relay._activeTopicId = "tA";
    relay._processingStartTime = Date.now() - 5000;
    const supp = uid("also please add a chart");
    const out = await relay.receiveMessage("desktop", { text: supp, topicId: "tA" });
    expect(relay._mergeCommits).toBe(1); // merge path taken as before
    expect(relay._pendingMergeBuffer.length).toBe(1);
    expect(out && out.merged).toBe(true);
  });

  it("echo-guard peek records NOTHING — first real arrival still processes", async () => {
    const relay = makeRelay();
    const msg = uid("peek-pure");
    expect(relay._pmUserIntakePeekEcho(msg)).toBe(false);
    expect(relay._pmUserIntakePeekEcho(msg)).toBe(false); // repeated peeks must not poison intake
    const out = await relay._pmUserIntake("desktop", { text: msg });
    expect(out).toBeUndefined(); // genuine first arrival NOT dropped as duplicate
  });

  it("echo arrival never invokes yar.abort (no abort→re-delivery)", async () => {
    const relay = makeRelay();
    const msg = uid("no-abort");
    relay._isProcessing = true;
    relay._currentMessageTopic = "tA";
    relay._activeTopicId = "tA";
    relay._processingStartTime = Date.now() - 5400;
    await relay._pmUserIntake("desktop", { text: msg, topicId: "tA" });
    let aborts = 0;
    relay.yar = {
      abort: () => {
        aborts += 1;
      },
    };
    const out = await relay.receiveMessage("desktop", { text: msg, topicId: "tA" });
    expect(out && out.duplicateDropped).toBe(true);
    expect(aborts).toBe(0);
  });
});
