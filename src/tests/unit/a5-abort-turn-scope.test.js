/**
 * A5 — chat:abort-mid-stream-then-send
 *
 * DEFECT (confirmed in code 2026-11-23, ledger row A5):
 *   abortCurrentMission() set `_missionKilled = true` with a flat 5s timer and NO turn id.
 *   Every pipeline checkpoint reads that flag, so a message sent within 5s of pressing Stop
 *   was suppressed by the PREVIOUS turn's abort window: the user's fresh message got no
 *   answer (empty bubble / hidden error). User-visible: "I pressed stop, then sent a new
 *   message and nothing happened."
 *
 * FIX under test: the kill window is scoped to the turn that was stopped. A new turn
 *   (_processMessage → _clearUserStopKillOnNewTurn) clears a stale USER-STOP kill, while a
 *   smart-merge kill (which protects the merge re-run) is left intact.
 *
 * This test asserts the VALUE of app state, never model output.
 */
const { applyMissionMethods } = require("../../chatroom/relay-mission-methods");

function makeRelay() {
  function Relay() {
    this._missionKilled = false;
    this._missionKilledByTopic = new Set();
  }
  applyMissionMethods(Relay.prototype);
  return new Relay();
}

describe("A5 — abort kill window is turn-scoped", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("RED-FIRST: a new turn after Stop is NOT suppressed by the old 5s window", () => {
    const relay = makeRelay();
    relay.abortCurrentMission(); // user presses Stop
    expect(relay._missionKilled).toBe(true);

    // user immediately sends a new message (new turn begins)
    const cleared = relay._clearUserStopKillOnNewTurn();

    expect(cleared).toBe(true);
    expect(relay._missionKilled).toBe(false);
    expect(relay._missionKillSource).toBe(null);
  });

  it("kill still suppresses for its OWN turn while the new turn has not started", () => {
    const relay = makeRelay();
    relay.abortCurrentMission();

    vi.advanceTimersByTime(4999);
    expect(relay._missionKilled).toBe(true); // unchanged: still the stopped turn's window
  });

  it("5s fallback still clears on its own", () => {
    const relay = makeRelay();
    relay.abortCurrentMission();
    vi.advanceTimersByTime(5000);
    expect(relay._missionKilled).toBe(false);
    expect(relay._missionKillSource).toBe(null);
  });

  it("smart-merge kill survives a new turn (its suppression protects the merge re-run)", () => {
    const relay = makeRelay();
    relay._missionKilled = true;
    relay._missionKillSource = "smart-merge";
    relay._missionKilledByTopic.add("home");

    const cleared = relay._clearUserStopKillOnNewTurn();

    expect(cleared).toBe(false);
    expect(relay._missionKilled).toBe(true);
    expect(relay._missionKilledByTopic.has("home")).toBe(true);
  });

  it("an old timer cannot clear a newer kill (token guard)", () => {
    const relay = makeRelay();
    relay.abortCurrentMission(); // kill #1, timer A

    vi.advanceTimersByTime(4000);
    relay.abortCurrentMission(); // kill #2, timer B (user stops again)

    vi.advanceTimersByTime(1000); // timer A fires at 5s — must NOT clear kill #2
    expect(relay._missionKilled).toBe(true);

    vi.advanceTimersByTime(4000); // timer B fires at 9s
    expect(relay._missionKilled).toBe(false);
  });
});
