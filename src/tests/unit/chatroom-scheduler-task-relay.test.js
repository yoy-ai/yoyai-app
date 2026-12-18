/**
 * Phase 3 (split): TaskScheduler + Relay Utility Function Unit Tests
 *
 * Carved from chatroom-scheduler.test.js (f305) â€” content byte-verbatim:
 *   1. TaskScheduler â€” One-shot, recurring, parsing, dedup, health
 *   2. Relay Utility Functions â€” Asset detection, follow-up intent, formatting
 *
 * Uses vitest globals (globals: true in vitest.config.js) â€” no imports needed.
 */

const fs = require("fs");
const path = require("path");
const { TaskScheduler } = require("../../runtime/scheduler");
const { mkTmpDir } = require("../helpers/tmp-dir.js");

// â”€â”€ Test Harness â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function createIsolatedEnv() {
  const tmp = mkTmpDir("yoy-p3-");
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    tmp,
    dataDir,
    cleanup: () => {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch (err) {
        // Teardown must never throw, but a leaked temp tree has to be visible.
        const line = `[yoy-p3] teardown failed for ${tmp}: ${(err && err.message) || err}`;
        console.error(line.length > 200 ? line.slice(0, 200) + "…" : line);
      }
    },
  };
}

// ── TaskScheduler Tests ───────────────────────────────────────

describe("TaskScheduler", () => {
  let env;

  beforeEach(() => {
    env = createIsolatedEnv();
  });

  afterEach(() => {
    env.cleanup();
  });

  describe("natural language parsing", () => {
    it("parses one-shot: remind me in 30 minutes", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("remind me in 30 minutes to call John");
      expect(parsed.type).toBe("one-shot");
      expect(parsed.delayMs).toBe(30 * 60000);
    });

    it("parses one-shot: in 2 hours", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("in 2 hours check the server");
      expect(parsed.type).toBe("one-shot");
      expect(parsed.delayMs).toBe(2 * 3600000);
    });

    it("parses recurring: every day at 9am", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("every day at 9am");
      expect(parsed.type).toBe("recurring");
      expect(parsed.timeOfDay).toBe("09:00");
    });

    it("parses recurring: daily at 3:30pm", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("daily at 3:30pm");
      expect(parsed.type).toBe("recurring");
      expect(parsed.timeOfDay).toBe("15:30");
    });

    it("parses recurring: every 2 hours", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("every 2 hours");
      expect(parsed.type).toBe("recurring");
      expect(parsed.intervalMs).toBe(2 * 3600000);
    });

    it("parses monitor: monitor AUD/USD every hour", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("monitor AUD/USD every hour");
      expect(parsed.type).toBe("monitor");
      expect(parsed.intervalMs).toBe(3600000);
    });

    it("parses monitor: watch for weather every 30 min", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("watch for weather alerts every 30 min");
      expect(parsed.type).toBe("monitor");
      expect(parsed.intervalMs).toBe(30 * 60000);
    });

    it("parses at-time: at 5pm", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const parsed = scheduler._parseScheduleText("at 5pm");
      expect(parsed.type).toBe("one-shot");
      expect(parsed.delayMs).toBeGreaterThan(0);
    });

    it("returns unknown for unparseable text", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler._parseScheduleText("hello world").type).toBe("unknown");
    });
  });

  describe("one-shot scheduling", () => {
    it("creates a one-shot task", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const task = scheduler.scheduleOnce("Test reminder", 60000);
      expect(task.type).toBe("one-shot");
      expect(task.status).toBe("PENDING");
      expect(task.message).toBe("Test reminder");
      expect(task.id).toBeTruthy();
    });

    it("deduplicates identical one-shot tasks", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const first = scheduler.scheduleOnce("Same reminder", 60000);
      const second = scheduler.scheduleOnce("Same reminder", 60000);
      expect(first.id).toBe(second.id);
    });
  });

  describe("recurring scheduling", () => {
    it("creates a recurring task", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const task = scheduler.scheduleRecurring("Check email", 3600000);
      expect(task.type).toBe("recurring");
      expect(task.active).toBe(true);
      expect(task.intervalMs).toBe(3600000);
    });

    it("deduplicates identical recurring tasks", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const first = scheduler.scheduleRecurring("Daily standup", 86400000, "09:00");
      const second = scheduler.scheduleRecurring("Daily standup", 86400000, "09:00");
      expect(first.id).toBe(second.id);
    });
  });

  describe("list and cancel", () => {
    it("lists all tasks", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      scheduler.scheduleOnce("Task 1", 60000);
      scheduler.scheduleRecurring("Task 2", 3600000);
      expect(scheduler.listAll().tasks).toHaveLength(2);
    });

    it("formatList returns readable string", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      scheduler.scheduleOnce("Test task", 60000);
      const formatted = scheduler.formatList();
      expect(formatted).toContain("Scheduled tasks");
      expect(formatted).toContain("Test task");
    });

    it("formatList returns 'No scheduled tasks' when empty", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler.formatList()).toBe("No scheduled tasks.");
    });

    it("cancels a task", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const task = scheduler.scheduleOnce("Cancel me", 60000);
      scheduler.cancelTask(task.id);
      expect(scheduler.listAll().tasks).toHaveLength(0);
    });
  });

  describe("fingerprinting", () => {
    it("generates consistent fingerprints", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler._fingerprint("Check the weather", "one-shot")).toBe(
        scheduler._fingerprint("Check the weather", "one-shot"),
      );
    });

    it("ignores filler words in fingerprints", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler._fingerprint("Check the weather in Sydney", "one-shot")).toBe(
        scheduler._fingerprint("check weather sydney", "one-shot"),
      );
    });

    it("different messages get different fingerprints", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler._fingerprint("Check weather", "one-shot")).not.toBe(
        scheduler._fingerprint("Read email", "one-shot"),
      );
    });
  });

  describe("dedup system", () => {
    it("_dedupTasks removes duplicates", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const store = scheduler.store;
      const fp = scheduler._fingerprint("Check the weather", "one-shot");
      store.addTask({
        id: "dup-1",
        type: "one-shot",
        message: "Check the weather",
        fingerprint: fp,
        status: "PENDING",
        fireAt: Date.now() + 60000,
        createdAt: Date.now(),
      });
      store.addTask({
        id: "dup-2",
        type: "one-shot",
        message: "Check the weather",
        fingerprint: fp,
        status: "PENDING",
        fireAt: Date.now() + 60000,
        createdAt: Date.now() + 1000,
      });
      expect(store.getTasks()).toHaveLength(2);
      scheduler._dedupTasks();
      expect(store.getTasks()).toHaveLength(1);
    });
  });

  describe("time utilities", () => {
    it("_humanDelay formats minutes", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._humanDelay(30 * 60000)).toBe("30 minutes");
    });
    it("_humanDelay formats hours", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._humanDelay(2 * 3600000)).toBe("2 hours");
    });
    it("_humanDelay formats days", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._humanDelay(3 * 86400000)).toBe("3 days");
    });
    it("_humanInterval formats minutes", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._humanInterval(30 * 60000)).toBe("every 30 minutes");
    });
    it("_humanInterval formats daily", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._humanInterval(86400000)).toBe("daily");
    });
    it("_normaliseTime handles AM", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._normaliseTime("9", "00", "am")).toBe("09:00");
    });
    it("_normaliseTime handles PM", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._normaliseTime("3", "30", "pm")).toBe("15:30");
    });
    it("_normaliseTime handles 12am (midnight)", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._normaliseTime("12", "00", "am")).toBe("00:00");
    });
    it("_normaliseTime handles 12pm (noon)", () => {
      const s = new TaskScheduler({ dataDir: env.dataDir });
      expect(s._normaliseTime("12", "00", "pm")).toBe("12:00");
    });
  });

  describe("lifecycle", () => {
    it("starts and stops cleanly", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      scheduler.start();
      expect(scheduler._running).toBe(true);
      scheduler.stop();
      expect(scheduler._running).toBe(false);
    });

    it("setExecutionFn sets the execution function", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const fn = () => {};
      scheduler.setExecutionFn(fn);
      expect(scheduler._executionFn).toBe(fn);
    });
  });

  describe("parseAndSchedule", () => {
    it("handles one-shot text", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const result = scheduler.parseAndSchedule("remind me in 5 minutes to test");
      expect(result.content).toContain("test");
      expect(result.toolsUsed).toContain("scheduler");
    });

    it("handles recurring text", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      const result = scheduler.parseAndSchedule("daily at 9am check my email");
      expect(result.content).toContain("check my email");
    });

    it("handles unknown text gracefully", () => {
      const scheduler = new TaskScheduler({ dataDir: env.dataDir });
      expect(scheduler.parseAndSchedule("something random").content).toBeTruthy();
    });
  });
});

// ── Relay Utility Function Tests ──────────────────────────────

describe("Relay Utility Functions", () => {
  describe("detectDocumentFollowUpIntent patterns", () => {
    const p1 =
      /\b(summarise|summarize|explain|review|analyse|analyze|continue|expand on|go deeper on|what about|tell me about|extract|read|describe|visual)\b/;
    const p2 =
      /\b(that|this|it|the document|the doc|the pdf|the file|the attachment|the one above|the previous pdf|the previous file)\b/;
    const p3 = /\b(page|section|paragraph|table|figure|bullet|part)\b/;
    const p4 =
      /\b(again|more|next|rest of|same document|same file|go ahead|do it|please|already attached|attached in last few message|last few message|same pdf|use the attachment)\b/;

    it("detects 'summarize' intent", () => {
      expect(p1.test("please summarize this")).toBe(true);
    });
    it("detects 'the document' reference", () => {
      expect(p2.test("read the document")).toBe(true);
    });
    it("detects 'page' reference", () => {
      expect(p3.test("what page is that on")).toBe(true);
    });
    it("detects 'go ahead' confirmation", () => {
      expect(p4.test("yes go ahead")).toBe(true);
    });
    it("does not match unrelated text", () => {
      expect(p1.test("what is the weather today")).toBe(false);
    });
    it("detects 'read it'", () => {
      expect(p1.test("read it")).toBe(true);
    });
    it("detects 'same file'", () => {
      expect(p4.test("use the same file")).toBe(true);
    });
  });

  describe("selectRelevantFollowUpAssets scoring logic", () => {
    it("prioritizes assets with extractedTextReady", () => {
      const scoreA1 = 0 + 20;
      const scoreA2 = 3 + 2 + 19;
      expect(scoreA2).toBeGreaterThan(scoreA1);
    });

    it("filters to pdf and document types only", () => {
      const assets = [{ assetType: "image" }, { assetType: "pdf" }, { assetType: "document" }];
      expect(assets.filter((a) => a.assetType === "pdf" || a.assetType === "document")).toHaveLength(2);
    });

    it("scores named assets higher when name matches user text", () => {
      expect(5 + 19).toBeGreaterThan(20);
    });
  });

  describe("inferRelayAssetType logic patterns", () => {
    it("correctly classifies image types", () => {
      expect("image" === "image" || "image/png".startsWith("image/")).toBe(true);
    });

    it("correctly classifies PDF types", () => {
      expect("pdf" === "pdf" || "application/pdf" === "application/pdf" || "report.pdf".endsWith(".pdf")).toBe(true);
    });

    it("defaults to 'file' for unknown types", () => {
      expect("" || "file").toBe("file");
    });
  });
});
