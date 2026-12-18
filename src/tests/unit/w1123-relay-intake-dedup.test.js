// w1123-relay-intake-dedup.test.js
// [2026-11-23] Pins the cross-path intake dedup added to
// relay-pm-userintake-family.js after the duplicate-ingestion incident:
// ONE Telegram message reached the AI twice (arc-projection copy with ⟨ts⟩ +
// ⟦ref: arc …⟧ decorations, plus an adapter copy labelled "(Telegram)"), and
// re-injected copies ACCUMULATED ref chains (1→7 observed on one message).
// Contract under test: _isRepeatIntake(raw, nowMs)
//   - normalizes ⟨ts⟩ stamps / ⟦ref⟧ chains / "(Telegram)" badges away
//   - returns true for a re-arrival of the same normalized text in-window
//   - returns false for genuinely different text
//   - returns false again once the window has expired (nowMs override)
// [2026-11-23 fix] Converted node:test → vitest: the unit lane runner is
// vitest (package.json "test": "vitest run", include: src/tests/unit/**),
// so the node:test version landed by #4440 failed at suite level
// ("No test suite found in file"). Assertions unchanged.
import { describe, it, expect } from "vitest";
import { _isRepeatIntake } from "../../chatroom/relay-pm-userintake-family.js";

const BASE = "幫我 double check 返 onboarding 嗰個問題";

describe("W1123 cross-path intake dedup (_isRepeatIntake)", () => {
  it("first arrival passes (not a repeat)", () => {
    expect(_isRepeatIntake(BASE, 1000)).toBe(false);
  });

  it("arc-projection copy with timestamp prefix + ref chain is caught as repeat", () => {
    const decorated = "⟨11-23 09:32⟩ " + BASE + " ⟦ref: arc home@1795386764398⟧";
    expect(_isRepeatIntake(decorated, 2000)).toBe(true);
  });

  it("accumulated ref chains on the same text are still repeats", () => {
    const piled =
      "⟨11-23 09:32⟩ " +
      BASE +
      " ⟦ref: arc home@1795386764398⟧ ⟦ref: arc home@1795386043989⟧ ⟦ref: arc home@1⟧";
    expect(_isRepeatIntake(piled, 3000)).toBe(true);
  });

  it("channel-badge copy is caught as repeat", () => {
    expect(_isRepeatIntake(BASE + " (Telegram)", 4000)).toBe(true);
  });

  it("different text is not a repeat", () => {
    expect(_isRepeatIntake("另一個完全唔同嘅訊息", 5000)).toBe(false);
  });

  it("window expiry lets the same text through again", () => {
    const again = "窗口過後重發 " + Date.now();
    expect(_isRepeatIntake(again, 10_000)).toBe(false);
    expect(_isRepeatIntake(again, 10_500)).toBe(true); // in-window repeat
    expect(_isRepeatIntake(again, 10_000 + 60_001)).toBe(false); // window elapsed
  });
});
