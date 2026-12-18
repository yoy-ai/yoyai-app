import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { freshHistoryProjection as freshRequire, prose } from "../helpers/history-projection-fresh.js";

const IDX_MOD = path.join(process.cwd(), "src/runtime/sdk/archive-dedup-index.js");

/**
 * archive-dedup-index.test.js — the O(new) dedup sidecar for appendToArchive.
 *
 * The safety contract under test (every row maps to a claim in the module doc):
 *  - the sidecar is DERIVED: any drift (size, line count, torn line, corrupt
 *    meta, missing files) self-heals via the exact legacy full scan
 *  - archive.jsonl output is BYTE-IDENTICAL to the flag-off legacy path
 *  - torn-tail boundary repair still works (no glued records)
 *  - dedup semantics are unchanged (same (role, ts, text) => same skip)
 *  - YOY_ARCHIVE_DEDUP_INDEX=off restores the legacy path and writes nothing
 */

let tmp, hp, idx;

function freshIdx() {
  delete require.cache[require.resolve(IDX_MOD)];
  return require(IDX_MOD);
}

const msgs = (n, baseTs = 1_700_000_000_000, stepMs = 60_000) =>
  Array.from({ length: n }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    timestamp: baseTs + i * stepMs,
    content: prose("msg" + i + " ", 24),
  }));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arc-dedup-"));
  process.env.YOY_HISTORY_PROJECTION = "on";
  delete process.env.YOY_ARCHIVE_DEDUP_INDEX;
  hp = freshRequire();
  idx = freshIdx();
  hp.__dedupIndexReset();
});

afterEach(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    process.stderr.write(`[archive-dedup-index] tmp cleanup failed: ${String(e && e.message).slice(0, 120)}\n`);
  }
  delete process.env.YOY_ARCHIVE_DEDUP_INDEX;
  delete process.env.YOY_HISTORY_PROJECTION;
});

const arc = (topic) => path.join(tmp, topic, "archive.jsonl");
const hidx = (topic) => path.join(tmp, topic, idx.HIDX_FILE);
const meta = (topic) => path.join(tmp, topic, idx.META_FILE);
const lines = (p) =>
  fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim());

describe("archive-dedup-index: fast path", () => {
  it("appends, dedups across calls, and writes the sidecar", () => {
    const a1 = hp.appendToArchive(tmp, "t1", msgs(5));
    expect(a1.ok).toBe(true);
    expect(a1.appended).toBe(5);
    expect(fs.existsSync(hidx("t1"))).toBe(true);
    expect(fs.existsSync(meta("t1"))).toBe(true);
    expect(lines(hidx("t1")).length).toBe(5);

    const a2 = hp.appendToArchive(tmp, "t1", msgs(5)); // identical batch
    expect(a2.appended).toBe(0);
    expect(a2.skipped).toBe(5);
    expect(lines(arc("t1")).length).toBe(5); // nothing duplicated
  });

  it("steady-state appends are O(new): cache hit, zero rebuilds", () => {
    hp.appendToArchive(tmp, "t2", msgs(3));
    hp.appendToArchive(tmp, "t2", msgs(2, 1_700_100_000_000));
    hp.appendToArchive(tmp, "t2", msgs(2, 1_700_200_000_000));
    const s = hp.__dedupIndexStats();
    expect(s.rebuilds).toBe(0); // fresh topic: no prior archive to rebuild from
    expect(s.fastAppends).toBeGreaterThanOrEqual(3);
    expect(lines(arc("t2")).length).toBe(7);
  });

  it("pre-index archive (no sidecar) is upgraded on first append without duplicating", () => {
    // simulate a pre-2026-11-27 topic: records on disk, no sidecar
    fs.mkdirSync(path.join(tmp, "t3"), { recursive: true });
    const old = msgs(3);
    const seeded = old.map((m) => {
      const text = m.content;
      const hash = crypto.createHash("sha1").update(`${m.role}\u0000${m.timestamp}\u0000${text}`).digest("hex");
      return JSON.stringify({ ts: m.timestamp, role: m.role, type: null, text, hash });
    });
    fs.writeFileSync(arc("t3"), seeded.join("\n") + "\n", "utf8");

    const a = hp.appendToArchive(tmp, "t3", [...old, ...msgs(1, 1_700_500_000_000)]); // 3 dups + 1 new
    expect(a.appended).toBe(1);
    expect(a.skipped).toBe(3);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1); // the upgrade scan ran
    expect(lines(hidx("t3")).length).toBe(4); // 3 old + 1 new
    expect(lines(arc("t3")).length).toBe(4);
  });
});

describe("archive-dedup-index: self-healing (drift must never lose or duplicate)", () => {
  it("an external writer touching archive.jsonl forces a rebuild and stays correct", () => {
    hp.appendToArchive(tmp, "t4", msgs(3));
    const extHash = crypto
      .createHash("sha1")
      .update("user\u0000" + String(1_700_300_000_000) + "\u0000" + "external")
      .digest("hex");
    fs.appendFileSync(
      arc("t4"),
      JSON.stringify({ ts: 1_700_300_000_000, role: "user", type: null, text: "external", hash: extHash }) + "\n",
      "utf8",
    );

    const a = hp.appendToArchive(tmp, "t4", msgs(2, 1_700_400_000_000));
    expect(a.ok).toBe(true);
    expect(a.appended).toBe(2);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1); // offset mismatch detected
    expect(lines(arc("t4")).length).toBe(6);

    // and the external record's hash is now in the set: re-archiving it is a skip
    const dup = hp.appendToArchive(tmp, "t4", [{ role: "user", timestamp: 1_700_300_000_000, content: "external" }]);
    expect(dup.appended).toBe(0);
  });

  it("a torn archive tail (no trailing newline) is repaired, not glued", () => {
    hp.appendToArchive(tmp, "t5", msgs(3));
    const raw = fs.readFileSync(arc("t5"), "utf8");
    fs.writeFileSync(arc("t5"), raw.slice(0, -1), "utf8"); // strip the final newline

    const a = hp.appendToArchive(tmp, "t5", msgs(2, 1_700_100_000_000));
    expect(a.ok).toBe(true);
    const back = lines(arc("t5"));
    expect(back.length).toBe(5);
    for (const l of back) expect(() => JSON.parse(l)).not.toThrow(); // nothing glued
    expect(hp.readArchive(tmp, "t5").length).toBe(5);
  });

  it("corrupt meta falls back to the legacy scan", () => {
    hp.appendToArchive(tmp, "t6", msgs(2));
    fs.writeFileSync(meta("t6"), "{not json", "utf8");

    // simulate a process restart: a hot in-memory cache would (correctly) serve the
    // dedup set without touching the corrupt meta; the sidecar is the cold-start path
    hp.__dedupIndexReset();

    const a = hp.appendToArchive(tmp, "t6", msgs(2, 1_700_100_000_000));
    expect(a.appended).toBe(2);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1);
    expect(lines(arc("t6")).length).toBe(4);
  });

  it("a torn hash line in the sidecar forces a rebuild (no silent miscount)", () => {
    hp.appendToArchive(tmp, "t7", msgs(2));
    fs.appendFileSync(hidx("t7"), "abc", "utf8"); // torn/garbage hash line

    // simulate a process restart (see t6): cold start must detect the torn hash line
    hp.__dedupIndexReset();

    const a = hp.appendToArchive(tmp, "t7", msgs(2, 1_700_100_000_000));
    expect(a.appended).toBe(2);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1);
    expect(lines(arc("t7")).length).toBe(4);
    expect(lines(hidx("t7")).length).toBe(4); // repaired from the archive truth
  });

  it("deleting the sidecar entirely self-heals", () => {
    hp.appendToArchive(tmp, "t8", msgs(2));
    fs.rmSync(hidx("t8"));
    fs.rmSync(meta("t8"));

    // simulate a process restart (see t6): cold start rebuilds from the archive truth
    hp.__dedupIndexReset();

    const a = hp.appendToArchive(tmp, "t8", msgs(2, 1_700_100_000_000));
    expect(a.appended).toBe(2);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1);
    expect(lines(arc("t8")).length).toBe(4);
    expect(fs.existsSync(hidx("t8"))).toBe(true);
  });

  it("many interleaved appends land every record exactly once", () => {
    let expected = 0;
    for (let round = 0; round < 12; round++) {
      const batch = msgs(3, 1_700_000_000_000 + round * 1_000_000, 7_000);
      const a = hp.appendToArchive(tmp, "t9", batch);
      expect(a.appended).toBe(3);
      expected += 3;
    }
    const rows = hp.readArchive(tmp, "t9");
    expect(rows.length).toBe(expected);
    const hashes = rows.map((r) => r.hash);
    expect(new Set(hashes).size).toBe(expected); // no duplicates
  });
});

describe("archive-dedup-index: byte-identical output (the top-level guarantee)", () => {
  it("flag ON and flag OFF produce identical archive.jsonl bytes for the same sequence", () => {
    const on = path.join(tmp, "on");
    const off = path.join(tmp, "off");
    fs.mkdirSync(on, { recursive: true });
    fs.mkdirSync(off, { recursive: true });

    // a sequence with re-archived batches, fresh batches, and partial overlaps
    const batches = [
      msgs(6, 1_700_000_000_000, 3_000),
      msgs(6, 1_700_000_000_000, 3_000), // exact re-archive (dedup)
      msgs(4, 1_700_500_000_000, 11_000),
      msgs(2, 1_700_000_000_000, 3_000), // partial overlap
      msgs(3, 1_700_900_000_000, 5_000),
    ];

    for (const b of batches) {
      delete process.env.YOY_ARCHIVE_DEDUP_INDEX;
      hp.appendToArchive(on, "home", b);
      process.env.YOY_ARCHIVE_DEDUP_INDEX = "off";
      hp.appendToArchive(off, "home", b);
    }
    delete process.env.YOY_ARCHIVE_DEDUP_INDEX;

    const a = fs.readFileSync(path.join(on, "home", "archive.jsonl"));
    const b = fs.readFileSync(path.join(off, "home", "archive.jsonl"));
    expect(a.equals(b)).toBe(true);
    expect(fs.existsSync(path.join(off, "home", idx.HIDX_FILE))).toBe(false); // flag-off writes nothing
  });
});

describe("archive-dedup-index: flag off", () => {
  it("YOY_ARCHIVE_DEDUP_INDEX=off restores the legacy full-read path and writes no sidecars", () => {
    process.env.YOY_ARCHIVE_DEDUP_INDEX = "off";
    const a1 = hp.appendToArchive(tmp, "t10", msgs(3));
    const a2 = hp.appendToArchive(tmp, "t10", msgs(3)); // full re-read each time
    expect(a1.appended).toBe(3);
    expect(a2.appended).toBe(0);
    expect(hp.__dedupIndexStats().flagOff).toBe(2);
    expect(fs.existsSync(hidx("t10"))).toBe(false);
    expect(fs.existsSync(meta("t10"))).toBe(false);

    // flipping back on self-heals from scratch (sidecar absent => rebuild)
    delete process.env.YOY_ARCHIVE_DEDUP_INDEX;
    const a3 = hp.appendToArchive(tmp, "t10", msgs(2, 1_700_700_000_000));
    expect(a3.appended).toBe(2);
    expect(hp.__dedupIndexStats().rebuilds).toBe(1);
    expect(lines(hidx("t10")).length).toBe(5);
  });
});
