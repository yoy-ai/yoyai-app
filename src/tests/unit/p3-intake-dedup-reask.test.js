/**
 * p3-intake-dedup-reask.test.js
 *
 * FOUND BY A KEYED E2E RUN (Charles, 2026-12-07, UAT inst-charles-e2e-fix), reproduced deterministically:
 *   05:30:52  "E2E-DEDUP-PROBE-1: reply with the single word ALPHA"   -> turn ran, "ALPHA"
 *   05:31:49  the SAME text again (57s later, previous turn long finished)
 *              -> user bubble rendered, UI "glm-5.4 is thinking… (40s)", log: ZERO turn start, ZERO
 *                 provider call. Silent drop. The user watches a spinner that never ends.
 *
 * CAUSE: _isRepeatIntake keyed on TEXT ONLY with a flat 60s window — any same-text message inside the
 * window was treated as a "transport echo" (the 2026-11-23 #4440 fix). A real re-ask — "continue",
 * "yes", the same question with another file — is not an echo.
 *
 * CONTRACT PINNED HERE (and what stays)
 *   - an ECHO is a copy that arrives while the original is still being handled, or a projection copy
 *     (⟨ts⟩ / ⟦ref⟧ / "(Telegram)"), or a plain double-fire within 2s  → still dropped
 *   - the same words AFTER the original turn completed → a real re-ask → runs
 *   - :302 T13-E (byte-identical plain echo 5.4s mid-run) is still dropped
 *   - the relay releases the intake record on every exit path of _processMessage
 *   - the renderer never leaves "thinking…" on screen for a dropped duplicate
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyPmUserIntakeMethods,
  _isRepeatIntake,
  _peekRepeatIntake,
  _releaseIntake,
} from "../../chatroom/relay-pm-userintake-family.js";

const uid = (tag) => `p3 re-ask probe ${tag} ${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
const RELAY = path.resolve(__dirname, "../../chatroom/relay.js");
const RENDERER = path.resolve(__dirname, "../../renderer/js/index-tail.js");

describe("intake dedup — an echo is a copy that arrives while the original is still running", () => {
  it("1. the SAME plain text after the original turn completed is a real re-ask → NOT a repeat", () => {
    const t = uid("reask");
    expect(_isRepeatIntake(t, 1_000_000)).toBe(false); // first arrival
    _releaseIntake(t); // the turn ended
    expect(_isRepeatIntake(t, 1_000_000 + 57_000)).toBe(false); // 57s later: runs (was silently dropped)
    // the re-ask is now itself an in-flight turn — a byte-identical copy of IT is an echo again
    // (+60_000 is past the 2s double-fire window, so this is the in-flight rule, not the timer)
    expect(_peekRepeatIntake(t, 1_000_000 + 60_000)).toBe(true);
    _releaseIntake(t);
    expect(_peekRepeatIntake(t, 1_000_000 + 61_000)).toBe(false);
  });

  it("2. :302 T13-E — a byte-identical plain echo 5.4s MID-RUN is still a repeat", () => {
    const t = uid("t13e");
    expect(_isRepeatIntake(t, 2_000_000)).toBe(false);
    expect(_peekRepeatIntake(t, 2_000_000 + 5_400)).toBe(true); // original still in flight
    expect(_isRepeatIntake(t, 2_000_000 + 5_400)).toBe(true);
  });

  it("3. a projection copy is a repeat whatever the timing (2026-11-23 #4440 stays fixed)", () => {
    const t = uid("arc");
    expect(_isRepeatIntake(t, 3_000_000)).toBe(false);
    _releaseIntake(t);
    expect(_isRepeatIntake("⟨12:00⟩ " + t + " ⟦ref: arc 1⟧", 3_000_000 + 30_000)).toBe(true);
    expect(_isRepeatIntake(t + " (Telegram)", 3_000_000 + 31_000)).toBe(true);
    // and a decorated first arrival poisons its plain twin for the window
    const d = uid("decfirst");
    expect(_isRepeatIntake("⟨12:00⟩ " + d, 3_100_000)).toBe(false);
    _releaseIntake("⟨12:00⟩ " + d);
    expect(_isRepeatIntake(d, 3_100_000 + 20_000)).toBe(true);
  });

  it("4. a plain double-fire within 2s is a repeat; different text never is; window expiry holds", () => {
    const t = uid("double");
    expect(_isRepeatIntake(t, 4_000_000)).toBe(false);
    expect(_isRepeatIntake(t, 4_000_000 + 1_500)).toBe(true);
    expect(_isRepeatIntake(uid("other"), 4_000_001)).toBe(false);
    const w = uid("window");
    expect(_isRepeatIntake(w, 5_000_000)).toBe(false);
    expect(_isRepeatIntake(w, 5_000_000 + 60_001)).toBe(false);
  });

  it("5. the relay exposes the release seam and it clears the in-flight mark", () => {
    const relay = {};
    applyPmUserIntakeMethods(relay);
    expect(typeof relay._pmIntakeRelease).toBe("function");
    const t = uid("seam");
    expect(_isRepeatIntake(t, 6_000_000)).toBe(false);
    expect(_peekRepeatIntake(t, 6_000_000 + 5_000)).toBe(true);
    relay._pmIntakeRelease(t);
    expect(_peekRepeatIntake(t, 6_000_000 + 6_000)).toBe(false);
  });

  it("6. _processMessage releases THIS run's intake text on every exit path (cleanup wrapper)", () => {
    const src = fs.readFileSync(RELAY, "utf8");
    expect(src).toContain("const _intakeText = this._currentMessageText;");
    const cleanup = src.indexOf("const _smartMergeCleanup = () => {");
    expect(cleanup).toBeGreaterThan(0);
    const head = src.slice(cleanup, cleanup + 600);
    expect(head).toContain("this._pmIntakeRelease(_intakeText)");
    expect(head.indexOf("_pmIntakeRelease")).toBeLessThan(head.indexOf("_processingByTopic.delete")); // release first, like deregister
  });

  it("7. the renderer releases the chat controls when the relay drops a duplicate", () => {
    const src = fs.readFileSync(RENDERER, "utf8");
    const branch = src.indexOf("result.duplicateDropped || result.duplicate");
    expect(branch).toBeGreaterThan(0);
    const body = src.slice(branch, branch + 700);
    expect(body).toContain("hideTypingIndicator()");
    expect(body).toContain("_resetChatControlsAfterFailedTurn()");
  });
});
