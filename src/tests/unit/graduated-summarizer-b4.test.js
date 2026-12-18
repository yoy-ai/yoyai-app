/**
 * graduated-summarizer-b4.test.js — B4: GraduatedSummarizer disk write-back
 *
 * Proves the two new capabilities:
 *   1. buildCompactedHistory() folds older + compressed zones into ONE summary
 *      message and keeps the newest FULL messages raw (bounded retention).
 *   2. writeBackHistory() persists atomically (.tmp → rename), rotates backups,
 *      and refuses empty / non-shrinking writes (no data-loss, no growth).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

describe("B4 — GraduatedSummarizer disk write-back", () => {
  let gs;
  let tmpDir;

  beforeEach(() => {
    gs = new GraduatedSummarizer();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gs-b4-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (e) {
      // Bounded, attributed: a leaked gs-b4-* sandbox must not surface later as an
      // UNRELATED test failing on polluted tmp state.
      console.error("[gs-b4] tmp cleanup failed: " + String((e && e.message) || e).slice(0, 200));
    }
  });

  it("buildCompactedHistory folds older messages into ONE summary and keeps recent FULL", () => {
    // Real flow order: oldest first → compressed (old), newest last → FULL.
    const older = [];
    for (let i = 0; i < 10; i++) {
      older.push({
        role: "user",
        text: "old compressed " + i,
        content: "old compressed " + i,
        timestamp: 500 + i,
        _tier: TIERS.CONDENSED,
      });
    }
    const full = [];
    for (let i = 0; i < 40; i++) {
      full.push({
        role: i % 2 ? "assistant" : "user",
        text: "full msg " + i,
        content: "full msg " + i,
        timestamp: 1000 + i,
        _tier: TIERS.FULL,
      });
    }

    const res = gs.buildCompactedHistory([...older, ...full], { keepRecent: 30, topicId: "home" });

    // 10 older compressed + 10 folded FULL (40 - 30 kept) = 20 folded
    expect(res.foldedCount).toBe(20);
    expect(res.keptRecent).toBe(30);
    expect(res.compacted.length).toBe(31); // 1 summary + 30 kept
    expect(res.compacted[0]._gsSummary).toBe(true);
    expect(res.compacted[0].text).toContain("Graduated summary");
    expect(res.compacted[0]._gsTopic).toBe("home");
    // Internal _tier bookkeeping must NOT leak to disk
    expect(res.compacted.some((m) => "_tier" in m)).toBe(false);
    // Schema preserved: role + text + timestamp survive
    expect(res.compacted[1].role).toBeDefined();
    expect(typeof res.compacted[1].text).toBe("string");
    expect(typeof res.compacted[1].timestamp).toBe("number");
  });

  it("buildCompactedHistory is a no-op (0 folded) when history is all recent FULL", () => {
    const full = Array.from({ length: 5 }, (_, i) => ({
      role: "user",
      text: "m" + i,
      content: "m" + i,
      timestamp: i,
      _tier: TIERS.FULL,
    }));
    const res = gs.buildCompactedHistory(full, { keepRecent: 30 });
    expect(res.foldedCount).toBe(0);
    expect(res.summaryMessage).toBe(null);
    expect(res.compacted.length).toBe(5);
  });

  it("writeBackHistory persists atomically, shrinks the file, and rotates backup.1", () => {
    const histFile = path.join(tmpDir, "history.json");
    const big = {
      messages: Array.from({ length: 300 }, (_, i) => ({
        role: "user",
        text: "x".repeat(250) + " " + i,
        timestamp: i,
      })),
      savedAt: "old",
    };
    fs.writeFileSync(histFile, JSON.stringify(big, null, 2), "utf8");
    const before = fs.statSync(histFile).size;

    const compacted = [{ role: "assistant", text: "folded summary", timestamp: 1, _gsSummary: true }];
    const r = gs.writeBackHistory({ historyFile: histFile, compacted });

    expect(r.ok).toBe(true);
    expect(r.reason).toBe("compacted");
    expect(r.bytesAfter).toBeLessThan(r.bytesBefore);
    expect(r.bytesBefore).toBe(before);
    // Backup of the original must exist
    expect(fs.existsSync(histFile + ".backup.1")).toBe(true);
    const bak = JSON.parse(fs.readFileSync(histFile + ".backup.1", "utf8"));
    expect(bak.messages.length).toBe(300);
    // Live file is the compacted, valid JSON
    const out = JSON.parse(fs.readFileSync(histFile, "utf8"));
    expect(out.messages.length).toBe(1);
    expect(out.compacted).toBe(true);
    // No temp file left behind
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes(".tmp."));
    expect(leftovers.length).toBe(0);
  });

  it("writeBackHistory refuses empty input and non-shrinking writes (no data loss / no growth)", () => {
    const histFile = path.join(tmpDir, "history.json");
    // empty compacted → refused
    expect(gs.writeBackHistory({ historyFile: histFile, compacted: [] }).ok).toBe(false);
    expect(gs.writeBackHistory({ historyFile: histFile, compacted: [] }).reason).toBe("empty-or-invalid-input");
    // existing tiny file, compacted larger → no-reduction
    fs.writeFileSync(histFile, JSON.stringify({ messages: [] }, null, 2), "utf8");
    const growth = Array.from({ length: 50 }, (_, i) => ({ role: "user", text: "y".repeat(300), timestamp: i }));
    const r = gs.writeBackHistory({ historyFile: histFile, compacted: growth });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no-reduction");
    // original file untouched
    const out = JSON.parse(fs.readFileSync(histFile, "utf8"));
    expect(out.messages.length).toBe(0);
  });

  it("writeBackHistory creates the topic directory when missing", () => {
    const histFile = path.join(tmpDir, "brand-new-topic", "history.json");
    const compacted = [{ role: "assistant", text: "s", timestamp: 1 }];
    const r = gs.writeBackHistory({ historyFile: histFile, compacted });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(histFile)).toBe(true);
  });
});
