// w1123-turn-abort-duplicate.test.js
// [2026-11-23] Follow-up to PR #4440 (cross-path intake dedup). Live incident
// log 2026-11-23 00:13:38.886Z / 00:13:44.656Z: ONE Telegram send still produced
// TWO full AI turns (two PROMPT-ECHO memory_search intakes) even though the
// dedup had already fired. Root cause: _pmUserIntake dropped the copy with a
// bare `return`, but its only caller (relay.js _processMessage) ignored the
// result and ran the whole pipeline anyway — dedup hit ≠ turn aborted.
// Contract pinned here:
//   1. _pmUserIntake first arrival  → undefined (fall-through, side effects run)
//   2. _pmUserIntake duplicate hit  → { duplicate: true }, ZERO further intake
//      side effects (session record / telemetry / tool-executor source untouched)
//   3. relay.js host wiring reads the result and unwinds the turn
//      (duplicateDropped early-return before slash gate / dispatch / AI pipeline)
// NOTE: _intakeSeen is a module-level Map shared by every test in this process —
// each test MUST use its own unique message text (uids below), never a shared
// constant, or cross-test pollution turns "first arrival" into a repeat.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { applyPmUserIntakeMethods } from "../../chatroom/relay-pm-userintake-family.js";

function makeRelay() {
  const relay = {};
  applyPmUserIntakeMethods(relay); // proto-style mixin: methods land on the object
  let sessionCalls = 0;
  relay.yoyLinkRef = null;
  relay.telemetry = null;
  relay.toolExecutor = null;
  relay.sessionManager = {
    recordMessage: () => {
      sessionCalls += 1;
      return {};
    },
  };
  relay._sessionCalls = () => sessionCalls;
  return relay;
}

const uid = (tag) => `w1123 turn-abort probe ${tag} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe("W1123 turn-abort: dedup hit must stop the whole turn", () => {
  it("first arrival falls through (undefined) and runs intake side effects", async () => {
    const relay = makeRelay();
    const msg = uid("first");
    const out = await relay._pmUserIntake("telegram", { text: msg, chatId: "boss" });
    expect(out).toBeUndefined();
    expect(relay._sessionCalls()).toBe(1);
  });

  it("duplicate arrival returns {duplicate:true} and runs NO further intake effects", async () => {
    const relay = makeRelay();
    const msg = uid("dup");
    await relay._pmUserIntake("telegram", { text: msg, chatId: "boss" });
    const out = await relay._pmUserIntake("telegram", { text: msg, chatId: "boss" });
    expect(out).toEqual({ duplicate: true });
    expect(relay._sessionCalls()).toBe(1); // side-effect band NOT re-run
  });

  it("arc-decorated echo (⟨ts⟩ + ⟦ref⟧ chain) is aborted as duplicate", async () => {
    const relay = makeRelay();
    const msg = uid("echo");
    await relay._pmUserIntake("telegram", { text: msg, chatId: "boss" });
    const echo = "⟨11-23 09:32⟩ " + msg + " ⟦ref: arc home@1795386764398⟧";
    expect(await relay._pmUserIntake("desktop", { text: echo })).toEqual({ duplicate: true });
    expect(relay._sessionCalls()).toBe(1);
  });

  // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
  it("relay.js host reads _pmUserIntake result and unwinds the turn on duplicate", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../chatroom/relay.js"), "utf-8");
    const callIdx = src.indexOf("await this._pmUserIntake(channelName, messageData)");
    expect(callIdx).toBeGreaterThan(-1);
    const seg = src.slice(callIdx, callIdx + 400);
    expect(seg).toMatch(/_intakeResult/);
    expect(seg).toMatch(/_intakeResult && _intakeResult\.duplicate/);
    expect(seg).toMatch(/duplicateDropped: true/);
    expect(seg).toMatch(/_smartMergeCleanup\(\)/);
  });
});
