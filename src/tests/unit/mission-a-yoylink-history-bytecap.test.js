/**
 * Mission A follow-up (2026-11-13) — yoy-link desktop history BYTE BUDGET pin.
 *
 * WHY THIS TEST EXISTS
 * The desktop chat history (yoy-link `_chatHistory`) was bounded by COUNT only
 * (HISTORY_DESKTOP_LIMIT = 100). One message can carry a data-URI attachment, so
 * a 100-message buffer re-serialized on every 2s debounce had no effective disk
 * ceiling (~50MB at 500KB/media). The cap now runs on the WRITE set via
 * runtime/history-cap.capHistoryBytes — the single eviction implementation.
 *
 * PINS
 *  A: oversized history is evicted on write (file stays near the budget)
 *  B: the bare-ARRAY on-disk format is preserved (phone loader depends on it)
 *  C: small histories are untouched (no eviction, no message loss)
 *  D: fail-open — a cap failure must never stop the save
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

function tmpHistoryPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoylink-cap-"));
  return path.join(dir, "chat_history.json");
}

function bigMessages(n, bytesEach) {
  const filler = "A".repeat(bytesEach);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ role: i % 2 ? "assistant" : "user", text: `msg-${i}-${filler}`, ts: 1700000000000 + i });
  }
  return out;
}

async function flushSave(handler) {
  handler._debounceSaveHistory();
  // Debounce is 2000ms; wait it out with real timers (kept short by design).
  await new Promise((r) => setTimeout(r, 2300));
}

describe("Mission A — yoy-link desktop history byte cap", () => {
  it("A: evicts oldest messages so the written file stays near the byte budget", async () => {
    const handler = new YOYLinkHandler();
    handler._historyPath = tmpHistoryPath();
    // ~100 messages x 100KB = ~10MB of JSON — far past the 2MB budget.
    handler._chatHistory = bigMessages(100, 100 * 1024);

    await flushSave(handler);

    const written = JSON.parse(fs.readFileSync(handler._historyPath, "utf8"));
    const bytes = fs.statSync(handler._historyPath).size;
    expect(Array.isArray(written)).toBe(true);
    expect(written.length).toBeLessThan(100); // eviction happened
    expect(written.length).toBeGreaterThanOrEqual(12); // MIN_KEEP floor respected
    expect(bytes).toBeLessThan(3 * 1024 * 1024); // near budget, not 10MB
  }, 15000);

  it("B: on-disk format stays a bare array (phone loader contract)", async () => {
    const handler = new YOYLinkHandler();
    handler._historyPath = tmpHistoryPath();
    handler._chatHistory = bigMessages(40, 80 * 1024);

    await flushSave(handler);

    const written = JSON.parse(fs.readFileSync(handler._historyPath, "utf8"));
    expect(Array.isArray(written)).toBe(true);
    // entries keep the `ts` field yoy-link uses (never renamed to timestamp)
    expect(written[0]).toHaveProperty("ts");
    expect(written[0]).not.toHaveProperty("timestamp");
  }, 15000);

  it("C: a small history is written verbatim — zero eviction", async () => {
    const handler = new YOYLinkHandler();
    handler._historyPath = tmpHistoryPath();
    handler._chatHistory = bigMessages(5, 100);

    await flushSave(handler);

    const written = JSON.parse(fs.readFileSync(handler._historyPath, "utf8"));
    expect(written).toHaveLength(5);
    expect(written[4].text).toBe("msg-4-" + "A".repeat(100));
  }, 15000);

  it("D: fail-open — the save still lands when the cap helper throws", async () => {
    const capMod = require("../../runtime/history-cap");
    const original = capMod.capHistoryBytes;
    capMod.capHistoryBytes = () => {
      throw new Error("cap boom");
    };
    try {
      const handler = new YOYLinkHandler();
      handler._historyPath = tmpHistoryPath();
      handler._chatHistory = bigMessages(3, 50);

      await flushSave(handler);

      const written = JSON.parse(fs.readFileSync(handler._historyPath, "utf8"));
      expect(written).toHaveLength(3);
    } finally {
      capMod.capHistoryBytes = original;
    }
  }, 15000);
});
