/**
 * The park probe window, re-landed correctly — Boss's cascade design, pinned.
 *
 * #3613 was reverted (3d0e3ec1a) because it put probe semantics INSIDE
 * isEntryTerminalDead, which broke p3-48: a key whose provider published a 10h
 * reset was handed back to selection every 15 min. Two different questions were
 * conflated — HOW LONG a key stays parked (the reset-based TTL) and HOW OFTEN
 * we hand it exactly one test attempt (the probe cadence).
 *
 * This re-land separates them with two owners:
 *   - isEntryTerminalDead / markEntryTerminal own the park TTL, unchanged.
 *   - isEntryProbeDue / takeEntryProbeWindow own the cadence; the window is
 *     consumed where the attempt is actually made (filterParkedProviders).
 *
 * Measured 2026-11-17: quota restored by hand at 21:15, keys still skipped at
 * 21:17, only a restart cleared them. These assertions are the contract:
 * parked → one probe per window → success revives / failure re-parks with the
 * full TTL. The park TTL itself never moves.
 *
 * [2026-12-09 Boss directive — re-anchored] WHO makes the one probe attempt
 * changed: it is no longer SELECTION (filterParkedProviders never hands a parked
 * key to the user's turn — that cost the user a failed cascade slot on a still-dead
 * key) but the BACKGROUND probe, which spends the window through
 * getParkedProbeTargets. The cadence, the TTL, revive and re-park are unchanged;
 * only the owner of the attempt moved. Same file, same pins, new owner.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const STATE = require("../../runtime/sdk/agent-helpers-provider-state.js");
const { filterParkedProviders } = require("../../runtime/sdk/parked-provider-filter.js");

const PARKED_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a week-long plan cap (p3-48 shape)
const entry = (suffix = "AAAA1111") => ({ provider: "zai-coding", model: "glm-5.3", key: "sk-test-" + suffix });

/** Selection result contains the parked entry? (a parked key is NEVER selectable now) */
function selectable(e, healthy) {
  return filterParkedProviders([e, healthy]).includes(e);
}

/** Does the BACKGROUND probe hand this key out right now? (window consumed by the call) */
function probeHanded(e) {
  return STATE.getParkedProbeTargets().some((t) => t.fingerprint === STATE._entryFingerprint(e));
}

afterEach(() => {
  STATE.clearAllEntryTerminal();
  vi.useRealTimers();
});

describe("park probe window: two mechanisms, two owners (re-land #3613)", () => {
  it("parks the key and refuses selection inside the first window", () => {
    const e = entry();
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
    expect(selectable(e, entry("HEAL9999"))).toBe(false);
  });

  it("park TTL stays EXACTLY as p3-48 asserts — the predicate never opens the probe window", () => {
    vi.useFakeTimers();
    const e = entry("TTTL2222");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    // Probe cadence must not shorten a 10h-class park: still dead at +30min/++60min.
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
    vi.advanceTimersByTime(30 * 60 * 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
  });

  it("after the window, the BACKGROUND probe gets exactly ONE attempt — selection never does", () => {
    vi.useFakeTimers();
    const e = entry("PROB3333");
    const healthy = entry("HEAL9999");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);

    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(true); // still parked…
    expect(probeHanded(e)).toBe(true); // …and this window's one probe attempt goes to the background probe
    expect(selectable(e, healthy)).toBe(false); // the user's turn is never handed a parked key

    // second call inside the new window: nothing handed out, so a dead plan is not re-probed every scan
    expect(probeHanded(e)).toBe(false);
    expect(probeHanded(e)).toBe(false);
    expect(selectable(e, healthy)).toBe(false);

    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    expect(probeHanded(e)).toBe(true); // next window
  });

  it("a successful probe (clearEntryTerminal) revives the key immediately", () => {
    vi.useFakeTimers();
    const e = entry("BBBB2222");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(true); // parked-until unchanged
    expect(selectable(e, entry("HEAL9999"))).toBe(false); // still never handed to the user
    expect(probeHanded(e)).toBe(true); // probe handed to the background probe
    // the background probe carries the REAL entry (key + model), not just a fingerprint
    expect(probeHanded(e)).toBe(false);
    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    const target = STATE.getParkedProbeTargets().find((t) => t.fingerprint === STATE._entryFingerprint(e));
    expect(target && target.entry && target.entry.key).toBe(e.key);

    STATE.clearEntryTerminal(e); // what a successful background probe does
    vi.advanceTimersByTime(60 * 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(false); // stays alive, no re-park
    expect(selectable(e, entry("HEAL9999"))).toBe(true); // on the normal path now
  });

  it("a failed probe re-parks via markEntryTerminal with a fresh full TTL and a fresh window", () => {
    vi.useFakeTimers();
    const e = entry("CCCC3333");
    const healthy = entry("HEAL9999");
    STATE.markEntryTerminal(e, PARKED_TTL_MS);
    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    expect(probeHanded(e)).toBe(true); // the probe attempt
    expect(selectable(e, healthy)).toBe(false); // …and still never the user's turn

    STATE.markEntryTerminal(e, PARKED_TTL_MS); // what a failed probe does
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
    expect(probeHanded(e)).toBe(false); // window restarted — no second attempt
    vi.advanceTimersByTime(STATE.PROBE_EVERY_MS + 1000);
    expect(probeHanded(e)).toBe(true); // fresh window opens on schedule
  });

  it("short parks still expire on their own (TTL wins over cadence)", () => {
    vi.useFakeTimers();
    const e = entry("DDDD4444");
    STATE.markEntryTerminal(e, 5 * 60 * 1000); // 5-minute class (model-not-found)
    expect(STATE.isEntryTerminalDead(e)).toBe(true);
    expect(selectable(e, entry("HEAL9999"))).toBe(false);
    vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
    expect(STATE.isEntryTerminalDead(e)).toBe(false);
    expect(selectable(e, entry("HEAL9999"))).toBe(true); // expired, normal path — not a probe
  });

  it("one capped key does not park its siblings", () => {
    const dead = entry("EEEE5555");
    const alive = entry("FFFF6666");
    STATE.markEntryTerminal(dead, 60 * 60 * 1000);
    expect(STATE.isEntryTerminalDead(dead)).toBe(true);
    expect(STATE.isEntryTerminalDead(alive)).toBe(false);
    expect(selectable(dead, alive)).toBe(false); // alive sibling unaffected either way
  });
});
