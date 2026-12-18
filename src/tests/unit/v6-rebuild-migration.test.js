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
      text: prose("msg" + i + " ", textLen),
    });
  }
  return out;
}

function writeHistory(file, messages, extra = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(
      { messages, savedAt: new Date().toISOString(), compacted: false, compactedThroughTs: 0, ...extra },
      null,
      2,
    ),
    "utf8",
  );
}

describe("V6 P1 — verify / rebuild / migration", () => {
  let tmp, hp, hist;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hp-p1-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
    hp = freshRequire();
    hist = path.join(tmp, "home", "history.json");
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      // best-effort cleanup: a dir still held open (EBUSY) must not fail a green
      // test, but name it and the reason instead of letting it vanish.
      console.warn("[v6-rebuild-migration] temp dir not removed:", tmp, "—", e.code || e.message);
    }
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("verify fails when history holds an original the archive never saw", () => {
    const msgs = makeMsgs(10, 120);
    hp.appendToArchive(tmp, "home", msgs.slice(0, 7));
    writeHistory(hist, msgs);

    const v = hp.verify(tmp, "home", hist);
    expect(v.ok).toBe(false);
    expect(v.missing.length).toBe(3);
    expect(v.historyRaw).toBe(10);
    expect(v.archiveRecords).toBe(7);
  });

  it("verify passes once every original is archived, and ignores fold cards", () => {
    const msgs = makeMsgs(12, 150);
    hp.appendToArchive(tmp, "home", msgs);
    writeHistory(hist, [
      { role: "assistant", type: "gs_summary", text: "[folded 200 earlier message(s)]", _gsFoldedCount: 200 },
      ...msgs,
    ]);

    const v = hp.verify(tmp, "home", hist);
    expect(v.ok).toBe(true);
    expect(v.foldCards).toBe(1);
    expect(v.historyRaw).toBe(12);
    expect(v.missing.length).toBe(0);
  });

  it("rebuildHistory restores verbatim originals plus any unarchived tail", () => {
    const msgs = makeMsgs(8, 200);
    hp.appendToArchive(tmp, "home", msgs.slice(0, 6));
    writeHistory(hist, msgs); // 2 messages newer than the last archived record

    const rb = hp.rebuildHistory(tmp, "home", { historyFile: hist });
    expect(rb.archiveRecords).toBe(6);
    expect(rb.tail).toBe(2);
    expect(rb.messages.length).toBe(8);
    expect(rb.messages[0].text).toContain("msg0 ");
    expect(rb.messages[7].timestamp).toBe(msgs[7].timestamp);
  });

  it("writeHistoryFromArchive is fail-closed, then round-trips char-exactly", () => {
    const msgs = makeMsgs(15, 180);
    hp.appendToArchive(tmp, "home", msgs.slice(0, 10));
    writeHistory(hist, msgs);

    const refused = hp.writeHistoryFromArchive(tmp, "home", hist);
    expect(refused.ok).toBe(false);
    expect(refused.reason).toBe("verify-failed");
    // nothing was touched
    expect(JSON.parse(fs.readFileSync(hist, "utf8")).messages.length).toBe(15);

    hp.appendToArchive(tmp, "home", msgs.slice(10));
    const done = hp.writeHistoryFromArchive(tmp, "home", hist);
    expect(done.ok).toBe(true);

    const after = JSON.parse(fs.readFileSync(hist, "utf8"));
    expect(after.derived).toBe(true);
    expect(after.compacted).toBe(false);
    expect(after.messages.length).toBe(15);
    expect(after.messages.map((m) => m.text)).toEqual(msgs.map((m) => m.text));
  });

  it("migrateTopic dry-run writes nothing; real run backs up and appends", () => {
    const msgs = makeMsgs(20, 140);
    writeHistory(hist, msgs);
    const backupDir = path.join(tmp, "_premigration");

    // the module owns the archive layout — ask it, never re-spell the filename.
    const archive = hp.archivePath(tmp, "home");
    const opts = { historyFile: hist, backupDir };

    const dry = hp.migrateTopic(tmp, "home", { ...opts, dryRun: true });
    expect(dry.ok).toBe(true);
    expect(dry.appended).toBe(0);
    expect(fs.existsSync(archive)).toBe(false);

    const real = hp.migrateTopic(tmp, "home", { ...opts, dryRun: false });
    expect(real.ok).toBe(true);
    expect(real.appended).toBe(20);
    // same owner path, now populated — so the negative above was not vacuous
    expect(fs.existsSync(archive)).toBe(true);
    expect(fs.existsSync(path.join(backupDir, "home.history.json"))).toBe(true);
    expect(real.after.ok).toBe(true);
    expect(real.coverage).toBe(1);
  });

  it("migrateAll covers every topic and reports coverage per topic", () => {
    for (const id of ["home", "work"]) {
      writeHistory(path.join(tmp, id, "history.json"), makeMsgs(6, 100));
    }
    const rep = hp.migrateAll(tmp, { backupDir: path.join(tmp, "_premigration") });
    expect(rep.ok).toBe(true);
    expect(rep.topics).toBe(2);
    expect(rep.records).toBe(12);
    expect(rep.unverified).toEqual([]);
  });

  it("a corrupt history.json is reported, never thrown", () => {
    fs.mkdirSync(path.dirname(hist), { recursive: true });
    fs.writeFileSync(hist, "{not json", "utf8");
    const v = hp.verify(tmp, "home", hist);
    expect(v.ok).toBe(false);
    expect(String(v.reason)).toContain("history-unreadable");
    const m = hp.migrateTopic(tmp, "home", { historyFile: hist });
    expect(m.ok).toBe(false);
  });
});
