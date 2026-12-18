/**
 * Chat-history retention across restart (2026-11-18).
 *
 * WHY THIS TEST EXISTS
 * Boss restarted the app and the chat transcript was not "up to date" — my own
 * replies were gone. Root cause measured on the live profile:
 *   - profile/yoy-link-history.json held exactly 100 entries (HISTORY_DESKTOP_LIMIT),
 *   - 49 of them were exactly 1500 bytes (text.substring(0, 1500)),
 * because _addToHistory trimmed the in-memory array to 100 and _debounceSaveHistory
 * wrote that TRIMMED array straight back to disk. Every restart therefore deleted
 * everything older than message #100, permanently.
 *
 * PINS
 *  A: a reply longer than 1500 chars is stored whole (up to HISTORY_TEXT_CAP)
 *  B: the on-disk archive keeps MORE than the 100-message render buffer
 *  C: after a restart the archive is restored, while the buffer stays bounded at 100
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { YOYLinkHandler } = require("../../chatroom/yoy-link.js");

function tmpHistoryPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoylink-retention-"));
  return path.join(dir, "yoy-link-history.json");
}

async function flushSave(handler) {
  handler._debounceSaveHistory();
  await new Promise((r) => setTimeout(r, 2300));
}

describe("chat history retention across restart", () => {
  it("A: keeps a long assistant reply intact (no 1500-char clip)", async () => {
    const handler = new YOYLinkHandler();
    handler._historyPath = tmpHistoryPath();
    const long = "B".repeat(4000);
    handler._addToHistory("assistant", long, null, "home");
    await flushSave(handler);

    const written = JSON.parse(fs.readFileSync(handler._historyPath, "utf8"));
    expect(written).toHaveLength(1);
    expect(written[0].text.length).toBe(4000);
  }, 15000);

  it("B+C: disk archive outlives the 100-message buffer and is restored after restart", async () => {
    const historyPath = tmpHistoryPath();
    const first = new YOYLinkHandler();
    first._historyPath = historyPath;

    for (let i = 0; i < 150; i++) {
      first._addToHistory(i % 2 ? "assistant" : "user", `msg-${i}`, null, "home");
    }
    await flushSave(first);

    const written = JSON.parse(fs.readFileSync(historyPath, "utf8"));
    expect(written.length).toBe(150); // archive is NOT trimmed to the 100-msg buffer
    expect(written[0].text).toBe("msg-0");
    expect(written[149].text).toBe("msg-149");

    // "restart": fresh handler reading the same file
    const second = new YOYLinkHandler();
    second._historyPath = historyPath;
    second._loadHistoryFromDisk();

    expect(second._chatArchive.length).toBe(150); // full transcript survives
    expect(second._chatHistory.length).toBe(100); // render/push buffer stays bounded
    expect(second._chatHistory[0].text).toBe("msg-50"); // buffer = archive tail
    expect(second._chatHistory[99].text).toBe("msg-149");
  }, 20000);
});
