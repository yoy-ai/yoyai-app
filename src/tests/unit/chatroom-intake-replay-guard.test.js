/**
 * chatroom-intake-replay-guard.test.js (2026-11-06)
 *
 * Root cause it pins: the 2026-11-05 chatroom doubles. Boss's desktop message
 * was re-delivered by a freshly booted generation 350-637s later (auto-restart
 * cycles) and _pmHistoryIntake appended it AGAIN because desktop messages
 * carry no _eventId and the save-time dedup window is only 90s.
 *
 * The guard: during the boot window (process.uptime() < YOY_REPLAY_GUARD_BOOT_MS,
 * default 10 min), an incoming user message identical to the LAST history entry
 * (same text, within 2h) is treated as a replay: not pushed, ctx.duplicateIntake
 * set, and relay._processMessage returns early (source-shape pinned).
 */
const fs = require("fs");
const path = require("path");
const { applyPmHistoryMethods } = require("../../chatroom/relay-pm-history.js");

function mkRelay(history) {
  const relay = {
    history,
    _activeTopicId: "home",
    topicManager: {
      saveTopicHistory: () => {
        relay.saved++;
      },
    },
    saved: 0,
  };
  applyPmHistoryMethods(relay);
  return relay;
}

function intake(relay, text, ts) {
  const ref = relay.history;
  const ctx = {
    channelName: "desktop",
    messageData: { text },
    _requestHistoryRef: ref,
    _requestTopicId: "home",
  };
  relay._pmHistoryIntake(ctx);
  return ctx;
}

describe("chatroom intake replay guard (2026-11-05 doubles)", () => {
  const ORIG = process.env.YOY_REPLAY_GUARD_BOOT_MS;
  afterEach(() => {
    if (ORIG === undefined) delete process.env.YOY_REPLAY_GUARD_BOOT_MS;
    else process.env.YOY_REPLAY_GUARD_BOOT_MS = ORIG;
  });

  test("boot window: identical replay of the last user entry is NOT re-appended", () => {
    process.env.YOY_REPLAY_GUARD_BOOT_MS = "3600000"; // simulate boot window
    const relay = mkRelay([{ role: "user", text: "help me finish the monster", timestamp: Date.now() - 600000 }]);
    const ctx = intake(relay, "help me finish the monster", Date.now());
    expect(relay.history.length).toBe(1); // no second append
    expect(ctx.duplicateIntake).toBe(true);
    expect(ctx.msgEntry).toBeTruthy(); // caller still has the entry if it needs it
  });

  test("boot window: different text still appends normally", () => {
    process.env.YOY_REPLAY_GUARD_BOOT_MS = "3600000";
    const relay = mkRelay([{ role: "user", text: "earlier question", timestamp: Date.now() - 600000 }]);
    intake(relay, "a new question", Date.now());
    expect(relay.history.length).toBe(2);
  });

  test("boot window: identical text but OLDER than 2h still appends (not a boot replay)", () => {
    process.env.YOY_REPLAY_GUARD_BOOT_MS = "3600000";
    const relay = mkRelay([{ role: "user", text: "same words", timestamp: Date.now() - 3 * 60 * 60 * 1000 }]);
    intake(relay, "same words", Date.now());
    expect(relay.history.length).toBe(2);
  });

  test("outside the boot window: identical rapid re-send is KEPT (legacy behaviour preserved)", () => {
    process.env.YOY_REPLAY_GUARD_BOOT_MS = "1"; // uptime already exceeds this in tests
    const relay = mkRelay([{ role: "user", text: "ping", timestamp: Date.now() - 5000 }]);
    const ctx = intake(relay, "ping", Date.now());
    expect(relay.history.length).toBe(2); // appended - guard inactive
    expect(ctx.duplicateIntake).toBeUndefined();
  });

  test("boot window: replay after an assistant reply in between is kept (only ADJACENT last-entry match)", () => {
    process.env.YOY_REPLAY_GUARD_BOOT_MS = "3600000";
    const relay = mkRelay([
      { role: "user", text: "hello", timestamp: Date.now() - 700000 },
      { role: "assistant", text: "hi!", timestamp: Date.now() - 600000 },
    ]);
    intake(relay, "hello", Date.now());
    expect(relay.history.length).toBe(3); // appended: last entry is assistant, not the same user msg
  });
});

describe("relay._processMessage honors duplicateIntake (source shape)", () => {
  test("early return after intake when the replay guard fired", () => {
    // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
    const src = fs.readFileSync(path.resolve(__dirname, "../../chatroom/relay.js"), "utf8");
    expect(src).toContain("_histCtx.duplicateIntake");
    const iIntake = src.indexOf("this._pmHistoryIntake(_histCtx);");
    const iGuard = src.indexOf("if (_histCtx.duplicateIntake)");
    const iBroadcast = src.indexOf("await this.broadcastToDesktop(", iIntake); // first broadcast AFTER intake
    expect(iIntake).toBeGreaterThan(-1);
    expect(iGuard).toBeGreaterThan(iIntake);
    expect(iBroadcast).toBeGreaterThan(iGuard); // guard fires BEFORE any re-broadcast/turn
  });
});
