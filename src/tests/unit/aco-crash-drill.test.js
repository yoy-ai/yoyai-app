import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { freshHistoryProjection as freshRequire, prose } from "../helpers/history-projection-fresh.js";

function makeMsgs(n, textLen, baseTs = 1_700_000_000_000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      timestamp: baseTs + i * 60_000,
      content: prose("msg" + i + " ", textLen),
    });
  }
  return out;
}

describe("V6 P7 — crash drill (the archive is the truth, even mid-write)", () => {
  let tmp, hp, hist, arcFile;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hp-crash-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
    hp = freshRequire();
    hist = path.join(tmp, "home", "history.json");
    arcFile = path.join(tmp, "home", "archive.jsonl");
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      // tmp cleanup must never fail the shard — but it must not vanish either
      process.stderr.write(`[aco-crash-drill] tmp cleanup failed: ${String(e && e.message).slice(0, 200)}\n`);
    }
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("a torn last line (crash mid-append) is skipped, not fatal, and stays appendable", () => {
    const msgs = makeMsgs(10, 120);
    hp.appendToArchive(tmp, "home", msgs);
    // simulate a process killed halfway through writing a line
    fs.appendFileSync(arcFile, '{"ts":1700000000000,"role":"user","text":"half a mes');

    const rows = hp.readArchive(tmp, "home");
    expect(rows.length).toBe(10); // torn line ignored

    const more = hp.appendToArchive(tmp, "home", makeMsgs(2, 120, 1_700_000_100_000));
    expect(more.ok).toBe(true);
    expect(more.appended).toBe(2);
    expect(hp.readArchive(tmp, "home").length).toBe(12); // appended past the tear
  });

  it("crash after archive append but BEFORE fold still loses nothing", () => {
    const msgs = makeMsgs(40, 300);
    // archive written (P0 step 1) ...
    hp.appendToArchive(tmp, "home", msgs);
    // ... then the process dies before history.json is compacted: history on
    // disk is still the full, untouched log.
    fs.mkdirSync(path.dirname(hist), { recursive: true });
    fs.writeFileSync(hist, JSON.stringify({ messages: msgs, savedAt: new Date().toISOString() }), "utf8");

    const v = hp.verify(tmp, "home", hist);
    expect(v.ok).toBe(true);
    expect(v.archiveRecords).toBe(40);

    const re = hp.rehydrate(tmp, "home", 826_500);
    expect(re.archiveRecords).toBe(40);
    expect(re.messages.length).toBeGreaterThan(0);
    expect(re.messages[0].content).toContain("msg0 ");
  });

  it("a corrupt history.json cannot destroy the archive (rebuild path survives)", () => {
    const msgs = makeMsgs(25, 200);
    hp.appendToArchive(tmp, "home", msgs);
    fs.mkdirSync(path.dirname(hist), { recursive: true });
    fs.writeFileSync(hist, '{"messages":[{"role":"user","content":"trunc', "utf8"); // torn write

    const v = hp.verify(tmp, "home", hist);
    expect(v.ok).toBe(false); // reported, never thrown

    const rb = hp.rebuildHistory(tmp, "home");
    expect(rb.archiveRecords).toBe(25);
    expect(rb.messages.map((m) => m.text)).toEqual(msgs.map((m) => m.content));

    // and the derived file can be written back atomically once verified
    const w = hp.writeHistoryFromArchive(tmp, "home", hist, { force: true });
    expect(w.ok).toBe(true);
    const restored = JSON.parse(fs.readFileSync(hist, "utf8"));
    expect(restored.messages.length).toBe(25);
  });

  it("repeated window changes never mutate the archive (byte-identical)", () => {
    const msgs = makeMsgs(80, 400);
    hp.appendToArchive(tmp, "home", msgs);
    const before = fs.readFileSync(arcFile, "utf8");

    for (const budget of [1_000_000, 200_000, 128_000, 1_000_000, 60_000]) {
      hp.rehydrate(tmp, "home", budget);
      hp.rehydrate(tmp, "home", budget, { structured: true });
    }

    expect(fs.readFileSync(arcFile, "utf8")).toBe(before);
  });

  it("a missing archive degrades to an empty view instead of throwing", () => {
    const empty = hp.rehydrate(tmp, "nope", 100_000);
    expect(empty.messages).toEqual([]);
    expect(empty.archiveRecords).toBe(0);
    expect(hp.stats(tmp, "nope").records).toBe(0);
    expect(hp.readArchive(tmp, "nope")).toEqual([]);
  });
});
