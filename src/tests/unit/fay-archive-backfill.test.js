import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const backfill = require("../../runtime/sdk/archive-backfill.js");
const projection = require("../../runtime/sdk/history-projection.js");

const tmpDir = () => mkTmpDir("arc-backfill-");

function writeCorpus(dir, name, rows) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  return file;
}

function isoDay(offset) {
  return new Date(Date.UTC(2026, 0, 1 + offset, 10, 0, 0)).toISOString();
}

describe("V6 P4-b archive backfill", () => {
  let dir;
  let topicsRoot;

  beforeEach(() => {
    dir = tmpDir();
    topicsRoot = path.join(dir, "topics");
    fs.mkdirSync(path.join(topicsRoot, "home"), { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_e) {
      /* best effort */
    }
  });

  it("converts a corpus row into a user+assistant pair stamped ts and ts+1", () => {
    const msgs = backfill.corpusRowToMessages({
      timestamp: "2026-11-03T10:00:00.000Z",
      user: "hello boss",
      assistant: "hi there",
    });
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].text).toBe("hello boss");
    expect(msgs[1].role).toBe("assistant");
    expect(msgs[1].ts).toBe(msgs[0].ts + 1);
  });

  it("drops rows with an unusable timestamp", () => {
    expect(backfill.corpusRowToMessages({ timestamp: "not-a-date", user: "x" })).toHaveLength(0);
    expect(backfill.corpusRowToMessages({ user: "x" })).toHaveLength(0);
    expect(backfill.corpusRowToMessages(null)).toHaveLength(0);
  });

  it("never lets image/binary payloads into the archive", () => {
    const msgs = backfill.corpusRowToMessages({
      timestamp: "2026-10-01T00:00:00.000Z",
      user: "look at this",
      assistant: `here: data:image/png;base64,${"A".repeat(500)}`,
    });
    for (const m of msgs) {
      expect(m.text).not.toMatch(/data:image/);
      expect(m.text).not.toMatch(/base64,[A-Za-z0-9+/=]{40,}/);
    }
  });

  it("skips empty sides of a pair", () => {
    const onlyUser = backfill.corpusRowToMessages({ timestamp: "2026-10-01T00:00:00.000Z", user: "hi" });
    expect(onlyUser).toHaveLength(1);
    expect(onlyUser[0].role).toBe("user");
  });

  it("dry run builds messages but never writes", () => {
    const corpus = writeCorpus(dir, "desktop.jsonl", [
      { timestamp: isoDay(0), user: "a", assistant: "b" },
      { timestamp: isoDay(1), user: "c", assistant: "d" },
    ]);
    const report = backfill.backfillFromCorpus({
      topicsRoot,
      topicId: "home",
      corpusFiles: [corpus],
      dryRun: true,
    });
    expect(report.messagesBuilt).toBe(4);
    expect(report.appended).toBe(0);
    expect(projection.readArchive(topicsRoot, "home")).toHaveLength(0);
  });

  it("appends records and is idempotent on re-run", () => {
    const corpus = writeCorpus(dir, "desktop.jsonl", [
      { timestamp: isoDay(0), user: "first", assistant: "reply one" },
      { timestamp: isoDay(1), user: "second", assistant: "reply two" },
    ]);
    const opts = { topicsRoot, topicId: "home", corpusFiles: [corpus] };

    const first = backfill.backfillFromCorpus(opts);
    expect(first.appended).toBe(4);
    expect(projection.readArchive(topicsRoot, "home")).toHaveLength(4);

    const second = backfill.backfillFromCorpus(opts);
    expect(second.appended).toBe(0);
    expect(second.skippedDuplicates).toBe(4);
    expect(projection.readArchive(topicsRoot, "home")).toHaveLength(4);
  });

  it("merges two corpora and keeps the archive sorted by ts", () => {
    const older = writeCorpus(dir, "telegram.jsonl", [{ timestamp: isoDay(0), user: "old", assistant: "old reply" }]);
    const newer = writeCorpus(dir, "desktop.jsonl", [{ timestamp: isoDay(5), user: "new", assistant: "new reply" }]);
    backfill.backfillFromCorpus({ topicsRoot, topicId: "home", corpusFiles: [newer, older] });
    const rows = projection.readArchive(topicsRoot, "home");
    expect(rows).toHaveLength(4);
    const tss = rows.map((r) => r.ts);
    expect([...tss].sort((a, b) => a - b)).toEqual(tss);
    expect(rows[0].text).toBe("old");
    expect(rows[rows.length - 1].text).toBe("new reply");
  });

  it("honours beforeTs so already-archived windows are not replayed", () => {
    const corpus = writeCorpus(dir, "desktop.jsonl", [
      { timestamp: isoDay(0), user: "early", assistant: "early reply" },
      { timestamp: isoDay(9), user: "late", assistant: "late reply" },
    ]);
    const report = backfill.backfillFromCorpus({
      topicsRoot,
      topicId: "home",
      corpusFiles: [corpus],
      beforeTs: Date.parse(isoDay(5)),
    });
    expect(report.messagesBuilt).toBe(2);
    const rows = projection.readArchive(topicsRoot, "home");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.text.startsWith("early"))).toBe(true);
  });

  it("reports an error instead of throwing when inputs are missing", () => {
    expect(backfill.backfillFromCorpus({}).error).toBe("missing-topicsRoot-or-topicId");
    expect(backfill.backfillFromCorpus({ topicsRoot, topicId: "home", corpusFiles: [] }).error).toBe("no-corpus-files");
  });

  it("preserves the existing archive when backfilling older history", () => {
    const live = [{ ts: Date.parse(isoDay(20)), role: "user", text: "live record" }];
    projection.appendToArchive(
      topicsRoot,
      "home",
      live.map((m) => ({ ...m, timestamp: m.ts })),
    );

    const corpus = writeCorpus(dir, "desktop.jsonl", [
      { timestamp: isoDay(1), user: "ancient", assistant: "old reply" },
    ]);
    backfill.backfillFromCorpus({ topicsRoot, topicId: "home", corpusFiles: [corpus] });

    const rows = projection.readArchive(topicsRoot, "home");
    expect(rows).toHaveLength(3);
    expect(rows.some((r) => r.text === "live record")).toBe(true);
    expect(rows[0].text).toBe("ancient");
  });
});
