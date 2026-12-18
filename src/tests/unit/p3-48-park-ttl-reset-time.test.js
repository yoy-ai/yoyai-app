/**
 * P3-48 — provider-published reset times are UTC; the park TTL must honour them
 *
 * 2026-10-28 fleet incident (Boss: "Brian and David no response"): Z.AI answered
 *   429 / code 1310 — "You have reached the 7-day usage limit. You can continue
 *   using it after 2026-10-28 21:50:00."
 * _parkTtlFromError parsed that stamp with a bare Date.parse(), i.e. as LOCAL
 * time. On a Sydney (UTC+11) box 21:50 local = 10:50Z, already past, so the
 * "never negative" clamp floored the park to 1 minute:
 *
 *   [WARN] [SDK:AgentHelpers] ⏸ Parked provider zai-coding for 1min (terminal plan cap)
 *   [WARN] [SDK:Providers] ⏸ Skipping 5 parked provider key(s)
 *
 * One minute later the provider was selectable again, so EVERY turn re-picked the
 * capped plan, burned the SDK's 4 retries (~20 s) and only then cascaded:
 * David 35-43 s per turn against 5-7 s of real model time, all night.
 *
 * Contract now: try the stamp as UTC and as local, keep the smallest POSITIVE
 * interval (never park past what the provider asked, never park on a negative
 * window), flat 15 min only when both readings are already in the past.
 */
const { buildCascadeSkipSet, isEntryTerminalDead, clearAllEntryTerminal } = require("../../runtime/sdk/agent-helpers");

/** True when the provider is still parked `ms` after the failure. */
function parkedAfter(message, msFromNow) {
  clearAllEntryTerminal("zai-coding");
  const entry = { provider: "zai-coding", key: "k", model: "glm-5.3" };
  buildCascadeSkipSet({ failedEntry: entry, apiKeys: [entry], error: new Error(message) });
  if (!isEntryTerminalDead(entry)) return false;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + msFromNow;
    return isEntryTerminalDead(entry);
  } finally {
    Date.now = realNow;
  }
}

// [P3-59 2026-10-29] The fixture used to be the LITERAL incident sentence with
// its stamp frozen at `2026-10-28 21:50:00`. That made the test a time bomb:
// as soon as real UTC passed 21:50 on 28 Oct, the reset was no longer "~10h
// away" and `parkedAfter(CAP_MSG, 60min)` correctly returned false — the test
// went red for the RIGHT reason and would have blocked every push from then on
// (caught 2026-10-28T21:05Z, 45 min before the stamp). The incident text stays
// in the header above as the historical record; the fixture is now a stamp
// that is always ~10h35m in the future, formatted UTC like the provider's.
function capMsg(hoursAhead = 10, minsAhead = 35) {
  const d = new Date(Date.now() + hoursAhead * 3600e3 + minsAhead * 60e3);
  const p = (n) => String(n).padStart(2, "0");
  const stamp =
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  return (
    "Failed after 4 attempts. Last error: You have reached the 7-day usage limit. " +
    `You can continue using it after ${stamp}. If you need overage pay-as-you-go ` +
    "access, please contact your admin to enable it."
  );
}

const CAP_MSG = capMsg();

describe("P3-48 plan-cap park TTL honours the published reset time", () => {
  afterEach(() => clearAllEntryTerminal("zai-coding"));

  it("parks well past a minute when the reset is ~10h away (UTC stamp)", () => {
    // Assert the fixture is the shape the test claims (~10h35m out), so a broken
    // helper can never silently turn this into "the stamp already passed".
    const m = /after (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\./.exec(CAP_MSG);
    const hoursOut = (Date.parse(m[1].replace(" ", "T") + "Z") - Date.now()) / 3600e3;
    expect(hoursOut).toBeGreaterThan(10);
    expect(hoursOut).toBeLessThan(11);
    expect(parkedAfter(CAP_MSG, 30 * 60 * 1000)).toBe(true);
    expect(parkedAfter(CAP_MSG, 60 * 60 * 1000)).toBe(true);
  });

  it("does not park beyond the published reset (not the 7-day ceiling)", () => {
    expect(parkedAfter(CAP_MSG, 12 * 60 * 60 * 1000)).toBe(false);
  });

  it("falls back to the flat 15 min TTL when the stamp has already passed", () => {
    const stale = "You have reached the 7-day usage limit. You can continue using it after 2020-01-01 00:00:00.";
    expect(parkedAfter(stale, 5 * 60 * 1000)).toBe(true);
    expect(parkedAfter(stale, 20 * 60 * 1000)).toBe(false);
  });

  it("messages with no timestamp still park for the flat TTL", () => {
    expect(parkedAfter("Insufficient balance or no resource package. Please recharge.", 5 * 60 * 1000)).toBe(true);
  });
});
