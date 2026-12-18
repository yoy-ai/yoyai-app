// telegram-poll-supervisor.test.js
// D-Series hotfix (2026-10-13): Telegram poll self-healing watchdog.
// Root cause of the 2026-10-13 stall: recovery relied on a FRAGILE one-shot
// 60s timer whose restart condition (this.initialized && !this._polling) could
// fail once and leave the bot permanently dead with NO supervisor enforcing
// the invariant "initialized => polling must be running".
const fs = require("fs");
const path = require("path");

const srcPath = path.join(__dirname, "..", "..", "chatroom", "telegram.js");
const src = fs.readFileSync(srcPath, "utf8");

describe("Telegram poll supervisor (self-healing watchdog)", () => {
  test("watchdog methods exist in source", () => {
    expect(src).toMatch(/_startPollWatchdog\s*\(/);
    expect(src).toMatch(/_stopPollWatchdog\s*\(/);
    expect(src).toMatch(/_needsPollRestart\s*\(/);
  });

  test("watchdog uses a recurring interval (not a fragile one-shot)", () => {
    const idx = src.indexOf("_startPollWatchdog() {");
    const body = src.slice(idx, idx + 500);
    expect(body).toMatch(/setInterval\s*\(/);
  });

  test("startPolling arms watchdog + clears stale recovery timer", () => {
    const idx = src.indexOf("startPolling() {");
    const body = src.slice(idx, idx + 700);
    expect(body).toMatch(/_startPollWatchdog/);
    expect(body).toMatch(/clearTimeout\(\s*this\._networkRecoveryTimer/);
  });

  test("stop() clears watchdog + recovery timer", () => {
    const idx = src.indexOf("  stop() {");
    const body = src.slice(idx, idx + 600);
    expect(body).toMatch(/_stopPollWatchdog/);
    expect(body).toMatch(/clearTimeout\(\s*this\._networkRecoveryTimer/);
  });

  // pass8-deep: the 10-minute conflict-recovery timer used to be anonymous, so
  // stop()/restart() could not cancel it and it resurrected polling after the
  // user disconnected Telegram. Behavioural guard below.
  test("stop() cancels a pending conflict-recovery timer", () => {
    const mod = require("../../chatroom/telegram.js");
    const h = new mod.TelegramHandler();
    let fired = false;
    h._conflictRecoveryTimer = setTimeout(() => {
      fired = true;
    }, 50);
    h.initialized = true;
    h._polling = true;
    h._saveOffsetCheckpoint = () => {};
    h.stop();
    expect(h._conflictRecoveryTimer).toBe(null);
    return new Promise((r) =>
      setTimeout(() => {
        expect(fired).toBe(false);
        r();
      }, 120),
    );
  });

  test("_needsPollRestart() logic — behavioural", () => {
    const mod = require("../../chatroom/telegram.js");
    const TelegramHandler = mod.TelegramHandler;
    const h = new TelegramHandler();
    // stalled: initialized, not polling, no pending recovery timer -> MUST restart
    h.initialized = true;
    h._polling = false;
    h._networkRecoveryTimer = null;
    expect(h._needsPollRestart()).toBe(true);
    // healthy: polling running -> leave alone
    h._polling = true;
    expect(h._needsPollRestart()).toBe(false);
    // not initialized (shutdown) -> leave alone
    h.initialized = false;
    h._polling = false;
    expect(h._needsPollRestart()).toBe(false);
    // recovery already scheduled -> don't double-start
    h.initialized = true;
    h._networkRecoveryTimer = setTimeout(() => {}, 99999);
    expect(h._needsPollRestart()).toBe(false);
    clearTimeout(h._networkRecoveryTimer);
  });
});
