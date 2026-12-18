// W1117 — typing indicator must be observable and must not stack.
// 2026-11-13: Boss reported "no typing indicator any more". The code had not
// changed; the Telegram transport was timing out (127 poll timeouts measured on
// Brian in one day) and sendTyping's catch was completely silent, so nothing in
// any log ever recorded that the indicator was failing.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.resolve(here, "../../chatroom/telegram.js"), "utf8");

// scope the assertions to the sendTyping method body (the file has other
// legitimate non-fatal catches elsewhere)
const start = src.indexOf("async sendTyping(chatId)");
const end = src.indexOf("_startTyping", start);
const sendTypingBody = src.slice(start, end > 0 ? end : start + 2000);

describe("W1117 telegram typing observability", () => {
  it("no longer swallows the failure silently", () => {
    expect(sendTypingBody).not.toContain("/* non-fatal */");
    expect(sendTypingBody).toContain("[Telegram] typing indicator failed");
  });

  it("warns at most once per minute (no log storm every 4s)", () => {
    expect(src).toContain("_typingWarnAt");
    expect(src).toContain("60000");
  });

  it("is single-flight — a 4s interval cannot stack over a 10s timeout", () => {
    expect(src).toContain("_typingInFlight");
    expect(src).toMatch(/if \(this\._typingInFlight\) return;/);
  });

  it("resets the failure counter on success", () => {
    expect(src).toContain("this._typingFails = 0;");
  });

  it("still refreshes every 4 seconds and stops on _stopTyping", () => {
    expect(src).toContain("setInterval(() => this.sendTyping(chatId), 4000)");
    expect(src).toContain("clearInterval(this._typingInterval)");
  });
});
