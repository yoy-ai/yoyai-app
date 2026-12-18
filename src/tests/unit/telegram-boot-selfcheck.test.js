/**
 * Telegram boot self-check (2026-12-02, Boss: "fix all").
 *
 * Real incident: two fleet instances lost their `channels.telegram` block and the bot simply never
 * started. The only trace was `logger.debug("[Telegram] Not configured or disabled")` — identical to
 * a deliberately-off instance, invisible at default log level. Nobody knew until messages stopped
 * arriving, which is the worst possible detection channel.
 *
 * The rule these pins enforce: silence is only allowed when there is genuinely nothing to start.
 * If a bot token exists ANYWHERE (either config shape, or the env), a refusal must be a WARN with
 * the reason and the fix, and the instance must expose it as `initIssue` for diagnostics.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = join(ROOT, "src/chatroom/telegram.js");
const src = readFileSync(SRC, "utf8");

const { TelegramHandler } = require(SRC);
// telegram.js uses a MODULE-LEVEL logger (require("../runtime/logger.js")), not an injected one —
// so the test has to spy on that module's methods. Passing a fake into the constructor proved
// nothing and the first run of this file failed for exactly that reason.
const appLogger = require(join(ROOT, "src/runtime/logger.js"));

function make() {
  return new TelegramHandler();
}

describe("Telegram boot self-check — a refusal to start is never silent", () => {
  let logger;
  beforeEach(() => {
    logger = {
      debug: vi.spyOn(appLogger, "debug").mockImplementation(() => {}),
      info: vi.spyOn(appLogger, "info").mockImplementation(() => {}),
      warn: vi.spyOn(appLogger, "warn").mockImplementation(() => {}),
      error: vi.spyOn(appLogger, "error").mockImplementation(() => {}),
    };
  });

  it("nothing configured at all stays quiet (debug only) — a real 'off' must not nag", () => {
    const h = make();
    h.init({ channel: { enabled: false } }, {});
    expect(logger.warn).not.toHaveBeenCalled();
    expect(h.initIssue).toBeNull();
  });

  it("token present but enabled=false WARNS with the reason and the fix", () => {
    const h = make();
    h.init({ channels: { telegram: { enabled: false, botToken: "123456:ABC", chatId: "6805174532" } } }, {});
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const msg = logger.warn.mock.calls[0][0];
    expect(msg).toContain("NOT STARTED");
    expect(msg).toContain("enabled is false");
    expect(msg).toContain("channels.telegram.chatId");
    expect(h.initIssue).toBeTruthy();
    expect(h.initIssue.reason).toContain("enabled is false");
  });

  it("token present in the LEGACY shape but no canonical block WARNS (the lost-block case)", () => {
    const h = make();
    // canonical shape missing entirely — the exact state the two fleet instances were in
    h.init({ channel: { enabled: false, botToken: "123456:ABC" } }, {});
    const msgs = logger.warn.mock.calls.map((c) => String(c[0]));
    // other boot warnings may also fire here; the contract is that NOT STARTED is among them
    expect(msgs.some((m) => m.includes("NOT STARTED"))).toBe(true);
    expect(h.initIssue.reason).toMatch(/missing|disabled|enabled/);
  });

  it("a token via TELEGRAM_BOT_TOKEN also counts as 'there is something to start'", () => {
    const prev = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = "999999:ENV";
    try {
      const h = make();
      h.init({ channel: { enabled: false } }, {});
      expect(logger.warn).toHaveBeenCalled();
      expect(h.initIssue).toBeTruthy();
    } finally {
      if (prev === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = prev;
    }
  });

  it("the old silent path is gone — no bare debug-only early return remains", () => {
    // the debug line may still exist for the genuinely-unconfigured case, but it must not be the
    // ONLY outcome: the branch has to have a token check and a warning in it.
    const branch = src.slice(src.indexOf("if (!telegramConfig?.enabled || !telegramConfig.botToken)"));
    const body = branch.slice(0, branch.indexOf("this.botToken ="));
    expect(body).toContain("logger.warn");
    expect(body).toContain("_anyToken");
    expect(body).toContain("initIssue");
  });
});
