"use strict";
// [guard-drift re-anchor 2026-12-23 — PR #5463 briefing catch-up + hot-reload] src/runtime/routine-agent/morning-briefing.js touched (catch-up window / config hot-reload); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * G6 (2026-12-22) — Morning briefing's email section MUST be a hard read.
 *
 * Bug this pins:
 *   `_buildBriefingPrompt()` only *hinted* the LLM:
 *     "0. 📧 Email Inbox — Use email_summary and email_classify tools if available..."
 *   If that turn didn't call the tool, the morning briefing had NO email
 *   section at all — even when EmailMemory already indexes every synced
 *   thread (open items, participants, topics, decisions).
 *
 * Fix: `_buildEmailHardRead()` reads the EmailMemory index
 * (`global.__emailMemory`: openItems() + recentThreads()) at briefing time
 * and embeds the real open items and recent threads into the prompt.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC = fs.readFileSync(path.join(REPO, "src/runtime/routine-agent/morning-briefing.js"), "utf8");

describe("G6 — morning briefing email is hard-read", () => {
  it("defines _buildEmailHardRead and reads the EmailMemory index", () => {
    expect(SRC).toMatch(/async function _buildEmailHardRead\s*\(/);
    expect(SRC).toMatch(/global\.__emailMemory/);
    expect(SRC).toMatch(/mem\.openItems\s*\(/);
    expect(SRC).toMatch(/mem\.recentThreads\s*\(/);
  });

  it("awaits the email hard read inside triggerMorningBriefing and passes it to the prompt", () => {
    expect(SRC).toMatch(/await _buildEmailHardRead\s*\(/);
    expect(SRC).toMatch(/_buildBriefingPrompt\s*\(\s*calendarBlock\s*,\s*emailBlock\s*,\s*slot\s*\)/);
    expect(SRC).toMatch(/_buildBriefingPrompt\s*\(\s*calendarBlock\s*,\s*emailFinal\s*,\s*slot\s*\)/);
  });

  it("embeds open items + recent threads into the fired prompt (deterministic, no tool call needed)", async () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");

    let captured = null;
    global.__emailMemory = {
      stats: () => ({ contacts: 2, threads: 1, processed: 3, updatedAt: new Date().toISOString() }),
      openItems: () => [
        {
          kind: "ask",
          address: "certum@example.com",
          text: "Sign and return the refund form",
          at: new Date(Date.now() - 2 * 86400000).toISOString(),
          threadKey: "certum",
        },
      ],
      recentThreads: () => [
        {
          key: "certum",
          subject: "Refund request EUR 379",
          participants: ["certum@example.com"],
          messages: 4,
          lastSeen: new Date().toISOString(),
          topics: ["refund"],
        },
      ],
    };

    try {
      mod.initMorningBriefing({
        // enabled:false so no timer is armed
        config: { proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
        executionFn: async (t) => {
          captured = t;
          return { ok: true };
        },
      });

      const r = await mod.triggerMorningBriefing();
      expect(r.success).toBe(true);
      expect(captured).toBeTruthy();
      const prompt = String(captured.prompt || "");
      expect(prompt).toContain("hard data read at briefing time");
      expect(prompt).toContain("Refund request EUR 379");
      expect(prompt).toContain("Sign and return the refund form");
    } finally {
      delete global.__emailMemory;
      mod.shutdown();
    }
  });

  it("falls back to the tool hint when no email memory is wired", async () => {
    const mod = require("../../runtime/routine-agent/morning-briefing.js");

    let captured = null;
    try {
      mod.initMorningBriefing({
        config: { proactive: { morningBriefing: { enabled: false, hour: 7, minute: 0 } } },
        executionFn: async (t) => {
          captured = t;
          return { ok: true };
        },
      });

      await mod.triggerMorningBriefing();
      const prompt = String(captured && captured.prompt);
      expect(prompt).toContain("Use email_summary and email_classify tools if available");
    } finally {
      mod.shutdown();
    }
  });
});
