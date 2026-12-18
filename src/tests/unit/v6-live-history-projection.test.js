import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const hp = require("../../runtime/sdk/history-projection");
const live = require("../../runtime/sdk/live-history-projection");

describe("V6 live history projection wiring", () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-live-projection-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
  });
  afterEach(() => {
    delete process.env.YOY_HISTORY_PROJECTION;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("archives both user and assistant turns and emits a resolvable V5 card", () => {
    const topicContext = { id: "HOME" };
    const messages = [
      { role: "user", timestamp: 1_700_000_000_000, content: "決定採用 archive-first，保留重要 facts。" },
      {
        role: "assistant",
        timestamp: 1_700_000_001_000,
        content: "已完成，src/runtime/sdk/history-projection.js 已接線。",
      },
    ];
    const result = live.archiveAndBuildCard({ dataDir: tmp, topicContext, messages });
    expect(result.archived).toBe(true);
    expect(result.card).toContain("[[CARD HOME #0-1");
    expect(result.card).toContain("recall_original(");
    const rows = hp.readArchive(path.join(tmp, "topics"), "HOME");
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
  });

  it("rehydrates from the permanent archive and never includes binary payload", () => {
    const topicContext = { id: "HOME" };
    live.archiveAndBuildCard({
      dataDir: tmp,
      topicContext,
      messages: [
        { role: "user", timestamp: 1, content: "old decision " + "x".repeat(400) },
        { role: "assistant", timestamp: 2, content: "reply " + "y".repeat(400) },
        { role: "user", timestamp: 3, content: "image data:image/png;base64," + "QUJD".repeat(300) },
      ],
    });
    const small = live.projectForTurn({ dataDir: tmp, topicContext, budgetTokens: 80 });
    const large = live.projectForTurn({ dataDir: tmp, topicContext, budgetTokens: 800 });
    expect(small.archiveRecords).toBe(3);
    expect(large.archiveRecords).toBe(3);
    expect(large.messages.length).toBeGreaterThanOrEqual(small.messages.length);
    expect(JSON.stringify(large.messages)).not.toContain("QUJDQUJD");
  });

  it("fails closed when topic context is missing", () => {
    expect(live.archiveAndBuildCard({ dataDir: tmp, topicContext: null, messages: [] }).archived).toBe(false);
    expect(live.projectForTurn({ dataDir: tmp, topicContext: null, budgetTokens: 100 })).toBeNull();
  });
});
